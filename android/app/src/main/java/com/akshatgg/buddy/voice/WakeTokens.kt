package com.akshatgg.buddy.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The word pieces of the keyword model and their scores (assets/wake-vocab.json, shared/wake-vocab.json). */
class WakeVocab(pieces: List<Pair<String, Double>>) {
    internal val scores: Map<String, Double>
    internal val longest: Int

    init {
        val table = HashMap<String, Double>()
        var longest = 1
        for ((piece, score) in pieces) {
            if (piece in SPECIAL) continue
            table[piece] = score
            longest = maxOf(longest, piece.codePointCount(0, piece.length))
        }
        scores = table
        this.longest = longest
    }

    companion object {
        private val SPECIAL = setOf("<blk>", "<sos/eos>", "<unk>")

        /** The vocabulary from the text of wake-vocab.json: `{"pieces": [[piece, score], ...]}`. */
        fun parse(json: String): WakeVocab {
            val pieces = Json.parseToJsonElement(json).jsonObject.getValue("pieces").jsonArray.map { entry ->
                val pair = entry as JsonArray
                pair[0].jsonPrimitive.content to (pair[1].jsonPrimitive.doubleOrNull ?: 0.0)
            }
            return WakeVocab(pieces)
        }
    }
}

/** A keyword's own boost (":2") and threshold ("#0.08"), instead of the spotter's global ones. */
data class KeywordTune(val boost: Double? = null, val threshold: Double? = null)

/** The text of a keywords file and the phrases that made it in (the ones that could be written with the vocabulary). */
data class KeywordsText(val text: String, val kept: List<String>)

/**
 * Splits wake phrases into the word pieces of the keyword spotter's model, so any name can be a wake word: a port of
 * shared/wake-tokens.js, checked against its cases (wake-tokens-cases.json). sherpa-onnx's KeywordSpotter reads its keywords
 * as lines of pieces ("▁HE Y ▁BU D D Y @hey_buddy") and fails on plain text. A word is cut by Viterbi: the cut whose pieces'
 * scores add up highest, as sentencepiece's unigram model does it.
 */
object WakeTokens {
    private const val WORD_MARK = "▁" // ▁, sentencepiece's "a new word starts here"

    private val SPACES = JsText.SPACES

    /** The best cut of one "▁WORD" into pieces, or null when some character is in no piece. */
    private fun cutWord(word: String, vocab: WakeVocab): List<String>? {
        val chars = word.codePoints().toArray().map { String(Character.toChars(it)) }
        val n = chars.size
        // best[i]: the best cut of the first i characters. Higher score wins; the same score, fewer pieces.
        val score = DoubleArray(n + 1)
        val count = IntArray(n + 1)
        val from = IntArray(n + 1) { -1 }
        val has = BooleanArray(n + 1)
        has[0] = true
        for (end in 1..n) {
            for (start in maxOf(0, end - vocab.longest) until end) {
                if (!has[start]) continue
                val s = vocab.scores[chars.subList(start, end).joinToString("")] ?: continue
                val total = score[start] + s
                val pieces = count[start] + 1
                if (!has[end] || total > score[end] + 1e-9 || (Math.abs(total - score[end]) <= 1e-9 && pieces < count[end])) {
                    has[end] = true
                    score[end] = total
                    count[end] = pieces
                    from[end] = start
                }
            }
        }
        if (!has[n]) return null
        val out = ArrayList<String>()
        var end = n
        while (end > 0) {
            out.add(0, chars.subList(from[end], end).joinToString(""))
            end = from[end]
        }
        return out
    }

    /** The pieces of a phrase ("hey buddy" -> ▁HE Y ▁BU D D Y), or null when it cannot be written with the vocabulary. */
    fun piecesOf(text: String, vocab: WakeVocab): List<String>? {
        val words = text.uppercase().split(SPACES).filter { it.isNotEmpty() }
        if (words.isEmpty()) return null
        val all = ArrayList<String>()
        for (word in words) all.addAll(cutWord(WORD_MARK + word, vocab) ?: return null)
        return all
    }

    /** The label the spotter reports for a phrase: "hey buddy" -> "hey_buddy". */
    fun labelOf(phrase: String): String = JsText.trim(phrase).lowercase().replace(SPACES, "_")

    /** A number as JavaScript writes it in a template: 2 is "2", 0.08 is "0.08". */
    private fun jsNumber(x: Double): String =
        if (x == Math.rint(x) && Math.abs(x) < 1e15) x.toLong().toString() else x.toString()

    /**
     * One line of the keywords file: "▁HE Y ▁BU D D Y @hey_buddy", or null. `tune` may give this keyword its own boost (":2")
     * and threshold ("#0.08") instead of the spotter's global ones.
     */
    fun keywordLine(phrase: String, vocab: WakeVocab, tune: KeywordTune = KeywordTune()): String? {
        val pieces = piecesOf(phrase, vocab) ?: return null
        val own = ArrayList<String>()
        tune.boost?.takeIf { it.isFinite() }?.let { own.add(":${jsNumber(it)}") }
        tune.threshold?.takeIf { it.isFinite() }?.let { own.add("#${jsNumber(it)}") }
        return "${(pieces + own).joinToString(" ")} @${labelOf(phrase)}"
    }

    /**
     * The keywords file text for these phrases, and which phrases made it in (the ones that could be split). `one` and `many`
     * tune the one-word phrases and the longer ones.
     */
    fun keywordsText(phrases: List<String>, vocab: WakeVocab, one: KeywordTune? = null, many: KeywordTune? = null): KeywordsText {
        val kept = ArrayList<String>()
        val text = StringBuilder()
        for (phrase in phrases) {
            val oneWord = JsText.trim(phrase).split(SPACES).size == 1
            val line = keywordLine(phrase, vocab, (if (oneWord) one else many) ?: KeywordTune()) ?: continue
            kept.add(phrase)
            text.append(line).append('\n')
        }
        return KeywordsText(text.toString(), kept)
    }

    /** Whether "Hey <name>" can be listened for by the spotter besides "Hey Buddy": the name has a spelling in the vocabulary. */
    fun nameHeard(name: String, vocab: WakeVocab): Boolean {
        val list = VoiceWords.wakePhrases(name, emptySet())
        return list.size > 1 && keywordsText(list, vocab).kept.contains(list[0])
    }
}
