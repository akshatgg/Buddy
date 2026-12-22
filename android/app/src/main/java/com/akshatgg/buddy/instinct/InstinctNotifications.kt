package com.akshatgg.buddy.instinct

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat

/** The way to answer in Instinct's chat from its notification (kept in memory only; never written down). */
interface ReplyHandle {
    /** The notification it came from. */
    val key: String

    /** Its app's package. */
    val app: String

    /** Which conversation it answers in its app (the notification's shortcut id, else its tag and id): "" when not known. */
    val conversation: String get() = ""

    /** The action's PendingIntent, to see whether another notification of the same app shares it (never sent from here). */
    val intent: Any? get() = null

    /** Sends `text` as the person's reply. False when its app took it back (cancelled) or Android refused it. */
    fun send(text: String): Boolean
}

/** What a reply action offers, as ReplyPick sees it. */
data class ReplyOption(val freeForm: Boolean, val semanticReply: Boolean, val mutable: Boolean)

object ReplyPick {
    /** The index of the reply to use: a free-form, mutable one, the one marked "reply" first; else null. */
    fun pick(options: List<ReplyOption>): Int? {
        val usable = options.indices.filter { options[it].freeForm && options[it].mutable }
        return usable.firstOrNull { options[it].semanticReply } ?: usable.firstOrNull()
    }
}

/**
 * What BuddyNotifications hands Instinct's conversation to (the hub). Called on the main thread, where the listener's
 * own callbacks run. `isInstinct` is asked first, on a notification read, and nothing of a chat that is not Instinct's
 * goes further.
 */
interface InstinctFeed {
    /** Whether the post, read as far as its title, app and senders (no messages yet), is Instinct's chat. */
    fun isInstinct(post: InstinctPost): Boolean
    fun posted(post: InstinctPost, reply: ReplyHandle?)
    fun removed(key: String)

    /**
     * A notification of another conversation was posted by `pkg`: `intents` (read only when needed) are the PendingIntents of
     * its actions. A held reply of that app whose intent is one of them is dropped: the app shares one intent between chats.
     */
    fun passed(pkg: String, key: String, intents: () -> List<Any>)

    /**
     * The listener connected: what is in the shade now (their messages are history, not new), and `others`, the active
     * notifications of any other chat (tokens only), to see whether one of them shares the held reply's action.
     */
    fun connected(posts: List<Pair<InstinctPost, ReplyHandle?>>, others: List<OtherPost> = emptyList())
    fun disconnected()
}

/** Another chat's notification: its app and key, and (read only when needed) the PendingIntents of its actions. No text. */
class OtherPost(val pkg: String, val key: String, val intents: () -> List<Any>)

private const val COMPAT_TEMPLATE = "androidx.core.app.NotificationCompat.template"
private const val IS_GROUP = "android.isGroupConversation" // Notification.EXTRA_IS_GROUP_CONVERSATION (API 28)
private const val SENDER_PERSON = "sender_person"

private fun isMessagingStyle(extras: Bundle): Boolean =
    extras.getString(Notification.EXTRA_TEMPLATE)?.endsWith("MessagingStyle") == true ||
        extras.getString(COMPAT_TEMPLATE)?.endsWith("MessagingStyle") == true

/** Which conversation a notification belongs to in its app: its shortcut id when it has one, else its tag and id. */
internal fun conversationOf(shortcutId: String?, tag: String?, id: Int): String =
    if (!shortcutId.isNullOrEmpty()) "shortcut:$shortcutId" else "id:${tag.orEmpty()}\u0000$id"

/**
 * What Buddy reads of a notification to decide whether it is Instinct's chat: its app, title, group flag, the senders' uris and
 * which conversation it is. No message is read here (no text), so for any other chat nothing of what was said is ever looked
 * at. `withPeople` is for the SMS apps only, where a contact saved under another name is still known by its number.
 */
internal fun headOf(sbn: StatusBarNotification, label: String, withPeople: Boolean): InstinctPost? {
    val n = sbn.notification ?: return null
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
    val extras = n.extras ?: return null
    val styled = isMessagingStyle(extras)
    val title = (extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: extras.getCharSequence(Notification.EXTRA_TITLE))?.toString().orEmpty()
    // as the app says; an app that does not say takes a conversation title as a group, as MessagingStyle does
    val group = styled && if (extras.containsKey(IS_GROUP)) extras.getBoolean(IS_GROUP) else extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) != null
    val people = if (styled && withPeople) peopleOf(extras) else emptyList()
    return InstinctPost(sbn.key, sbn.packageName, label, title, group, people, emptyList(), conversationOf(n.shortcutId, sbn.tag, sbn.id), styled)
}

