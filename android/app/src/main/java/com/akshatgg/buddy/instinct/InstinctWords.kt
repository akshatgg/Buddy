package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.ai.JS_SPACES
import com.akshatgg.buddy.voice.JsText

/**
 * What Buddy shows and says about Instinct: src/main/instinct-messages.js's `looksUnderWay` and `spokenReply` on the
 * phone (instinct-cases.json checks them), and every fixed line of the ask. No line here holds the person's words or
 * Instinct's.
 */
object InstinctWords {
    /** A longer answer is cut at a sentence when said; the chat shows all of it. */
    const val SPOKEN_MAX = 400

    private const val SP = JsText.SPACE_CLASS
    private const val WORD = "[A-Za-z0-9_]"

    // a link: from "http(s)://" to the next space (linear: no nested quantifiers). The end of the sentence is trimmed after.
    private val URL = noCase("(?<!$WORD)https?://[^$SP]+")
    private val MARKS = Regex("[*`]+")

    // Instinct's first words of a request still being worked on ("On it.", "Drafting one email per company now…", "Let me check"), as against its answer.
    private val UNDER_WAY = noCase(
        "^(?:on it|working on it|got it|sure thing|give me|one (?:sec|second|moment|min(?:ute)?)|let me|i'?ll(?!$WORD)|i will(?!$WORD)|" +
            "i'?m (?:on|looking|checking|working|drafting|pulling|searching|finding|booking|getting)|looking|checking|hang on|hold on|" +
            "drafting|pulling|searching|finding|booking|working)",
    )

    /** Whether Instinct's message says it is still on the request (an acknowledgement or a progress note) and is not the answer. Only its start is looked at. */
    fun looksUnderWay(text: String?): Boolean = text != null && UNDER_WAY.containsMatchIn(text.trimStart { it in JS_SPACES })

    /** An answer as Buddy says it: links as "a link", no markdown stars or backticks, and a long one cut at a sentence. */
    fun spokenReply(text: String?): String {
        val s = jsTrimmed(JsText.SPACES.replace(MARKS.replace(URL.replace(text.orEmpty()) { linkWord(it.value) }, ""), " "))
        if (s.length <= SPOKEN_MAX) return s
        val cut = s.substring(0, SPOKEN_MAX)
        val end = maxOf(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "))
        val space = cut.lastIndexOf(' ')
        // JavaScript's slice(0, -1) drops the last character when there is no space at all
        val head = if (end > 100) cut.substring(0, end + 1) else "${cut.substring(0, if (space < 0) cut.length - 1 else space)}…"
        return "$head The rest is in the chat."
    }

    private fun jsTrimmed(text: String) = text.trim { it in JS_SPACES }

    /**
     * "a link" for a URL, with what ended the sentence or quoted it ( . , ! ? " ' > ) ] ) put back after it. A ")" or "]"
     * that closes a "(" or "[" of the URL stays in it.
     */
    private fun linkWord(url: String): String {
        var openParen = 0
        var openSquare = 0
        var shutParen = 0
        var shutSquare = 0
        for (ch in url) {
            when (ch) {
                '(' -> openParen++
                '[' -> openSquare++
                ')' -> shutParen++
                ']' -> shutSquare++
            }
        }
        var end = url.length
        while (end > 0 && url[end - 1] in ".,!?)]\"'>") {
            val ch = url[end - 1]
            if (ch == ')') {
                if (shutParen <= openParen) break
                shutParen--
            } else if (ch == ']') {
                if (shutSquare <= openSquare) break
                shutSquare--
            }
            end--
        }
        return "a link${url.substring(end)}"
    }

    private const val ALONE = "Instinct: "

    /** An answer of Instinct's as the speech bubble shows it, when no chat takes it. */
    fun aloneLine(text: String) = "$ALONE$text"

    /** What Buddy says for such a line, when the request was said: "Instinct says: …", as in a chat. */
    fun spokenAlone(line: String) = "Instinct says: ${spokenReply(line.removePrefix(ALONE))}"

    /** What Buddy puts in place of a picture or a file in a chat it reads: where to look for it. */
    fun fileLine(app: String): String = "Sent a picture or a file. It's in $app."

    // What the chat shows and says around the ask (as the Mac's, src/main/actions.js, where the words are the same).
    const val WHAT = "What should I ask Instinct?"
    const val CONFIRM = "Send that to Instinct?" // asked aloud when the request was heard with no wake word
    const val SENT = "✅ Sent to Instinct"
    const val MODE_ON = "✅ Instinct mode is on. What you type goes to Instinct."
    const val MODE_OFF = "✅ Instinct mode is off."
    const val READING_OFF = "I sent it, but I can't read Instinct's answer yet. Turn on Notification access for Buddy, then I'll read it to you."
    const val READY_THERE = "📝 It's in your Instinct chat, ready to send"
    const val UNEXPECTED = "Something went wrong sending that to Instinct. Try again."
    fun notSure(app: String) = "I'm not sure it went. Check $app."

    // What the sender says when it could not send by itself (InstinctSender): `label` is the app's name, as the person knows it.
    const val NO_TELEGRAM = "Telegram isn't on this phone."
    const val NO_MESSAGES = "I can't find your messages app."
    const val NO_TELEGRAM_NAME = "Add Instinct's Telegram username in Settings → Instinct."
    const val NOT_PICKED = "It's ready in Messages: press Send. Pick Instinct's app in Settings → Instinct, and I'll send for you next time."
    const val OTHER_CHAT = "That opened another chat, so I didn't send it."
    fun turnOnAccessibility(label: String) = "It's ready in $label. Turn on Buddy in Accessibility so I can press Send for you."
    fun couldntPress(label: String) = "I couldn't press Send. It's ready in $label: press Send yourself."
    fun didntGo(label: String) = "I pressed Send, but it didn't go. Check $label."
    fun didntOpen(label: String) = "$label didn't open Instinct's chat, so I didn't send it."
    fun didntPutIn(label: String) = "$label didn't put the message in, so I didn't send it."
    fun sayHow(label: String) = "Open your Instinct chat in $label and send it one message. Once it answers, I can send through its notification."
}
