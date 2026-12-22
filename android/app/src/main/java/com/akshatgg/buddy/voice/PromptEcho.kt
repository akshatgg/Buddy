package com.akshatgg.buddy.voice

/**
 * Whisper's prompt (what the server gives it as "words said just before"), and whether a text is that prompt written back: a
 * port of shared/prompt-echo.js, checked against its cases (prompt-echo-cases.json). On near-silent audio Whisper writes its
 * prompt back, sometimes garbled ("Cri-Tube, Sotify"): such text was never said, and Buddy would act on it ("open Chrome").
 */
object PromptEcho {
    /** A list, not sentences, in English and Hinglish (the server's prompt for Whisper). */
    const val PROMPT = "Buddy, Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, chalao, kholo, volume, namaste, kal, mujhe, chahiye."

    private const val ECHO_MIN_WORDS = 3 // a shorter run of the prompt's words may be what the person really said ("Chrome", "volume")
    private const val FUZZY_MIN_LETTERS = 4 // a word this long may be a prompt word misspelled
    private const val FUZZY_DISTANCE = 2
    private const val FUZZY_MIN_MATCHED = 6 // distinct prompt words, in the prompt's order
    private const val FUZZY_MIN_SHARE = 0.7 // of all the words said

    private val NOT_WORD = Regex("[^\\p{L}\\p{N}']+")
    private val NOT_SPOKEN = Regex("[^\\p{L}\\p{N}'-]+")
    private val HYPHENS = Regex("-+")
    private val NOT_SPOKEN_LETTER = Regex("[^\\p{L}\\p{N}']")

    private fun wordsOf(text: String): String = JsText.trim(text.lowercase().replace(NOT_WORD, " "))

    private fun distance(a: String, b: String): Int {
        var prev = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            val row = IntArray(b.length + 1)
            row[0] = i
            for (j in 1..b.length) row[j] = minOf(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1)
            prev = row
        }
        return prev[b.length]
    }

    private val PROMPT_WORDS = wordsOf(PROMPT).split(' ')

    /** Whether `word` (letters only, hyphens already joined) is a prompt word, or one of 4 letters or more within 2 edits of it. */
    private fun isPromptWord(word: String, promptWord: String): Boolean =
        word == promptWord || (word.length >= FUZZY_MIN_LETTERS && promptWord.length >= FUZZY_MIN_LETTERS && distance(word, promptWord) <= FUZZY_DISTANCE)

    /** The words said, a hyphenated piece ("Cri-Tube") joined into one word. */
    private fun spokenWords(text: String): List<String> =
        text.lowercase().split(NOT_SPOKEN).map { it.replace(HYPHENS, "").replace(NOT_SPOKEN_LETTER, "") }.filter { it.isNotEmpty() }

    /**
     * Whether `text` is Whisper writing its prompt back: the whole prompt, or a run of at least 3 of its words in order; or,
     * however garbled, at least 6 different prompt words (each within 2 edits when it has 4 letters or more) in the prompt's
     * order that make up at least 70% of the words said.
     */
    fun echoesPrompt(text: String): Boolean {
        val said = wordsOf(text)
        if (said.isEmpty()) return false
        val prompt = PROMPT_WORDS.joinToString(" ")
        if (said == prompt) return true
        if (said.split(' ').size >= ECHO_MIN_WORDS && " $prompt ".contains(" $said ")) return true
        val words = spokenWords(text)
        var at = 0
        var matched = 0
        for (word in words) {
            val found = PROMPT_WORDS.indices.firstOrNull { it >= at && isPromptWord(word, PROMPT_WORDS[it]) } ?: -1
            if (found != -1) {
                matched += 1
                at = found + 1
            }
        }
        return matched >= FUZZY_MIN_MATCHED && matched.toDouble() / words.size >= FUZZY_MIN_SHARE
    }
}