/** The senders' uris of a MessagingStyle notification: the people only, never a message's text. */
@Suppress("DEPRECATION")
private fun peopleOf(extras: Bundle): List<String> {
    if (Build.VERSION.SDK_INT < 28) return emptyList()
    val bundles = extras.getParcelableArray(Notification.EXTRA_MESSAGES) ?: return emptyList()
    return bundles.mapNotNull { (it as? Bundle)?.getParcelable<android.app.Person>(SENDER_PERSON)?.uri }.distinct()
}

/**
 * The messages of `sbn`, read only after its head matched. MessagingStyle (Google Messages, Telegram): every message
 * in it, oldest first, with who sent it. A message with no sender, or the style's own user, is the person's (their reply from
 * the notification, or one Buddy sent through it). Else one message, the notification's text. Empty when there is none.
 */
internal fun messagesOf(sbn: StatusBarNotification, label: String): List<PostMessage> {
    val n = sbn.notification ?: return emptyList()
    val extras = n.extras ?: return emptyList()
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
    if (style == null) {
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        if (text.isBlank()) return emptyList()
        val at = if (n.`when` > 0) n.`when` else sbn.postTime
        return listOf(PostMessage(text, at, mine = false))
    }
    val me = style.user
    return style.messages.mapNotNull { m ->
        val from = m.person
        val mine = isMine(from?.key, from?.name?.toString(), from == null, me.key, me.name?.toString())
        val words = m.text?.toString().orEmpty().ifBlank { if (m.dataUri != null) InstinctWords.fileLine(label) else "" }
        if (words.isBlank()) null else PostMessage(words, m.timestamp, mine)
    }
}

/** A message with no sender, or from the style's own user, is the person's. */
internal fun isMine(senderKey: String?, senderName: String?, noSender: Boolean, userKey: String?, userName: String?): Boolean =
    noSender || (senderKey != null && senderKey == userKey) || (senderKey == null && senderName == userName)

/** The post with its messages: the head, then what it says. Null when it says nothing Buddy can read. */
internal fun postOf(sbn: StatusBarNotification, head: InstinctPost): InstinctPost? {
    val messages = messagesOf(sbn, head.label)
    return if (messages.isEmpty()) null else head.copy(messages = messages)
}

/** The PendingIntents of a notification's actions (its own and the watch's): tokens only, no text. */
internal fun actionIntentsOf(sbn: StatusBarNotification): List<PendingIntent> =
    sbn.notification?.let(::actionsOf).orEmpty().mapNotNull { it.actionIntent }

/** The reply actions of a notification: its own, then the watch's (some apps put the reply only there). */
private fun actionsOf(n: Notification): List<Notification.Action> =
    n.actions.orEmpty().toList() + Notification.WearableExtender(n).actions

private fun optionOf(a: Notification.Action) = ReplyOption(
    freeForm = a.remoteInputs?.any { it.allowFreeFormInput } == true,
    semanticReply = Build.VERSION.SDK_INT >= 28 && a.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY,
    // From Android 12 a reply's PendingIntent must be mutable to carry the words; an immutable one would send nothing.
    mutable = if (Build.VERSION.SDK_INT >= 31) a.actionIntent?.isImmutable == false else true, // PendingIntent.isImmutable() is API 31
)

/** Instinct's reply action in `sbn`, ready to send through, or null when it has none Buddy can use. */
internal fun replyOf(context: Context, sbn: StatusBarNotification): ReplyHandle? {
    val n = sbn.notification ?: return null
    val actions = actionsOf(n).filter { it.actionIntent != null }
    val at = ReplyPick.pick(actions.map(::optionOf)) ?: return null
    return NotificationReply(sbn.key, sbn.packageName, conversationOf(n.shortcutId, sbn.tag, sbn.id), actions[at], context.applicationContext)
}

private class NotificationReply(
    override val key: String,
    override val app: String,
    override val conversation: String,
    private val action: Notification.Action,
    private val context: Context,
) : ReplyHandle {
    override val intent: Any? get() = action.actionIntent

    override fun send(text: String): Boolean {
        val inputs = action.remoteInputs ?: return false
        val words = Bundle()
        for (input in inputs) if (input.allowFreeFormInput) words.putCharSequence(input.resultKey, text)
        val fill = Intent().addFlags(Intent.FLAG_RECEIVER_FOREGROUND) // a reply is a broadcast: it goes at once
        RemoteInput.addResultsToIntent(inputs, fill, words)
        if (Build.VERSION.SDK_INT >= 28) RemoteInput.setResultsSource(fill, RemoteInput.SOURCE_FREE_FORM_INPUT)
        return try {
            action.actionIntent.send(context, 0, fill)
            true
        } catch (e: PendingIntent.CanceledException) {
            false // its app took it back: the next way is tried
        }
    }
}
