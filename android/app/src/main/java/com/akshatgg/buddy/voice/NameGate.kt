package com.akshatgg.buddy.voice

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/** What the streaming recognizer has written so far: its tokens and when each one was said (seconds from where its stream began). */
class NameResult(val tokens: List<String>, val timestamps: List<Double>)

/** One utterance's stream in the recognizer. */
interface NameStream {
    fun accept(samples: FloatArray)
    /** Decodes everything that is ready. */
    fun decode()
    fun result(): NameResult
    fun release()
}

/** The streaming recognizer of the same model as the keyword spotter (it reads the bare names). */
interface NameRecognizer {
    fun createStream(): NameStream
    /** Lets go of the recognizer (the streams first). */
    fun close() {}
}

/**
 * One-word wake phrases ("Max", "Buddy"), heard by the streaming recognizer of the same model as the keyword spotter: a port of
 * src/main/hearing-names.js. The spotter heard a lone short word in 61 to 72% of clips and took "maximum", "marks" and "mac" for
 * "max" one time in eight; the recognizer reads "max" every time and "maximum" as "maximum". It listens to speech only: the
 * voice detector says where a voice began, and a voice that begins after at least WAKE_QUIET_BEFORE_MS of quiet is an utterance
 * start. Its first word is the name: a spot (via "asr") when the recognizer already has that word with more after it, or, when the
 * voice has been quiet for NAME_CONFIRM_MS, when the word is all of it. A voice that comes soon after other talk, and anything past
 * the first words of an utterance, is not looked at. Nothing is written or logged here.
 */
