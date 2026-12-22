package com.akshatgg.buddy.voice

import kotlin.math.floor

/** One phrase the keyword spotter or the name recognizer heard: where it is in the audio (samples at 16 kHz) and which one. */
data class Spot(val keyword: String, val startSample: Long, val endSample: Long, val via: String? = null)

/** A spot that counts: the phrase, where the request begins (`fromSample`, right after it), where the phrase is, and how long its tail may sound. */
data class SpotWake(val phrase: String, val fromSample: Long, val phraseFrom: Long, val phraseTo: Long, val afterMs: Int)

/** What the voice detector said about one window of audio. */
data class VadWindow(val from: Long, val to: Long, val speech: Boolean)

/** After a phrase: the request follows in the same breath, Buddy asks "Yes?", or the window is not over yet. */
enum class Follow { FOLLOWS, ASKS, WAIT }

/** The spotter's tuned numbers: a lower threshold wakes more, a higher score wakes more. */
data class KwsNumbers(val threshold: Float, val score: Float, val trailingBlanks: Int, val maxActivePaths: Int)

/** The voice detector's numbers. */
data class VadNumbers(val threshold: Float, val minSilence: Float, val minSpeech: Float, val window: Int)

/**
 * What "Hey Buddy" heard by the keyword spotter means: a port of shared/hearing-rules.js, checked against its cases
 * (hearing-rules-cases.json). The spotter says "this phrase just ended at sample N", and the voice detector says, window by
 * window, whether a voice is there. The decisions that join the two are plain functions here, tested without a model: does a
 * spot count (a one-word phrase only after quiet), and does the request follow in the same breath or does Buddy answer "Yes?".
 * Samples are 16 kHz. The numbers were measured on the Mac (docs/superpowers/specs/2026-12-18-better-ears-design.md); do not
 * change them by feel.
 */
object HearingRules {
    const val SAMPLES_PER_MS = 16

    val WAKE_KWS = KwsNumbers(threshold = 0.1f, score = 2.5f, trailingBlanks = 1, maxActivePaths = 4)

    /** A voice that begins after at least this long of quiet is an utterance start (one-word names). */
    const val WAKE_QUIET_BEFORE_MS = 500

    /** How long a voice detector's quiet has to be before what the recognizer heard is taken as a finished word. */
    const val NAME_CONFIRM_MS = 128

    /** After the phrase, a voice within this long means the request follows ("Hey Buddy open chrome"); none means "Yes?". */
    const val FOLLOW_WINDOW_MS = 700

    /** A voice in the first this-long is only the spotted phrase's own tail (its end is a guess, about 150 ms either way). */
    const val FOLLOW_AFTER_MS = 300

    /** The same for a name the recognizer heard (its end is a guess too, measured -205 to +50 ms off). */
    const val FOLLOW_AFTER_ASR_MS = 500

    val VAD = VadNumbers(threshold = 0.5f, minSilence = 0.064f, minSpeech = 0.1f, window = 512)

    /** The spotter answers 0.1 to 0.4 s after the last sound, 0.25 s on average; its first token comes about 0.15 s after the voice began. */
    const val SPOT_LAG_MS = 250
    const val SPOT_LEAD_MS = 150

    /** Conversation mode and what comes with it (Task D): the numbers of shared/hearing-rules.js FOLLOW. */
    object FOLLOW {
        const val WINDOW_MS = 120_000
        const val QUIET_MS = 2_000
        const val NOTHING_MS = 1_500
        const val MAX_MS = 30_000
        const val VOICE_CLIP_MS = 1_500
        const val PRE_ROLL_MS = 300
        const val WAKE_WITHIN_MS = 1_800
        const val SETTLE_MS = 1_200
        const val COMPLETE_QUIET_MS = 1_000
        const val MIN_SPEECH_MS = 600
        const val SHORT_MIN_MS = 200 // from here to MIN_SPEECH_MS a follow-up is "short" (FollowShort.allowed)
        const val START_PAD_MS = 150
    }

    /**
     * Every phrase Buddy listens for with the sharper ears: "hey <name>" and the bare name (one-word names only: a two-word name
     * alone would wake in a sentence), then "hey buddy" and "buddy". The two-word ones are the keyword spotter's, the one-word
     * ones the recognizer's (NameGate). Vosk never listens for a bare name (VoiceWords.wakePhrases).
     */
    fun wakeSpotPhrases(name: String): List<String> {
        val list = VoiceWords.wakePhrases(name, emptySet())
        val first = list.firstOrNull()
        val named = if (list.size > 1 && first != null) listOf(first) else emptyList()
        val bare = if (named.isNotEmpty() && first!!.split(' ').size == 2) listOf(first.substring(4)) else emptyList()
        return named + bare + listOf("hey buddy", "buddy")
    }

