package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.ai.jsTrim
import com.akshatgg.buddy.voice.JsText
import java.util.regex.Pattern

/** Instinct mode: the words that turn it on or off (shared/instinct-parse.js `parseInstinctMode`). */
enum class InstinctMode { ON, OFF }

/**
 * "Ask Instinct …": shared/instinct-parse.js on the phone. It only reads text: `parse` gives the request in the
 * person's own words when they ask Instinct, `mode` the Instinct mode words. instinct-cases.json (made from the
 * JavaScript's own answers) checks every row of it.
 *
 * Regexes here never use `\w`, `\b`, `\s` or `$`: on a phone `java.util.regex` is ICU-based, where they differ from the
 * JVM that runs the tests and from JavaScript. The spaces are JsText.SPACE_CLASS, a word is [A-Za-z0-9_], and the end is `\z`.
 */
object InstinctParse {
    /** A longer text is not a request, and the patterns below never run on it (UTF-16 units, as JavaScript counts them). */
    const val MAX_LENGTH = 2000

    private const val SP = JsText.SPACE_CLASS
    private const val WORD = "[A-Za-z0-9_]"
    private const val SEP = "[$SP,!?:;.-]+"
    // after the word "instinct" a "." only separates when a space or the end follows: "instinct.com" is not Instinct
    private const val ISEP = "(?:[$SP,!?:;…-]|(?:\\.{3}|\\.)(?=[$SP]|\\z))+"
    private const val VERBS = "(?:pucho|poocho|puchho|puchiye|puch lo|pooch lo|bolo|bol do|batao|bata do|message karo|msg karo|likho)"
    // "tell Instinct is slow" is about it (only after "tell": "ask Instinct is my flight on time" is a question)
    private const val STATEMENT = "(?![$SP]*(?:is|was|says|said|seems|looks|thinks|isn['’]t|wasn['’]t|has|had)(?![A-Za-z0-9_'’]))"
    private const val POLITE = "(?:(?:please$SEP)?(?:can|could|will|would)[$SP]+you(?:${SEP}please)?$SEP|please$SEP)?"
    // JavaScript's `.` leaves out the line breaks \n, \r, U+2028 and U+2029 only (Java's also leaves out U+0085)
    private const val DOT = "[^\\n\\r\\u2028\\u2029]"

    private val LEAD = noCase(
        "^$POLITE(?:(?:ask|message|msg|text|ping)${SEP}instinct(?:$ISEP|\\z)|tell${SEP}instinct(?:(?=[$SP]*[,:])$ISEP|$ISEP$STATEMENT|\\z))(?:(?:to|that)(?:[$SP]+|\\z))?",
    )
    private val CALLED = noCase(
        "^(?:instinct[$SP]*[,:][$SP]*|(?:hi|hello|okay|ok)[$SP,]+instinct[$SP]*[,:][$SP]*|hey[$SP,]+instinct(?:$ISEP|\\z))",
    )
    private val HINGLISH_LEAD = noCase("^instinct$ISEP(?:se|say|ko)$SEP$VERBS(?:${SEP}ki)?(?:$SEP|\\z)")
    private val HINGLISH_TAIL = noCase("^($DOT+?)${SEP}instinct$ISEP(?:se|say|ko)$SEP$VERBS[$SP.!?]*\\z")
    private val TIDY = Regex("^[\"'“”]+([\\s\\S]*?)[\"'“”]+\\z")

    private val MODE_ON = setOf(
        "instinct mode", "instinct mode on", "turn on instinct mode", "start instinct mode", "talk to instinct",
        "instinct se baat karo", "instinct se baat kro",
    )
    private val MODE_OFF = setOf(
        "instinct mode off", "turn off instinct mode", "stop instinct mode", "exit instinct mode", "leave instinct mode", "back to buddy",
        "instinct mode band karo", "instinct mode band kro",
    )
    private val PLEASE_FIRST = Regex("^please[$SP]+")
    private val TRAILING = Regex("[$SP.!?,…]+(?:please)?[$SP.!?,…]*\\z")
    private val BACK_TO = Regex("^back to ($DOT+)\\z")

    /**
     * The request in the person's own words (capital first letter, outer quotes gone; "" for a bare "ask Instinct"), or
     * null when Instinct is not who is asked.
     */
    fun parse(text: String?, names: List<String> = emptyList()): String? {
        if (text == null || text.length > MAX_LENGTH) return null
        return try {
            val s = jsTrim(withoutName(jsTrim(text), names))
            if (s.isEmpty()) return null
            for (re in listOf(LEAD, CALLED, HINGLISH_LEAD)) {
                val m = re.find(s) ?: continue
                return tidy(s.substring(m.value.length))
            }
            HINGLISH_TAIL.find(s)?.let { tidy(it.groupValues[1]) }
        } catch (e: StackOverflowError) {
            null // the regex engine ran out of stack on a very long run of separators: that is not a request
        }
    }