class NameGate(
    private val recognizer: NameRecognizer,
    names: List<String>,
    private val quietBeforeMs: Int = HearingRules.WAKE_QUIET_BEFORE_MS,
    private val confirmMs: Int = HearingRules.NAME_CONFIRM_MS,
) {
    companion object {
        private const val RATE = 16000
        private const val PRE_ROLL_WINDOWS = 16 // 512 ms: the detector says "voice" 100 to 200 ms after it began, and a word cut at its start is read as another
        private const val FLUSH_S = 0.7 // quiet fed after a finished voice: one chunk of the model and a little more
        private const val GIVE_UP_S = 3 // an utterance that has not turned out to be the name by now is not
        private const val WORD_END_PAD_S = -0.15 // the recognizer's token times run late: the last token of a name is +0.2 s after the word's end
        private const val MIN_SPAN_S = 0.45 // a span too short cannot be checked for whose voice it is

        // What may come before the name and still be calling it: "hey max" (the recognizer writes the "hey" as he, hi, hay or pay too).
        private val GREETINGS = setOf("HEY", "HE", "HI", "HELLO", "HAY", "HEI", "OK", "OKAY", "PAY", "YO", "OYE", "ARRE")
        // Through a speaker and a room the "hey" of a lone "hey max" comes out as "the", "a", "eh": these count only when the name is the last word.
        private val WEAK_GREETINGS = setOf("THE", "A", "EH", "AY", "ARE")

        class Word(var text: String, var last: Int)

        /** The words of a recognizer result: a token that starts with a space (or the word mark) begins a new word. */
        fun wordsOf(tokens: List<String>): List<Word> {
            val words = ArrayList<Word>()
            tokens.forEachIndexed { i, token ->
                if (words.isEmpty() || token.startsWith(" ") || token.startsWith("▁")) words.add(Word("", i))
                val w = words.last()
                w.text += token.replace("▁", " ").trim().uppercase()
                w.last = i
            }
            return words
        }

        /** Where the name is in a result. `Found` when the utterance starts with the name or a greeting and the name. */
        sealed interface Find {
            data object Waiting : Find // only a greeting (or nothing) is there
            data object None : Find // its first word is finished and is neither
            data class Found(val index: Int, val more: Boolean, val last: Int, val word: String) : Find
        }

        fun findName(tokens: List<String>, labels: Set<String>): Find? {
            val words = wordsOf(tokens)
            if (words.isEmpty()) return null
            val first = words[0].text
            val weak = first in WEAK_GREETINGS && first !in labels
            val at = if ((first in GREETINGS || weak) && first !in labels) 1 else 0
            if (at == 1 && words.size < 2) return Find.Waiting
            val w = words[at]
            if (w.text in labels && weak && words.size > 2) return Find.None
            if (w.text in labels) return Find.Found(at, words.size > at + 1 && !weak, w.last, w.text)
            return if (words.size > at + 1 || (at == 0 && words.size > 1)) Find.None else Find.Waiting
        }
    }

    private val labels: Map<String, String> = names.associateBy { it.uppercase() }
    private val labelSet = labels.keys

    private var quiet = Long.MAX_VALUE / 4 // samples of no voice before now (the start of the audio counts as quiet)
    private var ring = ArrayDeque<FloatArray>() // the last few windows before a voice
    private var seg: Seg? = null

    private class Seg(val stream: NameStream, val base: Long) {
        var fed = 0
        var silent = 0
        var emitted = false
        var closed = false
    }

    private class Read(val spot: Spot? = null, val firstNone: Boolean = false)

    /** Begins again (the audio before was not this audio). */
    fun reset() {
        quiet = Long.MAX_VALUE / 4
        ring.clear()
        end()
    }

    private fun end() {
        seg?.let { runCatching { it.stream.release() } }
        seg = null
    }

    fun close() {
        reset()
        runCatching { recognizer.close() }
    }

    private fun read(s: Seg, final: Boolean): Read {
        val r = s.stream.result()
        val first = findName(r.tokens, labelSet)
        val found = first as? Find.Found ?: return Read(firstNone = first is Find.None)
        if (!(found.more || final)) return Read()
        val ts = r.timestamps
        val t0 = ts.firstOrNull()?.takeIf { it.isFinite() } ?: 0.0
        val t1 = ts.getOrNull(found.last)?.takeIf { it.isFinite() }?.let { it + WORD_END_PAD_S } ?: (t0 + 0.4)
        val endSample = s.base + (t1 * RATE).roundToLong()
        val startSample = max(0L, min(s.base + ((t0 - 0.1) * RATE).roundToLong(), endSample - (MIN_SPAN_S * RATE).roundToLong()))
        return Read(spot = Spot(labels.getValue(found.word), startSample, endSample, via = "asr"))
    }

    private fun decode(s: Seg) = s.stream.decode()

    /** One window of 512 samples ending at sample `end`, and whether the voice detector says voice: the spots it brings. */
    fun window(samples: FloatArray, end: Long, speech: Boolean): List<Spot> {
        val out = ArrayList<Spot>()
        val n = samples.size
        if (speech) {
            if (seg == null && quiet >= quietBeforeMs.toLong() * (RATE / 1000)) {
                val stream = recognizer.createStream()
                val pre = ring
                val s = Seg(stream, end - n - pre.size.toLong() * n)
                seg = s
                for (w in pre) { stream.accept(w); s.fed += w.size }
                ring = ArrayDeque()
            }
            quiet = 0
            seg?.silent = 0
        } else {
            quiet += n
            seg?.let { it.silent += n }
        }
        val s = seg
        if (s == null) {
            if (!speech) {
                ring.addLast(samples.copyOf())
                if (ring.size > PRE_ROLL_WINDOWS) ring.removeFirst()
            }
            return out
        }
        val confirm = confirmMs.toLong() * (RATE / 1000)
        if (!s.closed) {
            s.stream.accept(samples)
            s.fed += n
            if (!speech && s.silent >= confirm) {
                // The voice stopped: what the recognizer has is all of it. It is given the quiet that would come next, all at once (its
                // model reads in chunks of 0.64 s, so a last word waits for them).
                s.stream.accept(FloatArray((FLUSH_S * RATE).roundToLong().toInt()))
                decode(s)
                val got = read(s, true)
                if (got.spot != null && !s.emitted) out.add(got.spot)
                end()
                ring.clear()
                return out
            }
            decode(s)
            val got = read(s, false)
            if (got.spot != null && !s.emitted) {
                s.emitted = true
                out.add(got.spot)
                s.closed = true // once per utterance; nothing more is read of it
            } else if (got.firstNone || s.fed > GIVE_UP_S * RATE) {
                s.closed = true // it does not start with the name (or never turned out to): no more work on this utterance
            }
        } else if (!speech && s.silent >= confirm) {
            end() // the utterance is over
            ring.clear()
        }
        return out
    }
}