    /** The phrase a label stands for, or null when it is none of `phrases`. */
    fun phraseOfLabel(label: String, phrases: List<String>): String? = phrases.firstOrNull { WakeTokens.labelOf(it) == label }

    /** A spot becomes a wake, or null. `fromSample` is where the request starts: the end of the phrase. */
    fun wakeFromSpot(spot: Spot?, phrases: List<String>): SpotWake? {
        if (spot == null || spot.keyword.isEmpty()) return null
        val phrase = phraseOfLabel(spot.keyword, phrases) ?: return null
        val oneWord = JsText.trim(phrase).split(JsText.SPACES).size == 1
        if (oneWord && spot.via != "asr") return null
        return SpotWake(phrase, spot.endSample, spot.startSample, spot.endSample, if (spot.via == "asr") FOLLOW_AFTER_ASR_MS else FOLLOW_AFTER_MS)
    }

    /** What the voice detector said, window by window. Keeps only the last `maxSamples` of it. */
    class VadHistory(private val maxSamples: Long) {
        private val windows = ArrayDeque<VadWindow>()
        private var end = 0L

        fun add(window: VadWindow) {
            windows.addLast(window)
            end = maxOf(end, window.to)
            if (windows.size > 1 && windows.first().to < end - maxSamples) {
                while (windows.size > 1 && windows.first().to < end - maxSamples) windows.removeFirst()
            }
        }

        /** True when a window with speech overlaps [from, to). */
        fun speechIn(from: Long, to: Long): Boolean = windows.any { it.speech && it.to > from && it.from < to }

        fun speechSince(sample: Long): Boolean = windows.any { it.speech && it.to > sample }

        /** Where voice begins after `sample`: the start of the first voice window that ends after it (never before it), or null. */
        fun speechOnsetSince(sample: Long): Long? = windows.firstOrNull { it.speech && it.to > sample }?.let { maxOf(sample, it.from) }

        /** The windows that end after `sample`, oldest first. */
        fun windowsSince(sample: Long): List<VadWindow> = windows.filter { it.to > sample }

        /** The end of the newest window: how far the voice detector has answered. */
        fun end(): Long = end

        fun size(): Int = windows.size
    }

    /** After a phrase that ended at `fromSample`: FOLLOWS, ASKS or WAIT (the window is not over and nobody spoke yet). */
    fun followDecision(history: VadHistory, fromSample: Long, nowSample: Long, afterMs: Int = FOLLOW_AFTER_MS): Follow {
        val windowEnd = fromSample + FOLLOW_WINDOW_MS.toLong() * SAMPLES_PER_MS
        if (history.speechIn(fromSample + afterMs.toLong() * SAMPLES_PER_MS, windowEnd)) return Follow.FOLLOWS
        return if (nowSample >= windowEnd) Follow.ASKS else Follow.WAIT
    }

    /** Where a spotted phrase is, in samples. */
    data class SpotSpan(val startSample: Long, val endSample: Long)

    /** JavaScript's Math.round: halves go up. */
    private fun jsRound(x: Double): Long = floor(x + 0.5).toLong()

    /**
     * Where a spotted phrase is, from the sample the spotter answered at and the times of its tokens (seconds, any clock). The
     * end is a little before the answer; the start is the phrase's length before it.
     */
    fun spotSpan(fedSample: Long, timestamps: List<Double?>?): SpotSpan {
        val endSample = maxOf(0L, fedSample - SPOT_LAG_MS.toLong() * SAMPLES_PER_MS)
        val times = timestamps?.filter { it != null && it.isFinite() }.orEmpty().map { it!! }
        val seconds = if (times.size > 1) maxOf(0.0, times.last() - times.first()) else 0.0
        val startSample = maxOf(0L, jsRound(endSample - seconds * 16000 - SPOT_LEAD_MS * SAMPLES_PER_MS))
        return SpotSpan(startSample, endSample)
    }

    // ---- what is said after a wake ----

    // A whole utterance that is only one of these (with the name, "ok", "so much" ... around it) ends the conversation.
    private val STOP_PHRASES = setOf("bas", "bas karo", "bas ho gaya", "stop", "thats all", "that is all", "thank you", "thanks", "bye", "bye bye", "rehne do", "rehne de", "nothing", "never mind", "nevermind", "kuch nahi", "kuch nahin")
    private val STOP_FILLER = setOf("ok", "okay", "so", "much", "very", "a", "lot", "ji", "please", "buddy", "hey", "then", "now", "for", "everything", "that")

