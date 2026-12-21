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
    fun isInstinct(post: InstinctPost): Boolean
    fun posted(post: InstinctPost, reply: ReplyHandle?)
    fun removed(key: String)

    /** The listener connected: what is in the shade now (their messages are history, not new). */
    fun connected(posts: List<Pair<InstinctPost, ReplyHandle?>>)
    fun disconnected()
}

/**
 * A notification as InstinctMatch and InstinctInbox read it. MessagingStyle (Google Messages, Telegram, Signal): every
 * message in it, oldest first, with who sent it. A message with no sender, or the style's own user, is the person's
 * (their reply from the notification, or one Buddy sent through it). Else one message, the notification's text.
 */
internal fun postOf(sbn: StatusBarNotification, label: String): InstinctPost? {
    val n = sbn.notification ?: return null
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
    val extras = n.extras ?: return null
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
    val title = (style?.conversationTitle
        ?: extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)
        ?: extras.getCharSequence(Notification.EXTRA_TITLE))?.toString().orEmpty()
    if (style == null) {
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        if (text.isBlank()) return null
        val at = if (n.`when` > 0) n.`when` else sbn.postTime
        return InstinctPost(sbn.key, sbn.packageName, label, title, group = false, people = emptyList(), messages = listOf(PostMessage(text, at, mine = false)))
    }
    val me = style.user
    val messages = style.messages.mapNotNull { m ->
        val from = m.person
        val mine = from == null || (from.key != null && from.key == me.key) || (from.key == null && from.name?.toString() == me.name?.toString())
        val words = m.text?.toString().orEmpty().ifBlank { if (m.dataUri != null) InstinctWords.fileLine(label) else "" }
        if (words.isBlank()) null else PostMessage(words, m.timestamp, mine)
    }
    val people = style.messages.mapNotNull { it.person?.uri }.distinct()
    return InstinctPost(sbn.key, sbn.packageName, label, title, style.isGroupConversation, people, messages)
}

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
    return NotificationReply(sbn.key, sbn.packageName, actions[at], context.applicationContext)
}

private class NotificationReply(
    override val key: String,
    override val app: String,
    private val action: Notification.Action,
    private val context: Context,
) : ReplyHandle {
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
