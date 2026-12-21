package com.akshatgg.buddy.instinct

/** Instinct's own number, the one its chat has in an SMS or RCS app. */
const val INSTINCT_NUMBER = "+16283048827"

/** One message in a notification: its words, when its app says it was sent, and whether the person sent it. */
data class PostMessage(val text: String, val at: Long, val mine: Boolean)

/** A messaging notification, read: its key, app, app's label, conversation title, group or not, the senders' uris, its messages (oldest first). */
data class InstinctPost(
    val key: String,
    val pkg: String,
    val label: String,
    val title: String,
    val group: Boolean,
    val people: List<String>,
    val messages: List<PostMessage>,
)

/**
 * Which notification is Instinct's chat. It is decided on the notification's app, title, group flag and the senders'
 * uris alone, before any of its messages is kept: no other chat is read for this.
 */
object InstinctMatch {
    /** The messaging apps whose notifications may be Instinct's chat (the default SMS app is added at run time). */
    val APPS: Set<String> = setOf(
        "com.google.android.apps.messaging", "com.samsung.android.messaging",
        "org.telegram.messenger", "org.telegram.messenger.web", "org.thoughtcrime.securesms",
    )

    /** Telegram's two apps, and Signal: the apps a person may pick in Settings besides their SMS app. */
    val TELEGRAM_APPS: Set<String> = setOf("org.telegram.messenger", "org.telegram.messenger.web")
    const val SIGNAL_APP = "org.thoughtcrime.securesms"

    /** What Instinct's own app is called on the phone. */
    const val OWN_APP_LABEL = "Instinct"
    private const val NAME = "instinct"
    private const val DIGITS = "6283048827" // Instinct's number without the country code

    // A number as a chat title or a uri shows it: digits with a sign, spaces, brackets, dashes and dots between them, nothing else.
    private val NUMBER = Regex("[+0-9 ()\\-.\\u00a0\\u202f]+")

    /** Whether `text` is Instinct's number in any way it is written: "+1 (628) 304-8827", "628-304-8827", "16283048827". */
    fun isNumber(text: String): Boolean {
        val t = text.trim()
        if (!NUMBER.matches(t)) return false
        val digits = t.filter { it in '0'..'9' }
        return digits == DIGITS || digits == "1$DIGITS"
    }

    /** A title without the marks around it: emoji, a verified tick, dashes, anything that is not a letter or a number at either end. */
    private fun bare(text: String): String {
        var from = 0
        var to = text.length
        while (from < to && !text[from].isAsciiAlnum()) from++
        while (to > from && !text[to - 1].isAsciiAlnum()) to--
        return text.substring(from, to)
    }

    private fun Char.isAsciiAlnum() = this in 'A'..'Z' || this in 'a'..'z' || this in '0'..'9'

    /**
     * Whether a chat's title is Instinct: its name in any case, the Telegram name saved in Settings, or its number, with
     * marks (a tick, an emoji) allowed around it. "Instinct Gym" and "My instinct" are not.
     */
    fun isName(text: String, telegramName: String? = null): Boolean {
        val t = bare(text.trim())
        if (t.isEmpty()) return false
        if (t.equals(NAME, ignoreCase = true)) return true
        val own = telegramName?.let { bare(it.trim()) }.orEmpty()
        if (own.isNotEmpty() && t.equals(own, ignoreCase = true)) return true
        return isNumber(text)
    }

    private fun isNumberUri(uri: String): Boolean {
        val u = uri.trim()
        if (!u.startsWith("tel:", ignoreCase = true)) return false
        return isNumber(u.substring(4).replace("%2B", "+", ignoreCase = true).replace("%20", " "))
    }

    /**
     * Whether `post` is Instinct's chat: never a group; true for Instinct's own app (by its label, whatever its
     * package); else, in one of `apps`, when the title is Instinct's or a sender's uri is Instinct's number.
     */
    fun isInstinct(post: InstinctPost, apps: Set<String>, telegramName: String? = null): Boolean {
        if (post.group) return false
        if (post.label.trim().equals(OWN_APP_LABEL, ignoreCase = true)) return true
        if (post.pkg !in apps) return false
        return isName(post.title, telegramName) || post.people.any(::isNumberUri)
    }
}
