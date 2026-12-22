package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.voice.JsText

private val SPACES = Regex("[${JsText.SPACE_CLASS}]+")

/** What is on screen of a messaging app's chat: whether it is Instinct's, and what is in its message box (a hint is an empty box). */
data class InstinctChat(val isInstinct: Boolean, val box: String)

/** Whether the chat is Instinct's and has exactly `text` in its box (runs of spaces and line breaks are one space): the only time Send is pressed. */
fun InstinctChat.readyFor(text: String): Boolean {
    val want = text.replace(SPACES, " ").trim()
    return isInstinct && want.isNotEmpty() && box.replace(SPACES, " ").trim() == want
}

/** Where an app keeps its chat's title, box and Send, by view id (after "<package>:id/"). */
data class ChatIds(val title: List<String>, val box: List<String>, val send: List<String>)

/**
 * Where an app keeps its chat's title, box and Send, by view id (after "<package>:id/"). [device] confirm each with
 * uiautomator on an open chat, typing nothing. Telegram's views have no ids: its title, box and Send are found by what
 * they say. An app not here is read by what its views say too.
 */
internal val CHAT_IDS: Map<String, ChatIds> = mapOf(
    "com.google.android.apps.messaging" to ChatIds(
        title = listOf("conversation_title", "toolbar_title"),
        box = listOf("compose_message_text"),
        send = listOf("send_message_button_icon", "send_message_button_container", "send_message_button"),
    ),
    "com.samsung.android.messaging" to ChatIds(
        title = listOf("toolbar_title", "conversation_title"),
        box = listOf("message_edit_text"),
        send = listOf("send_button1", "send_button"),
    ),
)
private val NO_IDS = ChatIds(emptyList(), emptyList(), emptyList())

/** Send as the apps word it (English): "Send", "Send SMS", "Send RCS message", "Send end-to-end encrypted message"… */
private val SEND_WORDS = noCase(
    "^send(?: (?:sms|mms|text|message|text message|rcs message|chat message|encrypted message|end-to-end encrypted message))?\\z",
)
private const val MAX_DEPTH = 40
private const val MAX_NODES = 3000

/**
 * Instinct's chat as one messaging app shows it, generic over the node so it is tested without Android. The box is
 * found by the app's ids, else as the first box on the screen; the chat is Instinct's when a title (by id, else any
 * line before the box) names Instinct or its number; Send is found by id, else by its words, and pressed through
 * itself or the nearest parent that takes a click (an icon inside its button), never in another app's view. At most
 * MAX_NODES views are looked at in any one search.
 */
class InstinctChatScreen<N : Any>(
    private val byId: (N, String) -> List<N>,
    private val text: (N) -> String?,
    private val describe: (N) -> String?,
    private val kids: (N) -> List<N>,
    private val parent: (N) -> N?,
    private val idOf: (N) -> String?,
    private val hint: (N) -> Boolean,
    private val editable: (N) -> Boolean,
    private val clickable: (N) -> Boolean,
    private val enabled: (N) -> Boolean,
    /** A scrolling container or a list: the chat's messages are in one, and what they say never names whose chat it is. */
    private val scrollable: (N) -> Boolean,
    /** Whether a title is Instinct's in this app (the title, then the app's package). */
    private val isName: (String, String) -> Boolean,
) {
    /** The chat on screen in `app`: whether it is Instinct's, and its box; null when there is no box to read. */
    fun chat(root: N, app: String): InstinctChat? {
        val ids = CHAT_IDS[app] ?: NO_IDS
        val box = ids.box.firstNotNullOfOrNull { byId(root, "$app:id/$it").firstOrNull() } ?: find(root) { editable(it) } ?: return null
        val inBox = if (hint(box)) "" else text(box).orEmpty()
        // The app's own title view decides whose chat it is, when it is found; only an app with none is read by what is before the box.
        val titles = ids.title.flatMap { id -> byId(root, "$app:id/$id") }
        val titled = if (titles.isNotEmpty()) titles.any { names(it, app) } else namedBefore(root, box, app)
        return InstinctChat(titled, inBox)
    }

    /** Send, only when the chat on this screen is Instinct's with exactly `text` in its box. */
    fun sendButtonFor(root: N, app: String, text: String): N? =
        if (chat(root, app)?.readyFor(text) == true) sendButton(root, app) else null

    fun sendButton(root: N, app: String): N? {
        val ids = CHAT_IDS[app] ?: NO_IDS
        ids.send.firstNotNullOfOrNull { id -> byId(root, "$app:id/$id").firstOrNull() }?.let { return pressable(it) }
        // Send by its words: the one after the box in the screen's order (Send is beside the box), else the first on the screen.
        val worded = ArrayList<N>()
        var boxAt = -1
        var count = 0
        fun walk(n: N, depth: Int) {
            if (++count > MAX_NODES) return
            if (boxAt < 0 && editable(n)) boxAt = worded.size
            else if (!editable(n) && !ofAnotherApp(n, app) && listOfNotNull(describe(n), text(n)).any { SEND_WORDS.matches(it.trim()) }) worded += n
            if (depth > MAX_DEPTH) return
            for (k in kids(n)) walk(k, depth + 1)
        }
        walk(root, 0)
        val pick = if (boxAt >= 0 && boxAt < worded.size) worded[boxAt] else worded.firstOrNull()
        return pick?.let(::pressable)
    }

    /**
     * A node's words name Instinct: its text, or its description, or only for the description the part before a comma
     * ("Instinct, bot"): a text is a message or a name and is never split.
     */
    private fun names(n: N, app: String): Boolean {
        val words = text(n)?.trim().orEmpty()
        if (words.isNotEmpty() && isName(words, app)) return true
        val about = describe(n)?.trim().orEmpty()
        return about.isNotEmpty() && (isName(about, app) || isName(about.substringBefore(',').trim(), app))
    }

    /**
     * Whether a line before `box` in the screen's order names Instinct (the title, where the app gives it no id). Only outside
     * the scrolling containers and lists, where the messages are: a message that says "Instinct" or shows its number is not the title.
     */
    private fun namedBefore(root: N, box: N, app: String): Boolean {
        var count = 0
        var found = false
        fun walk(n: N, depth: Int): Boolean { // true: stop (the box is reached, or too much was read)
            if (n == box || ++count > MAX_NODES || depth > MAX_DEPTH) return true
            if (scrollable(n)) return false // its messages are not read, and the title is not in it
            if (names(n, app)) {
                found = true
                return true
            }
            for (k in kids(n)) if (walk(k, depth + 1)) return true
            return false
        }
        walk(root, 0)
        return found
    }

    /** The node when it takes a click and is enabled, else its nearest such parent (at most 3 up). */
    private fun pressable(n: N): N? {
        var at: N? = n
        repeat(4) {
            val node = at ?: return null
            if (clickable(node)) return node.takeIf(enabled)
            at = parent(node)
        }
        return null
    }

    private fun ofAnotherApp(node: N, app: String): Boolean {
        val id = idOf(node) ?: return false
        return ":id/" in id && !id.startsWith("$app:")
    }

    /** The first node (in the screen's order) that passes `test`, looking at no more than MAX_NODES and MAX_DEPTH deep. */
    private fun find(root: N, test: (N) -> Boolean): N? {
        var count = 0
        fun walk(node: N, depth: Int): N? {
            if (++count > MAX_NODES) return null
            if (test(node)) return node
            if (depth > MAX_DEPTH) return null
            for (k in kids(node)) walk(k, depth + 1)?.let { return it }
            return null
        }
        return walk(root, 0)
    }
}
