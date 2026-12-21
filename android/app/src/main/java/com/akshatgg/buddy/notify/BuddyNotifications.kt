package com.akshatgg.buddy.notify

import android.app.Notification
import android.content.pm.PackageManager
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.instinct.InstinctFeed
import com.akshatgg.buddy.instinct.InstinctMatch
import com.akshatgg.buddy.instinct.InstinctPost
import com.akshatgg.buddy.instinct.OtherPost
import com.akshatgg.buddy.instinct.ReplyHandle
import com.akshatgg.buddy.instinct.actionIntentsOf
import com.akshatgg.buddy.instinct.headOf
import com.akshatgg.buddy.instinct.postOf
import com.akshatgg.buddy.instinct.replyOf

/**
 * Buddy can read your notifications: on only when the person turns it on in Android's Notification access settings.
 * Each notification posted goes into AppGraph's NotifStore (in memory only), and each one an app takes away leaves it: of each,
 * the store keeps the app, a title and one line, so that "who messaged me?" can be answered. Nothing is said or shown here:
 * the chat reads the store when the person asks.
 *
 * The Instinct path is separate, and what follows is its promise only. Instinct's conversation only (instinct/InstinctMatch.kt)
 * is also handed to InstinctHub. Which chat that is, is decided on a
 * notification's app, title, group flag and senders before any message of it is read; for every other chat nothing that was
 * said is read at all, only its app and the tokens of its actions (to see whether one reply button is shared). Of Instinct's
 * chat the hub holds, in memory only and never saved or sent anywhere: its reply action while its notification is in the shade;
 * a fingerprint of each message seen (never its words); the last few lines of the conversation while a request is out,
 * dropped when it is over; and the texts Buddy sent, until they come back. In Telegram a chat is read as
 * Instinct's only while a request is out, and once one is learned, only that one. Signal is not read. Nothing of Instinct is held or shown while Buddy is off.
 */
class BuddyNotifications : NotificationListenerService() {
    private val store get() = AppGraph.instance.notifs
    private val feed: InstinctFeed? get() = instinct?.invoke()

    override fun onListenerConnected() {
        store.clear()
        // What is in the shade already. Android may refuse while it is still connecting (a SecurityException), or fail
        // to hand the list over; each one in it is read on its own (keep).
        val shown = try {
            activeNotifications
        } catch (e: RuntimeException) {
            Log.w("Buddy", "notifications: could not read the shade")
            null
        }
        val labels = HashMap<String, String>() // an app's name is looked up once per notification
        shown?.forEach { keep(it, labelOf(it.packageName).also { l -> labels[it.key] = l }) }
        tellInstinct { f ->
            val found = ArrayList<Pair<InstinctPost, ReplyHandle?>>()
            val others = ArrayList<OtherPost>()
            for (sbn in shown.orEmpty()) {
                if (sbn.packageName == packageName) continue
                val one = instinctOf(sbn, f, labels[sbn.key] ?: labelOf(sbn.packageName))
                if (one != null) found += one else others += OtherPost(sbn.packageName, sbn.key) { actionIntentsOf(sbn) }
            }
            f.connected(found, others)
        }
    }

    // Notification access turned off (or Android let go of the listener): nothing heard before is kept.
    override fun onListenerDisconnected() {
        store.clear()
        tellInstinct { it.disconnected() }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val label = labelOf(sbn.packageName)
        keep(sbn, label)
        tellInstinct { f ->
            val found = instinctOf(sbn, f, label)
            if (found != null) f.posted(found.first, found.second) else passed(sbn, f)
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        store.remove(sbn.key)
        tellInstinct { it.removed(sbn.key) }
    }

    /** Runs `what` on the hub, apart from the store: a bad parcel or a hub that throws only logs a fixed line and never stops NotifStore. */
    private fun tellInstinct(what: (InstinctFeed) -> Unit) {
        val f = feed ?: return
        try {
            what(f)
        } catch (e: RuntimeException) {
            Log.w("Buddy", "notifications: Instinct could not read one")
        }
    }

    /**
     * Instinct's conversation in `sbn` with its reply action, or null for any other chat (Buddy's own included). The hub's
     * matcher is asked on the notification's app, title, group flag and senders alone: its messages are read only when it
     * said yes, and for any other chat nothing that was said is parsed.
     */
    private fun instinctOf(sbn: StatusBarNotification, f: InstinctFeed, label: String): Pair<InstinctPost, ReplyHandle?>? {
        if (sbn.packageName == packageName) return null
        val smsApp = sbn.packageName in InstinctMatch.SMS_APPS || sbn.packageName == AppGraph.instance.defaultSmsPackage.get()
        val head = headOf(sbn, label, withPeople = smsApp) ?: return null
        if (!f.isInstinct(head)) return null
        val post = postOf(sbn, head) ?: return null
        return post to replyOf(this, sbn)
    }

    /** Another chat's notification: only its app and its actions' PendingIntents are looked at (tokens, no text). */
    private fun passed(sbn: StatusBarNotification, f: InstinctFeed) {
        if (sbn.packageName == packageName) return
        f.passed(sbn.packageName, sbn.key) { actionIntentsOf(sbn) }
    }

    /**
     * Keeps one notification. Reading one can throw (a bad parcel in its extras, its app gone): that one is skipped, and
     * only a fixed line is logged, never what it says.
     */
    private fun keep(sbn: StatusBarNotification, label: String) {
        if (!store.posted(sbn.key) { notifOf(sbn, label) }) Log.w("Buddy", "notifications: skipped one that could not be read")
    }

    private fun notifOf(sbn: StatusBarNotification, label: String): Notif? {
        val n = sbn.notification ?: return null
        val extras = n.extras ?: return null
        return notifFrom(
            key = sbn.key, pkg = sbn.packageName, own = packageName,
            // A foreground service's own (a music player, a download) can be swiped away on Android 14, so is no
            // longer "ongoing": it is skipped all the same.
            ongoing = sbn.isOngoing || n.flags and Notification.FLAG_FOREGROUND_SERVICE != 0,
            summary = n.flags and Notification.FLAG_GROUP_SUMMARY != 0, category = n.category,
            app = label,
            title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString(),
            text = (extras.getCharSequence(Notification.EXTRA_TEXT) ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT))?.toString(),
            at = sbn.postTime,
        )
    }

    /** The app's name. Android 11 and later show it for the apps the manifest's <queries> can see (the home screen's). */
    private fun labelOf(pkg: String): String = try {
        val info = if (Build.VERSION.SDK_INT >= 33) {
            packageManager.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION") packageManager.getApplicationInfo(pkg, 0)
        }
        packageManager.getApplicationLabel(info).toString()
    } catch (e: PackageManager.NameNotFoundException) {
        pkg
    }

    companion object {
        /** Where Instinct's conversation goes: set once by the app's graph to its InstinctHub, null until then (nothing of Instinct is read). */
        @Volatile var instinct: (() -> InstinctFeed)? = null
    }
}
