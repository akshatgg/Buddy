package com.akshatgg.buddy.voice

import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive

sealed interface WakeEvent {
    /** The phrase was heard (and, with a check, it was the owner). `phrase`: its audio, for setup; null when too short. */
    class Woke(val phrase: ShortArray? = null) : WakeEvent
    /** Test it only: a wake that did not pass the voice check. */
    data object NotYou : WakeEvent
    /**
     * What was said after the wake: its words when they were written down early while the person paused (then there is no
     * recording: nothing more is sent), else a WAV of it for the server to write down; both null when nothing was said.
     */
    class Request(val wav: ByteArray?, val words: String? = null) : WakeEvent
}

/**
 * Listens to the microphone all the time for the wake phrases ("hey buddy", "buddy", and "hey <name>", "<name>" when the
 * model can hear the name) and nothing else: the recognizer runs on the device over a grammar of the phrases and [unk], and
 * nothing is sent anywhere. Only an exact final result that begins with a phrase, each word at least `floor` sure, is a wake. The last 25 s are kept in memory only, so that a request said in
 * the same breath ("hey rahul call mom") is taken from where the phrase ended. After a wake the recognizer starts afresh.
 * Time is counted in samples. Used from one coroutine; the caller picks a thread that may block (Dispatchers.IO).
 */
