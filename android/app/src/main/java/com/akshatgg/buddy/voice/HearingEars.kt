package com.akshatgg.buddy.voice

/** What the keyword spotter says about a window of audio: the phrase that just ended (its label) and the times of its tokens. */
class KwsHit(val keyword: String, val timestamps: List<Double>)

/** The keyword spotter: feed it one window at a time; it answers when a phrase has just ended. */
interface KeywordPort {
    /** Feeds one window, decodes what is ready and answers the phrase heard, if one was. After a phrase it begins a fresh stream. */
    fun feed(window: FloatArray): KwsHit?
    /** Begins again (the audio before was not this audio). */
    fun reset()
    fun close()
}

/** The voice detector: feed it one window at a time; it says whether a voice is there. */
interface VadPort {
    fun feed(window: FloatArray): Boolean
    fun reset()
    fun close()
}

/** What the ears are built of. The real one is SherpaParts; tests bring fakes, so the logic is tested without the native library. */
interface EarsParts {
    /** The spotter over this keywords file text; throws when the model will not load. */
    fun keywords(text: String, numbers: KwsNumbers): KeywordPort
    /** The voice detector; throws when the model will not load. */
    fun vad(numbers: VadNumbers): VadPort
    /** The streaming recognizer for the bare names; null or a throw means only the bare names are not heard. */
    fun names(): NameRecognizer?
}

/** What a chunk of audio said: where the voice detector's windows begin, one flag for each, and the phrases heard. */
class EarsHeard(val vadFrom: Long, val flags: List<Boolean>, val spots: List<Spot>)

/** The ears could not load or broke while listening. The listener falls back to Vosk. */
class HearingFailed(val what: String, cause: Throwable? = null) : RuntimeException(what, cause)

/**
 * Buddy's sharper ears: sherpa-onnx's KeywordSpotter listens for the wake phrases while Silero VAD says whether a voice is there,
 * and the streaming recognizer hears the bare names: a port of src/main/hearing-worker.js (makeEars). Fed 16 kHz microphone audio
 * with the number of its first sample, it answers per chunk where voice was (one flag per 512-sample window) and the phrases
 * heard. Never a clip or a word is written or logged. Used from one thread.
 */
class HearingEars(
    private val parts: EarsParts,
    keywords: String,
    names: List<String>,
    numbers: KwsNumbers = HearingRules.WAKE_KWS,
) {
    private companion object { const val WINDOW = 512; const val RATE = 16000 }

    private var spotter: KeywordPort? = null
    private var vad: VadPort? = null
    private var gate: NameGate? = null // the one-word names' gate: the recognizer reads them
    private var carry = FloatArray(0) // the rest of the last chunk, less than one window
    private var carryFrom = 0L // the number of its first sample
    private var started = false

    init {
        try {
            spotter = parts.keywords(keywords, numbers)
            vad = parts.vad(HearingRules.VAD)
            // A recognizer that will not load is no reason to lose the rest: only the bare names are then not heard.
            if (names.isNotEmpty()) {
                gate = try { parts.names()?.let { NameGate(it, names) } } catch (_: Throwable) { null }
            }
            started = true
        } catch (e: Throwable) {
            close()
            throw HearingFailed("load", e)
        }
    }

    /** Whether the bare names are heard too. */
    val hearsNames: Boolean get() = gate != null

    /** A run of audio that is not the one before it (the loop was paused): the spotter and the detector begin again. */
    fun newRun() {
        spotter?.reset()
        vad?.reset()
        gate?.reset()
        carry = FloatArray(0)
    }

    /**
     * `n` samples of 16-bit audio, the first being sample number `from`. A jump in the numbers starts a new run. Throws
     * HearingFailed when the engine breaks; the ears are then closed.
     */
    fun pcm(from: Long, samples: ShortArray, n: Int): EarsHeard? {
        val k = spotter ?: return null
        val v = vad ?: return null
        try {
            if (from != carryFrom + carry.size) newRun()
            val all = FloatArray(carry.size + n)
            carry.copyInto(all)
            for (i in 0 until n) all[carry.size + i] = samples[i] / 32768f
            val base = from - carry.size
            val windows = all.size / WINDOW
            val flags = ArrayList<Boolean>(windows)
            val spots = ArrayList<Spot>()
            for (w in 0 until windows) {
                val window = all.copyOfRange(w * WINDOW, (w + 1) * WINDOW)
                val end = base + (w + 1) * WINDOW.toLong()
                k.feed(window)?.let { hit ->
                    val span = HearingRules.spotSpan(end, hit.timestamps)
                    spots.add(Spot(hit.keyword, span.startSample, span.endSample))
                }
                val speech = v.feed(window)
                flags.add(speech)
                gate?.let { spots.addAll(it.window(window, end, speech)) }
            }
            carry = all.copyOfRange(windows * WINDOW, all.size)
            carryFrom = base + windows.toLong() * WINDOW
            return EarsHeard(base, flags, spots)
        } catch (e: Throwable) {
            close()
            throw HearingFailed("run", e)
        }
    }

    fun close() {
        runCatching { spotter?.close() }
        runCatching { vad?.close() }
        runCatching { gate?.close() }
        spotter = null
        vad = null
        gate = null
        carry = FloatArray(0)
    }
}

/**
 * How the ears are doing, for a loop that must not keep trying a broken engine: the first failure is tried again at once; a
 * second one within a minute is "it will not work", and Vosk listens until Buddy restarts (the Mac's hearing.js).
 */
class HearingHealth(private val now: () -> Long = System::currentTimeMillis) {
    private var lastFailure: Long? = null

    /** The engine is given up for this run. */
    @Volatile var gaveUp = false
        private set

    /** The engine failed: true when it may be tried again. */
    @Synchronized fun failed(): Boolean {
        val at = now()
        val soon = lastFailure?.let { at - it < GIVE_UP_MS } ?: false
        lastFailure = at
        if (soon) gaveUp = true
        return !gaveUp
    }

    private companion object { const val GIVE_UP_MS = 60_000L }
}
