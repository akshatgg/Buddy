package com.akshatgg.buddy.voice

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/** What the gate says: write down what was said so far (START), or drop what was written down early (AGAIN). */
enum class EarlyEvent { START, AGAIN }

/** Where the early words stand: back and good (READY), still on their way and good if they come (PENDING), or none. */
enum class EarlyState { NONE, PENDING, READY }

/** What a listening that has ended does with what was said (VoiceEarly.endOf). `say`: "nothing" or "mic" when it must be said. */
data class EarlyEnd(val send: Boolean, val say: String?)

/** An answer of the server's writing down, as the panel has it: the words, or why there are none. */
data class Said(val ok: Boolean, val text: String = "", val error: Throwable? = null)

/**
 * Early writing down, a port of src/renderer/panel/voice-early.js (itself from Freefall's early.py): once the voice has
 * been quiet for a short pause, what was recorded so far is written down at once. When the listening then ends with
 * nothing but quiet after that point, those words are the answer and the end does not wait for a whole writing down. If
 * the person talks again, the early words are thrown away and the whole recording is written down as before.
 */
object VoiceEarly {
    const val PAUSE_MS = 400L // quiet this long after the voice: write down what was said so far
    const val MIN_SPEECH_MS = 300L // less voice than this in all is a click or a cough, not a request
    // At most this many early writings down for one listening (each is a call to the server, and what was sent early left
    // the phone even if the listening is cancelled after): one, so a person who goes on talking costs one wasted call.
    const val MAX_RUNS = 1
    const val WAIT_MS = 4_000L // an early run still not back this long after the end is let go: the whole recording is sent

    // Levels as SpeechEnd reads them (RMS, 0 to 1): the voice bar is the same, so both agree on what a voice is.
    internal const val VOICE_MAX = 0.06
    internal const val VOICE_MIN = 0.015
    internal const val VOICE_TIMES = 3.0 // a voice is this many times the room
    internal const val SOUND_TIMES = 2.0 // any sound is this many times the room (Freefall: 6 dB) ...
    internal const val SOUND_MIN = 0.004 // ... and at least this loud
    internal const val FLOOR_START = 0.01
    internal const val FLOOR_MIN = 0.001
    internal const val FLOOR_RISE_MS = 1_000.0
    internal const val SPAN_MS = 250L // a level stands for the sound since the one before it, but for no more than this

    /**
     * What a listening that ends does with what was said. `why`: by itself ("done", "too-long", "nothing"), 🎤 tapped
     * ("tap"), the screen put away while it listened ("hidden"), the microphone gone ("mic-lost"), or the person's own
     * cancel ("cancel", "typing", "close", "settings", "reopened", "claude"): only those throw words away. After a tap, with
     * no voice heard, "nothing" is said, never silence.
     */
    fun endOf(why: String, heardVoice: Boolean = false, heardAny: Boolean = false): EarlyEnd {
        if (why in CANCELS) return EarlyEnd(false, null)
        if (heardVoice) return EarlyEnd(true, null)
        if (why == "mic-lost") return EarlyEnd(false, "mic")
        if (why == "tap" || why == "release") return if (heardAny) EarlyEnd(true, null) else EarlyEnd(false, "nothing")
        return EarlyEnd(false, null)
    }

    private val CANCELS = setOf("cancel", "typing", "close", "settings", "reopened", "claude")

    /**
     * The words of a listening that has ended: the early ones when they are back (nothing else is written down), else the
     * whole recording. While the early run is still on its way the whole recording is written down at the same time, and
     * whichever gives words first is used: the early ones only if they are good, the whole recording always.
     * `full()` answers a [Said] and does not throw for a failed writing down.
     */
    suspend fun resolveWords(early: Early?, full: suspend () -> Said): Said {
        when (early?.peek() ?: EarlyState.NONE) {
            EarlyState.NONE -> return full()
            EarlyState.READY -> return early!!.take()?.let { Said(true, it) } ?: full()
            EarlyState.PENDING -> Unit
        }
        val lock = Any()
        val result = CompletableDeferred<Said>()
        var earlyEnded = false
        var whole: Said? = null
        return coroutineScope {
            launch { // started now: the whole recording does not wait for the early run
                val a = full()
                synchronized(lock) {
                    whole = a
                    if (a.ok || earlyEnded) result.complete(a)
                }
            }
            launch {
                val got = early!!.take()
                synchronized(lock) {
                    if (got != null) result.complete(Said(true, got))
                    else {
                        earlyEnded = true
                        whole?.let { result.complete(it) }
                    }
                }
            }
            val answer = result.await()
            coroutineContext.job.cancelChildren() // the loser is not waited for
            answer
        }
    }
}

/**
 * Watches the levels of one listening (`feed(level, ms)`, ms since it began) and says when to write down early and when to
 * drop it: START (quiet long enough after a voice: take the recording now), AGAIN (a run was going and something was heard
 * after it), or null. `valid` says whether a run is going and nothing but quiet came after it.
 *
 * Talking again is judged more strictly than a voice is found (Freefall's after_margin_db): once the pause has started a run,
 * any sound above the room (twice its level) drops it, not only a sound over the voice bar.
 */