class WakeListener(
    private val mic: () -> PcmSource,
    private val spotters: Spotters,
    private val phrases: List<String>,
    private val floor: Float = VoiceWords.WAKE_FLOOR,
    private val paused: () -> Boolean = { false }, // a call, MicBus busy, a hands-free turn: the mic is let go of
    private val silenced: () -> Boolean = { false }, // another app records: the mic stays open (it reads zeros), nothing is fed
    private val testOnly: Boolean = false, // Settings' "Test it": a Woke for each wake, no request
    // "Only my voice": whether the phrase's own audio (null when too short) is the owner's. A no is silence: nothing is
    // recorded or sent, and the listener goes on listening. Null when the switch is off.
    private val check: ((ShortArray?) -> Boolean)? = null,
    // A wake with nothing said after it: when canAsk() (not busy), the microphone is let go of, ask() says "Yes?" out loud, and
    // only then is the microphone started again for the request, so Buddy's own voice is never in it.
    private val canAsk: () -> Boolean = { false },
    private val ask: suspend () -> Unit = {},
    // Early writing down (VoiceEarly): once the person pauses, what was said so far goes to be written down (`early`, which
    // throws when it fails); when only quiet follows, those words are the request and no recording is sent. Never before the
    // wake, and only while `mayEarly()` (Buddy is on, and not busy answering): a request that would be dropped is not sent
    // early either. Null: no early writing down.
    private val early: (suspend (ByteArray) -> String)? = null,
    private val mayEarly: () -> Boolean = { true },
) {
    private companion object {
        const val CHUNK = 1_600 // 100 ms
        const val KEEP_SAMPLES = 25 * Wav.RATE
        const val RETRY_MS = 5_000L
        const val PAUSED_MS = 1_000L
        const val AFTER_YES_MS = 250L // quiet after "Yes?", so its tail is not heard
    }

    /** Listens until cancelled: each wake gives Woke, then (unless testOnly) Request with the WAV of what followed. */
    suspend fun run(on: suspend (WakeEvent) -> Unit) {
        val grammar = phrases + "[unk]"
        val chunk = ShortArray(CHUNK)
        var source: PcmSource? = null
        var spotter: Spotter? = null
        var kept = PcmKeeper(KEEP_SAMPLES)
        var total = 0L // samples read since the microphone started
        var spotterStart = 0L // where the recognizer began: its times count from there

        fun release() {
            runCatching { source?.stop() }
            runCatching { spotter?.close() }
            source = null; spotter = null
            kept = PcmKeeper(KEEP_SAMPLES); total = 0; spotterStart = 0
        }

        try {
            while (currentCoroutineContext().isActive) {
                if (paused()) { release(); delay(PAUSED_MS); continue }
                if (source == null) {
                    val m = mic()
                    if (!m.start()) { runCatching { m.stop() }; delay(RETRY_MS); continue }
                    source = m
                    spotter = spotters.make(grammar)
                }
                val live = source!!
                val n = live.read(chunk)
                if (n <= 0) { release(); delay(RETRY_MS); continue }
                if (silenced()) continue // a silenced client reads zeros: neither judged nor kept, and the mic is not restarted
                total += n
                kept.add(chunk, n)
                val final = spotter?.accept(chunk, n) ?: continue
                val wake = VoiceWords.wakeFrom(parseVosk(final), phrases, floor) ?: continue

                // The phrase's own audio, cut out of what is kept (spotter times count from where the recognizer began).
                val phrase = MyVoiceRules.phraseSpan(wake.startSec, wake.endSec)?.let { kept.range(spotterStart + it.from, spotterStart + it.to) }
                if (check != null && !check.invoke(phrase)) {
                    if (testOnly) on(WakeEvent.NotYou)
                    runCatching { spotter?.close() }
                    spotter = spotters.make(grammar); spotterStart = total
                    continue
                }
                on(WakeEvent.Woke(phrase))
                if (testOnly) {
                    runCatching { spotter?.close() }
                    spotter = spotters.make(grammar); spotterStart = total
                    continue
                }
                if (!wake.follows && canAsk()) {
                    release()
                    ask()
                    delay(AFTER_YES_MS)
                    val m = mic()
                    val taken = try {
                        if (m.start()) takeRequest(m, chunk, PcmKeeper(KEEP_SAMPLES), 0L, 0L) else null
                    } finally {
                        runCatching { m.stop() }
                    }
                    currentCoroutineContext().ensureActive() // switched off while listening: nothing is handed over
                    on(WakeEvent.Request(taken?.wav, taken?.words))
                    continue
                }
                val from = (spotterStart + (wake.endSec * Wav.RATE).toLong()).coerceIn(maxOf(0L, total - KEEP_SAMPLES), total)
                val taken = takeRequest(live, chunk, kept, from, total)
                total = taken.total
                release()
                on(WakeEvent.Request(taken.wav, taken.words))
            }
        } finally {
            release()
        }
    }

    private class Taken(val wav: ByteArray?, val words: String?, val total: Long)

    /**
     * The request from `from` on: what is kept is judged first, then the microphone, until quiet. When a voice was heard,
     * the early words (if there are any and only quiet came after them) come as `words` with no recording.
     */
    private suspend fun takeRequest(mic: PcmSource, chunk: ShortArray, kept: PcmKeeper, from: Long, now: Long): Taken = coroutineScope {
        var total = now
        val end = SpeechEnd(VoiceWords.REQUEST_QUIET_MS, VoiceWords.REQUEST_NOTHING_MS, VoiceWords.REQUEST_MAX_MS)
        val writer = early?.let { write ->
            Early(this, snapshot = { if (mayEarly()) Wav.of(kept.from(from)) else null }, transcribe = write)
        }
        try {
            var state = End.LISTEN
            val old = kept.from(from)
            var i = 0
            while (i < old.size && state == End.LISTEN) {
                val len = minOf(CHUNK, old.size - i)
                val level = levelOf(old.copyOfRange(i, i + len), len)
                writer?.feed(level.toDouble(), (i + len) / 16L)
                state = end.feed(level, (i + len) / 16L)
                i += len
            }
            while (state == End.LISTEN && currentCoroutineContext().isActive) {
                val n = mic.read(chunk)
                if (n <= 0) break
                total += n
                kept.add(chunk, n)
                val level = levelOf(chunk, n)
                writer?.feed(level.toDouble(), (total - from) / 16)
                state = end.feed(level, (total - from) / 16)
            }
            if (!end.heardVoice) return@coroutineScope Taken(null, null, total)
            val words = writer?.take()
            Taken(if (words == null) Wav.of(kept.from(from)) else null, words, total)
        } finally {
            writer?.cancel()
        }
    }
}