    private fun wordsOf(text: String): List<String> =
        text.lowercase().replace(Regex("['’]"), "").replace(Regex("[^a-z${JsText.SPACE_CLASS}]"), " ").split(JsText.SPACES).filter { it.isNotEmpty() }

    /** Whether `text` is only a goodbye ("thanks", "bas karo", "ok bye"), said alone, so the conversation ends and Buddy stays quiet. */
    fun isStopPhrase(text: String, name: String = ""): Boolean {
        val own = name.lowercase().replace(Regex("[^a-z${JsText.SPACE_CLASS}]"), " ").split(JsText.SPACES).filter { it.isNotEmpty() }
        val words = wordsOf(text).filter { it !in own }
        if (words.isEmpty()) return false
        var rest = words.filter { it !in STOP_FILLER || it == "that" }
        if (rest.joinToString(" ") == "thats all" || rest.joinToString(" ") == "that is all") return true
        rest = rest.filter { it != "that" }
        return rest.joinToString(" ") in STOP_PHRASES
    }

    private fun lettersOf(word: String): String = word.lowercase().replace(Regex("[^a-z]"), "")

    private fun editDistance(a: String, b: String): Int {
        val d = Array(a.length + 1) { i -> IntArray(b.length + 1).also { it[0] = i } }
        for (j in 1..b.length) d[0][j] = j
        for (i in 1..a.length) for (j in 1..b.length) {
            d[i][j] = minOf(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1)
        }
        return d[a.length][b.length]
    }

    private val REMNANT = Regex("^[${JsText.SPACE_CLASS}]*([A-Za-z]{1,4}-[A-Za-z]{1,4}|[A-Za-z]{1,8})[${JsText.SPACE_CLASS}]*[,.:;!?-]+[${JsText.SPACE_CLASS}]*")

    /**
     * What is left of the name when the writing down began inside it ("X, volume down" for "Hey Max, volume down"): a first word of
     * one to four letters that is the end or the start of the name (or "buddy"), or one letter off it, with a comma or a stop after
     * it, is dropped. So is "Hey <name>" as Whisper sometimes writes it in one word or two joined by a hyphen ("Heymax.", "Hemax,",
     * "B-Mex,"): the whole is at most two letters off "hey<name>", or its last piece one letter off the name.
     */
    fun dropNameRemnant(text: String, name: String = ""): String {
        val m = REMNANT.find(text) ?: return JsText.trim(text)
        val pieces = m.groupValues[1].lowercase().split('-')
        val token = pieces.joinToString("")
        val last = pieces.last()
        val names = listOf(lettersOf(JsText.trim(name).split(JsText.SPACES)[0]), "buddy").filter { it.isNotEmpty() }
        val remnant = names.any { n ->
            (token.length <= 4 && (n.endsWith(token) || (token.length >= 2 && n.startsWith(token)) ||
                (token.length >= 2 && n.length >= 3 && editDistance(token, n) <= 1))) ||
                (token.length >= 4 && editDistance(token, "hey$n") <= 2) ||
                (pieces.size == 2 && last.length >= 2 && n.length >= 3 && editDistance(last, n) <= 1)
        }
        return if (remnant) JsText.trim(text.substring(m.value.length)) else JsText.trim(text)
    }

    private val LONE_GREETING = Regex("^[${JsText.SPACE_CLASS}]*(hey|hi|hello|ok|okay)[\\s.,!?]*\\z", RegexOption.IGNORE_CASE)
    private val GREETED_WORD = Regex("^[${JsText.SPACE_CLASS}]*(?:hey|hi|ok|okay|hello)[${JsText.SPACE_CLASS},]+([A-Za-z]{3,8})(?:[${JsText.SPACE_CLASS},.!?:;-]+|\\z)", RegexOption.IGNORE_CASE)
    private val PUNCTUATION = Regex("[,.!?:;-]")

