package com.akshatgg.buddy.voice

import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive

/** What a request that was listened to came to: its recording or the words written down early, and the sample the microphone reached. */
class Taken(val wav: ByteArray?, val words: String?, val total: Long)

/**
 * The request after a wake phrase, for both wake engines (WakeListener's Vosk and HearingListener's sherpa-onnx): what was kept
 * is judged first, from the sample the phrase ended at, then the microphone, until quiet. When a voice was heard, the early words
 * (VoiceEarly: written down while the person paused; given only while `mayEarly()`) come as `words` with no recording; else a WAV.
 * Other sound is lowered for as long as it listens and put back when it ends, however it ends (quiet, an error, a cancellation).
 */
internal class RequestTaker(
    private val early: (suspend (ByteArray) -> String)?,
    private val mayEarly: () -> Boolean,
    private val duck: Ducking = Ducking.NONE, // other sound is lowered while the request is listened to, and always put back
) {
    private companion object { const val CHUNK = 1_600 /* 100 ms */ }

    suspend fun take(mic: PcmSource, chunk: ShortArray, kept: PcmKeeper, from: Long, now: Long): Taken = coroutineScope {
        var total = now
        val end = SpeechEnd(VoiceWords.REQUEST_QUIET_MS, VoiceWords.REQUEST_NOTHING_MS, VoiceWords.REQUEST_MAX_MS)
        val writer = early?.let { write ->
            Early(this, snapshot = { if (mayEarly()) Wav.of(kept.from(from)) else null }, transcribe = write)
        }
        duck.lower()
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
            duck.restore()
        }
    }
}
