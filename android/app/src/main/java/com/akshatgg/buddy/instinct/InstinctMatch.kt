package com.akshatgg.buddy.instinct

/** Instinct's own number, the one its chat has in an SMS or RCS app. */
const val INSTINCT_NUMBER = "+16283048827"

/** One message in a notification: its words, when its app says it was sent, and whether the person sent it. */
data class PostMessage(val text: String, val at: Long, val mine: Boolean)

/**
 * A messaging notification, read: its key, app, app's label, conversation title, group or not, the senders' uris, its messages
 * (oldest first; none until it is known to be Instinct's), which conversation it is (`conversation`: the notification's
 * shortcut id, else its tag and id), and whether the app posted it as a MessagingStyle (`styled`: only then is "not a group"
 * known for Telegram and Signal).
 */
data class InstinctPost(
    val key: String,
    val pkg: String,
    val label: String,
    val title: String,
    val group: Boolean,
    val people: List<String>,
    val messages: List<PostMessage>,
    val conversation: String = "",
    val styled: Boolean = true,
)

/**
 * Which notification is Instinct's chat. It is decided on the notification's app, title, group flag and the senders'
 * uris alone, before any of its messages is read: no other chat is read for this.
 *
 * How much a title is trusted depends on the app. In an SMS or RCS app the chat is the contact the person saved or its
 * number, and that is trusted. In Telegram and Signal anyone can be named "Instinct", so a name alone is never taken as
 * Instinct: it is read as Instinct's only while Buddy has a request out (a watch), and Telegram also needs the username
 * saved in Settings.
 */
object InstinctMatch {
    /** The SMS and RCS apps whose notifications may be Instinct's chat (the default SMS app is added at run time). */
    val SMS_APPS: Set<String> = setOf("com.google.android.apps.messaging", "com.samsung.android.messaging")

    /** Telegram's two apps, and Signal. */
    val TELEGRAM_APPS: Set<String> = setOf("org.telegram.messenger", "org.telegram.messenger.web")
    const val SIGNAL_APP = "org.thoughtcrime.securesms"

    /** Every app Instinct's chat may be read in. */
    val APPS: Set<String> = SMS_APPS + TELEGRAM_APPS + SIGNAL_APP

    /** What Instinct's own app is called on the phone. */
    const val OWN_APP_LABEL = "Instinct"
    private const val NAME = "instinct"
    private const val DIGITS = "6283048827" // Instinct's number without the country code

    // A number as a chat title or a uri shows it: digits with a sign, spaces, brackets, dashes and dots between them, nothing else.
    private val NUMBER = Regex("[+0-9 ()\\-.\\u00a0\\u202f]+")

    /**
     * Whether `text` is Instinct's number with its country code, in any way it is written: "+1 (628) 304-8827", "1 628-304-8827",
     * "16283048827". The ten digits alone are not: another country's number can end in them. `countryCode = false` is for a
     * sender's uri, where the SMS app itself says whose number it is.
     */
    fun isNumber(text: String, countryCode: Boolean = true): Boolean {
        val t = text.trim()
        if (!NUMBER.matches(t)) return false
        val digits = t.filter { it in '0'..'9' }
        return digits == "1$DIGITS" || (!countryCode && digits == DIGITS)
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
        return isNumber(u.substring(4).replace("%2B", "+", ignoreCase = true).replace("%20", " "), countryCode = false)
    }

    /**
     * Whether `post` is Instinct's chat: never a group; true for Instinct's own app (by its label, whatever its package); in an
     * SMS app (`smsApps`), when the title is Instinct's name or number or a sender's uri is its number, whether or not the
     * app posted a MessagingStyle; in Telegram, only during a watch, with `telegramName` saved, when the post is a
     * MessagingStyle one that is not a group and its title is Instinct's name or `telegramName`; in Signal, only during a
     * watch, the same with the name alone.
     */
    fun isInstinct(post: InstinctPost, smsApps: Set<String>, telegramName: String? = null, watching: Boolean = false): Boolean {
        if (post.group) return false
        if (post.label.trim().equals(OWN_APP_LABEL, ignoreCase = true)) return true
        return when (post.pkg) {
            in TELEGRAM_APPS -> watching && telegramName != null && post.styled && isName(post.title, telegramName)
            SIGNAL_APP -> watching && post.styled && isName(post.title)
            in smsApps -> isName(post.title) || post.people.any(::isNumberUri)
            else -> false
        }
    }

    /**
     * Whether a chat's title on screen is Instinct's in `app`: its name or number, and the Telegram name saved in Settings only
     * in Telegram's own app.
     */
    fun isNameIn(title: String, app: String, telegramName: String?): Boolean =
        isName(title, telegramName.takeIf { app in TELEGRAM_APPS })
}
