package com.akshatgg.buddy.voice

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

/** What the end of an answer hands on: the words to judge, or the recording for the server to write down. */
sealed interface Decision {
    data class Words(val text: String) : Decision
    data object Recording : Decision
}

/**
 * One spoken answer: decided on a final result with a yes or no word, else at the deadline. At the deadline the words
 * Vosk had are used if decisive; else, when the server must hear it (no model, or a word the model lacks) and a voice
 * was heard, the recording; else it is nothing, which is a no. With the model, an undecided answer ends on quiet after the
 * voice (not at 8 s), and takes the model's final result first.
 */
class AnswerTurn(private val verb: String, private val needsServer: Boolean) {
    private var voice = false

    fun level(level: Float) { if (!level.isNaN() && level >= SpeechEnd.SPEECH_LEVEL) voice = true }

    /**
     * A decisive result. Not when a yes word sits next to a word not made out (or a word of the grammar is missing from the
     * model): then the server writes the recording down, if a voice was heard, and the words there decide.
     */
    fun result(text: String): Decision? {
        if (VoiceWords.words(text, verb) == null) return null
        return if (voice && VoiceWords.wantsServer(text, verb, needsServer)) Decision.Recording else Decision.Words(text)
    }

    fun timeUp(finalText: String): Decision =
        result(finalText) ?: if (needsServer && voice) Decision.Recording else Decision.Words("")
}

/** A spoken yes or no and the words it was made of (null when none were made out). */
data class HeardWords(val heard: Heard, val words: String?)

/** What a request that was listened to came to: its words written down early (no recording then), or the recording. */
class Spoken(val wav: ByteArray?, val words: String?)

/** Buddy's ears: a short answer (yes or no) and a longer request, from the microphone, time counted in samples. */
class Ears(
    private val mic: () -> PcmSource,
    private val spotters: () -> Spotters?, // null until the model is ready
    private val missing: () -> Set<String>, // words the model does not know (shared voiceModel.missing): left out of the grammar
    private val transcribe: suspend (ByteArray, String) -> String,
    // Whether a request may be written down early (VoiceEarly): Buddy is on. An early run never sends to chat by itself:
    // its words come back to the caller only when the listening ends with quiet after them.
    private val mayEarly: () -> Boolean = { false },
) {
    private companion object { const val CHUNK = 1_600 /* 100 ms */ }

    /** Anything unclear, an error included, is a no. */
    suspend fun hear(verb: String): Heard = hearWords(verb).heard

    /** The same, with the words that were made out (null when none were, or an error), so that a "stop" can be told from a "no". */
    suspend fun hearWords(verb: String): HeardWords = withContext(Dispatchers.IO) {
        val maker = spotters()
        val grammar = VoiceWords.grammar(verb, if (maker != null) VoiceWords.grammar(verb, null).phrases.toSet() - missing() else null)
        val turn = AnswerTurn(verb, needsServer = maker == null || grammar.missing.isNotEmpty())
        var spotter: Spotter? = null
        var source: PcmSource? = null
        try {
            spotter = maker?.make(grammar.phrases)
            val mic = mic().also { source = it }
            if (!mic.start()) return@withContext HeardWords(Heard.NO, null)
            val chunk = ShortArray(CHUNK)
            val kept = PcmKeeper(10 * Wav.RATE) // what was said, for the server when it must hear it (at most 10 s)
            val end = SpeechEnd(quietMs = 1_500, nothingMs = VoiceWords.ANSWER_MS, maxMs = 10_000)
            var samples = 0L
            var decision: Decision? = null
            while (decision == null && isActive) {
                val n = mic.read(chunk)
                if (n <= 0) break
                samples += n
                kept.add(chunk, n)
                val level = levelOf(chunk, n)
                turn.level(level)
                decision = spotter?.accept(chunk, n)?.let { turn.result(parseVosk(it).text) }
                if (decision == null && samples >= VoiceWords.ANSWER_MS * 16) {
                    decision = turn.timeUp(spotter?.let { parseVosk(it.finish()).text } ?: "")
                }
                // Quiet after the voice ends an undecided answer (the final result first, then the server if still undecided);
                // 8 s with no voice at all is a no, with no server call.
                if (decision == null && end.feed(level, samples / 16) != End.LISTEN) {
                    decision = turn.timeUp(spotter?.let { parseVosk(it.finish()).text } ?: "")
                }
            }
            ensureActive() // after a stop nothing is written down and nothing goes to the server
            val said = when (val d = decision ?: turn.timeUp("")) {
                is Decision.Words -> d.text
                Decision.Recording -> transcribe(Wav.of(kept.all()), "audio/wav")
            }
            HeardWords(VoiceWords.heard(said, verb), said.ifBlank { null })
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            HeardWords(Heard.NO, null)
        } finally {
            runCatching { source?.stop() }
            runCatching { spotter?.close() }
        }
    }

    /**
     * Record until quiet after speech; the words when they were written down early while the person paused and only quiet
     * followed (no recording is then kept to send), else a WAV of it. Null when nothing was said.
     */
    suspend fun request(quietMs: Long = 1_500, nothingMs: Long = 8_000, maxMs: Long = 20_000): Spoken? =
        withContext(Dispatchers.IO) {
            val source = mic()
            if (!source.start()) return@withContext null
            try {
                coroutineScope {
                    val chunk = ShortArray(CHUNK)
                    val kept = PcmKeeper((maxMs * 16).toInt())
                    val end = SpeechEnd(quietMs, nothingMs, maxMs)
                    val writer = Early(this, snapshot = { if (mayEarly()) Wav.of(kept.all()) else null }, transcribe = { transcribe(it, "audio/wav") })
                    try {
                        var samples = 0L
                        while (isActive) {
                            val n = source.read(chunk)
                            if (n <= 0) break
                            samples += n
                            kept.add(chunk, n)
                            val level = levelOf(chunk, n)
                            writer.feed(level.toDouble(), samples / 16)
                            if (end.feed(level, samples / 16) != End.LISTEN) break
                        }
                        if (!end.heardVoice) return@coroutineScope null
                        val words = writer.take()
                        Spoken(if (words == null) Wav.of(kept.all()) else null, words)
                    } finally {
                        writer.cancel()
                    }
                }
            } finally {
                source.stop()
            }
        }
}
