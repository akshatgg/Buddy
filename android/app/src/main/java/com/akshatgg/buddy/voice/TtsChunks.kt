package com.akshatgg.buddy.voice

import com.akshatgg.buddy.ai.JS_SPACES

/**
 * The natural voice speaks a line chunk by chunk: the first chunk is short, so that the first sound comes soon, and the
 * rest grow, so that the voice keeps ahead of its own playback. [speakable] makes the text fit for speaking (no markdown,
 * links or emoji); [chunkText] cuts it. A port of shared/tts-chunks.js, checked against every case it answers
 * (tts-cases.json, made by tools/sync-android-shared.js): it must answer the same, character for character.
 */
object TtsChunks {
    /** The first chunk: its first sentence or clause, at most this many words. */
    const val FIRST_MAX_WORDS = 8

    /** A first sentence shorter than this is joined to the next ("Sure!"). */
    const val FIRST_MIN_WORDS = 2

    /** The longest chunk (in words) by its place; the last one goes on for the rest. */
    private val LIMITS = intArrayOf(FIRST_MAX_WORDS, 16, 28)

    /** A line longer than this is cut at a sentence end: nobody listens to a whole page. */
    private const val MAX_CHARS = 2000

    private val ABBREVIATIONS = setOf("mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "no", "approx", "inc", "ltd")
    private const val CLAUSE_ENDS = ",;:–—"
    private const val SENTENCE_ENDS = ".!?…।"
    private const val CLOSERS = "\"')]”’"

    // JavaScript's \s and \S (Java's own know fewer spaces), and its line starts (^ with the m flag).
    private const val SPACE = "[$JS_SPACES]"
    private const val NOT_SPACE = "[^$JS_SPACES]"
    private const val LINE_START = "(?:\\A|(?<=[\\n\\r\\u2028\\u2029]))"
    private const val WORD = "[A-Za-z0-9_]"

    private val FENCE = Regex("```[\\s\\S]*?(?:```|\\z)")
    private val MD_LINK = Regex("\\[([^\\]]*)\\]\\([^)]*\\)")
    private val URL = Regex("(?<!$WORD)(?:https?://$NOT_SPACE+|www\\.$NOT_SPACE+)", RegexOption.IGNORE_CASE)
    private val HEADING = Regex("$LINE_START$SPACE{0,3}#{1,6}$SPACE+")
    private val QUOTE = Regex("$LINE_START$SPACE{0,3}>$SPACE?")
    private val LIST_MARK = Regex("$LINE_START$SPACE*(?:[-*•]|[0-9]+[.)])$SPACE+")
    private val MARK_BEFORE_TEXT = Regex("[*_~]{1,3}(?=$NOT_SPACE)")
    private val MARK_AFTER_TEXT = Regex("(?<=$NOT_SPACE)[*_~]{1,3}")
    private val SPACE_RUN = Regex("$SPACE+")
    private val LETTER_OR_NUMBER = Regex("[\\p{L}\\p{N}]")
    private val ENDED = Regex("[.!?\\u2026\\u0964][\"')\\]\\u201D\\u2019]*\\z")

    private fun isSpace(c: Char) = c in JS_SPACES

    /** The text split at its white space, the empty pieces left out (JavaScript's split(/\s+/).filter(Boolean)). */
    private fun words(s: String): List<String> {
        val out = ArrayList<String>()
        var start = -1
        for (i in s.indices) {
            if (isSpace(s[i])) {
                if (start >= 0) { out.add(s.substring(start, i)); start = -1 }
            } else if (start < 0) start = i
        }
        if (start >= 0) out.add(s.substring(start))
        return out
    }

    private fun countWords(s: String) = words(s).size

    /** The characters of Unicode's Extended_Pictographic (emoji and the signs drawn like them), as code point ranges. */
    private val PICTOGRAPHIC: IntArray = intArrayOf(
        0xA9, 0xA9, 0xAE, 0xAE, 0x203C, 0x203C, 0x2049, 0x2049, 0x2122, 0x2122, 0x2139, 0x2139, 0x2194, 0x2199, 0x21A9, 0x21AA,
        0x231A, 0x231B, 0x2328, 0x2328, 0x2388, 0x2388, 0x23CF, 0x23CF, 0x23E9, 0x23F3, 0x23F8, 0x23FA, 0x24C2, 0x24C2,
        0x25AA, 0x25AB, 0x25B6, 0x25B6, 0x25C0, 0x25C0, 0x25FB, 0x25FE, 0x2600, 0x2605, 0x2607, 0x2612, 0x2614, 0x2685,
        0x2690, 0x2705, 0x2708, 0x2712, 0x2714, 0x2714, 0x2716, 0x2716, 0x271D, 0x271D, 0x2721, 0x2721, 0x2728, 0x2728,
        0x2733, 0x2734, 0x2744, 0x2744, 0x2747, 0x2747, 0x274C, 0x274C, 0x274E, 0x274E, 0x2753, 0x2755, 0x2757, 0x2757,
        0x2763, 0x2767, 0x2795, 0x2797, 0x27A1, 0x27A1, 0x27B0, 0x27B0, 0x27BF, 0x27BF, 0x2934, 0x2935, 0x2B05, 0x2B07,
        0x2B1B, 0x2B1C, 0x2B50, 0x2B50, 0x2B55, 0x2B55, 0x3030, 0x3030, 0x303D, 0x303D, 0x3297, 0x3297, 0x3299, 0x3299,
        0x1F000, 0x1F0FF, 0x1F10D, 0x1F10F, 0x1F12F, 0x1F12F, 0x1F16C, 0x1F171, 0x1F17E, 0x1F17F, 0x1F18E, 0x1F18E,
        0x1F191, 0x1F19A, 0x1F1AD, 0x1F1E5, 0x1F201, 0x1F20F, 0x1F21A, 0x1F21A, 0x1F22F, 0x1F22F, 0x1F232, 0x1F23A,
        0x1F23C, 0x1F23F, 0x1F249, 0x1F3FA, 0x1F400, 0x1F53D, 0x1F546, 0x1F650, 0x1F680, 0x1F6FF, 0x1F774, 0x1F77F,
        0x1F7D5, 0x1F7FF, 0x1F80C, 0x1F80F, 0x1F848, 0x1F84F, 0x1F85A, 0x1F85F, 0x1F888, 0x1F88F, 0x1F8AE, 0x1F8FF,
        0x1F90C, 0x1F93A, 0x1F93C, 0x1F945, 0x1F947, 0x1FAFF, 0x1FC00, 0x1FFFD,
    )

    private fun pictographic(cp: Int): Boolean {
        var i = 0
        while (i < PICTOGRAPHIC.size) {
            if (cp < PICTOGRAPHIC[i]) return false
            if (cp <= PICTOGRAPHIC[i + 1]) return true
            i += 2
        }
        return false
    }

    /** Emoji, and the joiners and keycap marks that go with them, taken out. */
    private fun withoutEmoji(s: String): String {
        val out = StringBuilder(s.length)
        var i = 0
        while (i < s.length) {
            val cp = s.codePointAt(i)
            i += Character.charCount(cp)
            if (pictographic(cp) || cp == 0xFE0F || cp == 0x200D || cp == 0x20E3) continue
            out.appendCodePoint(cp)
        }
        return out.toString()
    }

    /** The text as it is spoken: markdown, code, links and emoji left out. */
    fun speakable(text: String?): String {
        var s = text.orEmpty()
        s = FENCE.replace(s, "\n")
        s = MD_LINK.replace(s) { it.groupValues[1] }
        s = URL.replace(s, "a link")
        s = s.replace("`", "")
        s = HEADING.replace(s, "")
        s = QUOTE.replace(s, "")
        s = LIST_MARK.replace(s, "")
        s = MARK_AFTER_TEXT.replace(MARK_BEFORE_TEXT.replace(s, ""), "")
        s = withoutEmoji(s)
        // Lines become sentences: a line that ends with no mark gets a full stop, except the last.
        val lines = s.split(Regex("\n+")).map { line -> jsTrimmed(SPACE_RUN.replace(line, " ")) }.filter { it.isNotEmpty() }
        if (!LETTER_OR_NUMBER.containsMatchIn(lines.joinToString(" "))) return "" // only marks and symbols: nothing to say
        return lines.mapIndexed { i, line -> if (i < lines.size - 1 && !ENDED.containsMatchIn(line)) "$line." else line }.joinToString(" ")
    }

    private fun jsTrimmed(s: String) = s.trim { isSpace(it) }

    /** Sentences of one run of text, whole (their marks stay on them). */
    private fun sentencesOf(text: String): List<String> {
        // Split at a run of white space that follows a sentence's end mark and the closing quotes or brackets after it.
        val parts = ArrayList<String>()
        var from = 0
        var i = 0
        while (i < text.length) {
            if (isSpace(text[i]) && i > 0 && !isSpace(text[i - 1]) && endsSentence(text, i)) {
                var end = i
                while (end < text.length && isSpace(text[end])) end++
                parts.add(text.substring(from, i))
                from = end
                i = end
            } else i++
        }
        parts.add(text.substring(from))
        val out = ArrayList<String>()
        for (part in parts) {
            val last = out.lastOrNull()
            val lastWord = if (last != null) words(last).last().trimEnd('.').lowercase() else ""
            if (last != null && last.endsWith(".") && lastWord in ABBREVIATIONS) out[out.size - 1] = "$last $part"
            else out.add(part)
        }
        return out.filter { it.isNotEmpty() }
    }

    /** The text before `at` ends with a sentence mark and then any closing quotes and brackets. */
    private fun endsSentence(text: String, at: Int): Boolean {
        var j = at - 1
        while (j >= 0 && text[j] in CLOSERS) j--
        return j >= 0 && text[j] in SENTENCE_ENDS
    }

    /**
     * Cuts `sentence` into (head, rest) at most `limit` words long. `first`: the first clause end within the limit (the
     * first chunk), else the last clause end in the second half of the limit; with none, at the limit.
     */
    private fun cutAt(sentence: String, limit: Int, first: Boolean): Pair<String, String> {
        val ws = words(sentence)
        var at = minOf(limit, ws.size)
        val ends = ArrayList<Int>()
        for (i in 2..at) if (ws[i - 1].last() in CLAUSE_ENDS) ends.add(i)
        if (first && ends.isNotEmpty()) at = ends[0]
        else if (!first) {
            val late = ends.filter { it >= (limit + 1) / 2 }
            if (late.isNotEmpty()) at = late.last()
        }
        return ws.subList(0, at).joinToString(" ") to ws.subList(at, ws.size).joinToString(" ")
    }

    /** The words as short pieces to be spoken one after the other; empty when there is nothing to say. */
    fun chunkText(text: String?): List<String> {
        var clean = speakable(text)
        if (clean.length > MAX_CHARS) {
            val cut = clean.substring(0, MAX_CHARS)
            val end = maxOf(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "))
            clean = if (end > 0) cut.substring(0, end + 1) else cut
        }
        val queue = ArrayDeque(sentencesOf(clean))
        val chunks = ArrayList<String>()
        while (queue.isNotEmpty()) {
            val limit = LIMITS[minOf(chunks.size, LIMITS.size - 1)]
            val first = chunks.isEmpty()
            val parts = ArrayList<String>()
            var used = 0
            while (queue.isNotEmpty()) {
                val w = countWords(queue.first())
                if (parts.isEmpty() && w > limit) {
                    val (head, rest) = cutAt(queue.first(), limit, first)
                    parts.add(head)
                    if (rest.isNotEmpty()) queue[0] = rest else queue.removeFirst()
                    break
                }
                if (used + w > limit) break
                parts.add(queue.removeFirst())
                used += w
                if (first && used >= FIRST_MIN_WORDS) break // the first chunk is one sentence, unless that was a single word
            }
            chunks.add(parts.joinToString(" "))
        }
        return chunks
    }
}