    /** ON or OFF when the whole message is the words that turn Instinct mode on or off, else null ("what is instinct mode" is for the AI). */
    fun mode(text: String?, names: List<String> = emptyList()): InstinctMode? {
        if (text == null || text.length > MAX_LENGTH) return null
        return try {
            var s = withoutName(jsTrim(text), names).lowercase()
            s = JsText.SPACES.replace(s, " ")
            s = PLEASE_FIRST.replaceFirst(s, "")
            s = TRAILING.replaceFirst(s, "")
            s = jsTrim(s)
            if (s.isEmpty()) return null
            if (s in MODE_ON) return InstinctMode.ON
            if (s in MODE_OFF) return InstinctMode.OFF
            val back = BACK_TO.find(s)?.groupValues?.get(1) ?: return null
            val own = names.map { JsText.SPACES.replace(jsTrim(it).lowercase(), " ") }.filter { it.isNotEmpty() }
            if (back in own) InstinctMode.OFF else null
        } catch (e: StackOverflowError) {
            null
        }
    }

    /** JavaScript's capitalize: s[0].toUpperCase() + the rest ("" for nothing). */
    fun capitalize(text: String): String = if (text.isEmpty()) "" else text[0].toString().uppercase() + text.substring(1)

    /** The text without "hey Buddy," or the buddy's own name in front, as the person may say or type it. */
    internal fun withoutName(text: String, names: List<String>): String {
        val list = (names.map { jsTrim(it) } + "buddy").filter { it.isNotEmpty() }.distinct().sortedByDescending { it.length }
        for (name in list) {
            val m = nameLead(name).find(text) ?: continue
            return text.substring(m.value.length)
        }
        return text
    }

    private fun tidy(text: String): String {
        val t = jsTrim(text)
        return capitalize(jsTrim(TIDY.find(t)?.groupValues?.get(1) ?: t))
    }

    private val nameLeads = HashMap<String, Regex>()

    /** "(hey|hi|hello|ok|okay) , name" at the start, the name in any case the way JavaScript's `i` flag knows it. */
    private fun nameLead(name: String): Regex = synchronized(nameLeads) {
        if (nameLeads.size > 50) nameLeads.clear()
        nameLeads.getOrPut(name) {
            noCase("^(?:(?:hey|hi|hello|ok|okay)$SEP)?${CaseFold.source(name)}(?:$SEP|\\z)")
        }
    }
}

/**
 * A regex that ignores case the way JavaScript's `i` does for ASCII words: Pattern.CASE_INSENSITIVE alone. Kotlin's own
 * IGNORE_CASE adds UNICODE_CASE, which makes "ı", "İ", "ſ" and the Kelvin sign match "i", "s" and "k": JavaScript's does not.
 */
internal fun noCase(source: String): Regex = Pattern.compile(source, Pattern.CASE_INSENSITIVE).toRegex()

/**
 * JavaScript's `i` flag without `u`: two characters are the same when toUpperCase() makes one character of each and
 * those are the same, except that a letter outside ASCII never equals an ASCII one (so "ſ" and the Kelvin sign are not
 * "s" and "k", as they are with Java's UNICODE_CASE). The regex of a name is made from that.
 */
internal object CaseFold {
    private fun canon(c: Char): Char {
        val up = c.toString().uppercase()
        if (up.length != 1) return c
        val u = up[0]
        return if (c.code >= 128 && u.code < 128) c else u
    }

    private val same: Map<Char, List<Char>> by lazy {
        val map = HashMap<Char, MutableList<Char>>()
        for (code in 0..0xFFFF) {
            val c = code.toChar()
            if (c.isSurrogate()) continue
            map.getOrPut(canon(c)) { ArrayList(2) }.add(c)
        }
        map
    }

    /** A regex source that matches `name` as JavaScript's `i` flag does (a literal, with classes for the letters that have other cases). */
    fun source(name: String): String {
        val out = StringBuilder()
        val run = StringBuilder()
        fun flush() {
            if (run.isNotEmpty()) out.append(Regex.escape(run.toString())).also { run.clear() }
        }
        for (ch in name) {
            val all = if (ch.isSurrogate()) null else same[canon(ch)]
            if (all == null || all.size < 2) {
                run.append(ch)
            } else {
                flush()
                out.append('[')
                for (c in all) out.append("\\u").append(c.code.toString(16).padStart(4, '0'))
                out.append(']')
            }
        }
        flush()
        return out.toString()
    }
}