    /**
     * The request without a wake phrase said again at its start: "Hey Max, open YouTube" is "open YouTube", and "Hey Max" alone is
     * "". The name counts only after a "hey", "ok", "hi" or "hello", or when a comma, a stop or the end follows it ("max speed of a
     * car" is kept as it is).
     */
    fun stripWake(text: String, name: String = ""): String {
        val own = name.trim().lowercase().replace(Regex("[^a-z${JsText.SPACE_CLASS}]"), "").split(JsText.SPACES).filter { it.isNotEmpty() }
        val names = (own.take(1) + "buddy").distinct()
        val later = own.drop(1).joinToString("|").ifEmpty { "(?!)" }
        val sp = JsText.SPACE_CLASS
        val re = Regex(
            "^[$sp]*(?:(hey|hi|ok|okay|hello)[$sp,]+)?(?:${names.joinToString("|")})(?:[$sp]+(?:$later))*(?=[$sp,.!?:;-]|\\z)([$sp,.!?:;-]*)",
            RegexOption.IGNORE_CASE,
        )
        if (LONE_GREETING.containsMatchIn(text)) return ""
        val m = re.find(text)
        if (m == null) {
            // "Hey Buddie, …", "Hey Mex, …": after a greeting, a word one letter off the name (or "buddy") is the name as Whisper spelt it.
            val g = GREETED_WORD.find(text)
            if (g != null && names.any { it.length >= 3 && editDistance(g.groupValues[1].lowercase(), it) <= (if (it.length >= 5) 2 else 1) }) {
                return dropNameRemnant(text.substring(g.value.length), name)
            }
            return dropNameRemnant(text, name)
        }
        val rest = JsText.trim(text.substring(m.value.length))
        val greeted = m.groups[1] != null
        val punctuated = PUNCTUATION.containsMatchIn(m.groupValues[2]) || rest.isEmpty()
        if (!greeted && !punctuated) return JsText.trim(text)
        return dropNameRemnant(rest, name)
    }

    // The speech writer puts commas and full stops where the person only paused: "Hey, Max. Volume down." A full stop counts only
    // before a space or the end, so "github.com" is left alone.
    private const val COMMAND_SEP = """(?:[\s,!?:;-]|\.(?=\s|$))+"""
    private val NAME_HEAD = Regex("""^(?:(?:hey|hi|hello|ok|okay)[\s,.!?]+)?([a-z]+(?:[-\s]+[a-z]+)?)\s*[,.!?]+(?:\s+|$)""")
    private val NOT_LETTER = Regex("[^a-z]")

    /**
     * `stripWake` for the instant commands (shared/quick-parse.js stripWake). A command acts only when what is left of the words is
     * one, so it may take more off than the chat may: the name before the order with no "hey" or comma ("Max open gmail"), and the
     * speech writer's spellings of "Hey Max" ("Hey Macs, mute.", "Hey, B-Mex. Volume down."). `names` are already plain lowercase
     * (QuickParse.normalize); "buddy" is always one. What the shared rule takes off is taken first.
     */
    fun stripWakeForCommand(text: String, names: List<String>): String {
        val list = (names + "buddy").filter { it.isNotEmpty() }.distinct().sortedByDescending { it.length }
        val strict = stripWake(text, names.firstOrNull().orEmpty())
        if (strict != JsText.trim(text)) return strict
        for (name in list) {
            val re = Regex("""^(?:(?:hey|hi|hello|ok|okay)$COMMAND_SEP)?${Regex.escape(name)}(?:$COMMAND_SEP|$)""", RegexOption.IGNORE_CASE)
            if (re.containsMatchIn(text)) return JsText.trim(re.replaceFirst(text, ""))
        }
        return JsText.trim(text.removePrefix(misheardName(text, list)))
    }

    /**
     * The start of `s` (one or two words, letters only, joined) when a comma, full stop, "!" or "?" follows it and it is within two
     * edits of "hey" + the name, the name or "buddy" (one edit when it has only three letters: "Mom," is not "Max,"). Never without
     * the mark ("Make a note"). That start as it is written in `s`; "" when there is none.
     */
    private fun misheardName(s: String, names: List<String>): String {
        val head = NAME_HEAD.find(s) ?: return ""
        val heard = head.groupValues[1].replace(NOT_LETTER, "")
        if (heard.length < 3) return ""
        val allowed = if (heard.length < 4) 1 else 2
        val targets = names.flatMap { name -> name.replace(NOT_LETTER, "").let { plain -> if (plain.isEmpty()) emptyList() else listOf(plain, "hey$plain") } }
        return if (targets.any { editDistance(heard, it) <= allowed }) head.value else ""
    }

    private val LETTER = Regex("\\p{L}")

    /** Whether `text` has a letter in it: "." and "..." are what Whisper writes for a silence, and are nothing. */
    fun hasLetters(text: String): Boolean = LETTER.containsMatchIn(text)

    // What Whisper writes for near-silence: ignored when it is a follow-up. "thanks" and "thank you" are goodbyes instead.
    private val HALLUCINATION_PHRASES = setOf("thank you for watching", "thanks for watching")
    private val HALLUCINATION_WORDS = setOf("you", "indeed", "hmm", "hm", "uh", "um", "huh", "hi", "okay", "ok", "bye")

    fun isHallucination(text: String): Boolean {
        val words = wordsOf(text)
        if (words.isEmpty()) return false
        return words.joinToString(" ") in HALLUCINATION_PHRASES || words.all { it in HALLUCINATION_WORDS }
    }
}