class EarlyGate(
    private val pauseMs: Long = VoiceEarly.PAUSE_MS,
    private val minSpeechMs: Long = VoiceEarly.MIN_SPEECH_MS,
    private val maxRuns: Int = VoiceEarly.MAX_RUNS,
) {
    private var floor = VoiceEarly.FLOOR_START // the room's level; falls at once, rises slowly
    private var last = 0L
    private var speech = 0.0 // how long a voice was heard, all together
    private var lastActive = 0L // when the voice (or, once a voice was heard, any sound) was last there
    private var runs = 0

    var valid = false
        private set

    private fun voiceBar() = min(VoiceEarly.VOICE_MAX, max(VoiceEarly.VOICE_MIN, floor * VoiceEarly.VOICE_TIMES))
    private fun soundBar() = min(voiceBar(), max(VoiceEarly.SOUND_MIN, floor * VoiceEarly.SOUND_TIMES))
    private fun heard() = speech >= minSpeechMs

    fun feed(level: Double, ms: Long): EarlyEvent? {
        if (!level.isFinite()) return null
        val dt = min(max(0L, ms - last), VoiceEarly.SPAN_MS).toDouble()
        last = max(last, ms)
        val voice = level >= voiceBar()
        val sound = !voice && level >= soundBar()
        // Before a voice the room is followed freely (a fan that was on already); after it only quiet moves it, so a soft
        // last word cannot lift the room's level over itself.
        if (!voice && (!sound || !heard())) {
            floor = if (level < floor) max(VoiceEarly.FLOOR_MIN, level) else floor + (level - floor) * (1 - exp(-dt / VoiceEarly.FLOOR_RISE_MS))
        }
        if (voice) speech += dt
        if (voice || (sound && heard())) {
            lastActive = ms
            if (valid) { // they went on talking, maybe softly: the early words are incomplete
                valid = false
                return EarlyEvent.AGAIN
            }
            return null
        }
        if (heard() && !valid && runs < maxRuns && ms - lastActive >= pauseMs) {
            valid = true
            runs += 1
            return EarlyEvent.START
        }
        return null
    }
}

/**
 * One listening's early writing down. `snapshot()` is the recording so far as a WAV (null: none; it is taken at once, on the
 * caller's thread, so the recording is never read while it is written); `transcribe(wav)` answers the words, and throws when
 * it fails. `feed(level, ms)` after each level; `take()` once, when listening ends: the early words when they cover
 * everything that was said, else null (the caller then writes the whole recording down, and reports any error as it always
 * did); `cancel()` when the recording is dropped. The run is a child of `scope`: always end with `cancel()` or `take()`.
 */
class Early(
    private val scope: CoroutineScope,
    private val snapshot: () -> ByteArray?,
    private val transcribe: suspend (ByteArray) -> String,
    private val waitMs: Long = VoiceEarly.WAIT_MS,
    pauseMs: Long = VoiceEarly.PAUSE_MS,
    minSpeechMs: Long = VoiceEarly.MIN_SPEECH_MS,
    maxRuns: Int = VoiceEarly.MAX_RUNS,
) {
    private class Run {
        @Volatile var valid = true
        @Volatile var done = false
        @Volatile var text: String? = null
        val result = CompletableDeferred<String?>()
        var job: Job? = null
    }

    private val gate = EarlyGate(pauseMs, minSpeechMs, maxRuns)
    @Volatile private var run: Run? = null
    @Volatile private var over = false // taken or cancelled: nothing starts any more
    @Volatile private var dead = false // cancelled: what is still on its way is dropped

    private fun start() {
        val mine = Run()
        run = mine
        val audio = try { snapshot() } catch (e: Exception) { null }
        mine.job = scope.launch {
            var text: String? = null
            try {
                if (audio != null && audio.isNotEmpty() && mine.valid && !dead) {
                    text = transcribe(audio).trim().ifEmpty { null }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                text = null // a failed early run is no answer
            } finally {
                mine.text = text
                mine.done = true
                mine.result.complete(text)
            }
        }
    }

    fun feed(level: Double, ms: Long) {
        if (over) return
        when (gate.feed(level, ms)) {
            EarlyEvent.START -> start()
            EarlyEvent.AGAIN -> run?.valid = false
            null -> Unit
        }
    }

    /** Where the early words stand, without taking them. */
    fun peek(): EarlyState {
        val r = run
        if (over || r == null || !r.valid || !gate.valid) return EarlyState.NONE
        if (!r.done) return EarlyState.PENDING
        return if (r.text != null) EarlyState.READY else EarlyState.NONE
    }

    /** The early words, without taking them: only while they are back and still good, else null. */
    fun peekText(): String? = if (peek() == EarlyState.READY) run?.text else null

    /** The early words (once), or null: waits for a run still on its way, but not for ever. */
    suspend fun take(): String? {
        val mine = run
        run = null
        val wasOver = over
        over = true
        if (mine == null || wasOver || !mine.valid || !gate.valid) return null
        val text = withTimeoutOrNull(waitMs) { mine.result.await() }
        mine.job?.cancel() // a late answer changes nothing
        return if (text != null && mine.valid && !dead) text else null
    }

    fun cancel() {
        over = true
        dead = true
        run?.let { it.valid = false; it.job?.cancel() }
        run = null
    }
}
