package com.akshatgg.buddy.voice

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive

/**
 * Listens to the microphone all the time for the wake phrases with Buddy's sharper ears (HearingEars: sherpa-onnx's keyword
 * spotter, Silero VAD and the bare-name recognizer), and nothing else; nothing is sent anywhere. It does what WakeListener does
 * with Vosk, with the same events and the same rules, and the same request after the wake (RequestTaker): "Hey Buddy" and "Hey
 * <name>" are spotted as they end, a bare name is read by the recognizer, and the voice detector then says whether the request
 * follows in the same breath ("Hey Buddy open chrome": the request starts where the phrase ended) or Buddy asks "Yes?".
 * The last 25 s are kept in memory only. Time is counted in samples. Used from one coroutine; the caller picks a thread that
 * may block (Dispatchers.IO). `ears()` makes the ears when the microphone is first opened (HearingFailed when they cannot load);
 * they stay loaded while the microphone is let go of for a call or a turn.
 * `note` gets the timing lines of a wake, numbers only: never a word or a sound.
 */
class HearingListener(
    private val mic: () -> PcmSource,
    private val ears: () -> HearingEars,
    private val phrases: List<String>,
    private val paused: () -> Boolean = { false }, // a call, MicBus busy, a hands-free turn: the mic is let go of
    private val silenced: () -> Boolean = { false }, // another app records: the mic stays open (it reads zeros), nothing is fed
    private val testOnly: Boolean = false, // Settings' "Test it": a Woke for each wake, no request
    // "Only my voice": whether the phrase's own audio (null when too short) is the owner's. A no is silence.
    private val check: ((ShortArray?) -> Boolean)? = null,
    // A wake with nothing said after it: when canAsk() (not busy), the microphone is let go of, ask() says "Yes?" out loud, and
    // only then is the microphone started again for the request, so Buddy's own voice is never in it.
    private val canAsk: () -> Boolean = { false },
    private val ask: suspend () -> Unit = {},
    // Early writing down (VoiceEarly), only after the wake and only while `mayEarly()`. Null: none.
    private val early: (suspend (ByteArray) -> String)? = null,
    private val mayEarly: () -> Boolean = { true },
    private val now: () -> Long = System::currentTimeMillis,
    private val note: (String) -> Unit = {},
) {
    private companion object {
        const val CHUNK = 1_600 // 100 ms
        const val KEEP_SAMPLES = 25 * Wav.RATE
        const val RETRY_MS = 5_000L
        const val PAUSED_MS = 1_000L
        const val AFTER_YES_MS = 250L // quiet after "Yes?", so its tail is not heard
    }

    private val taker = RequestTaker(early, mayEarly)

    /** Listens until cancelled: each wake gives Woke, then (unless testOnly) Request. Throws HearingFailed when the ears break. */
    suspend fun run(on: suspend (WakeEvent) -> Unit) {
        val chunk = ShortArray(CHUNK)
        var source: PcmSource? = null
        var hearing: HearingEars? = null
        var kept = PcmKeeper(KEEP_SAMPLES)
        var total = 0L // samples read since the microphone started
        var turn = SpotTurn(phrases, KEEP_SAMPLES.toLong())
        var spotAt = 0L
        var work = 0L // the time the ears took for the chunks of this run, to say if they keep up with the sound
        var worst = 0L
        var chunks = 0

        fun release() {
            runCatching { source?.stop() }
            source = null
            kept = PcmKeeper(KEEP_SAMPLES); total = 0
            turn = SpotTurn(phrases, KEEP_SAMPLES.toLong())
        }

        try {
            while (currentCoroutineContext().isActive) {
                if (paused()) { release(); delay(PAUSED_MS); continue }
                if (source == null) {
                    val m = mic()
                    if (!m.start()) { runCatching { m.stop() }; delay(RETRY_MS); continue }
                    source = m
                    val h = hearing ?: ears().also { hearing = it }
                    h.newRun() // the audio of the microphone that was let go of is not the audio that comes now
                }
                val live = source!!
                val h = hearing!!
                val n = live.read(chunk)
                if (n <= 0) { release(); delay(RETRY_MS); continue }
                if (silenced()) continue // a silenced client reads zeros: neither judged nor kept, and the mic is not restarted
                val from = total
                total += n
                kept.add(chunk, n)
                val t0 = now()
                val heard = h.pcm(from, chunk, n) ?: continue
                val took = now() - t0
                work += took; chunks++; if (took > worst) worst = took
                turn.vad(heard.vadFrom, heard.flags)
                for (spot in heard.spots) {
                    if (turn.spot(spot)) {
                        spotAt = now()
                        note("phrase end -> spot ${maxOf(0L, (total - spot.endSample) / HearingRules.SAMPLES_PER_MS)}ms of sound (the ears took ${work / chunks}ms a chunk of 100 ms, ${worst}ms at most)")
                    }
                }
                val d = turn.decide() ?: continue
                note("spot -> ${if (d.follows) "request follows" else "asks"} ${maxOf(0L, now() - spotAt)}ms")

                // The phrase's own audio, cut out of what is kept.
                val phrase = MyVoiceRules.phraseSpan(d.phraseFrom / 16000f, d.phraseTo / 16000f)?.let { kept.range(it.from.toLong(), it.to.toLong()) }
                if (check != null && !check.invoke(phrase)) {
                    if (testOnly) on(WakeEvent.NotYou)
                    continue
                }
                on(WakeEvent.Woke(phrase))
                if (testOnly) continue
                if (!d.follows && canAsk()) {
                    release()
                    ask()
                    delay(AFTER_YES_MS)
                    val m = mic()
                    val taken = try {
                        if (m.start()) taker.take(m, chunk, PcmKeeper(KEEP_SAMPLES), 0L, 0L) else null
                    } finally {
                        runCatching { m.stop() }
                    }
                    currentCoroutineContext().ensureActive() // switched off while listening: nothing is handed over
                    on(WakeEvent.Request(taken?.wav, taken?.words))
                    continue
                }
                val begin = d.fromSample.coerceIn(maxOf(0L, total - KEEP_SAMPLES), total)
                val taken = taker.take(live, chunk, kept, begin, total)
                release()
                on(WakeEvent.Request(taken.wav, taken.words))
            }
        } finally {
            release()
            hearing?.close()
        }
    }
}
