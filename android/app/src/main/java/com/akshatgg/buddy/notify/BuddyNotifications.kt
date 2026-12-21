package com.akshatgg.buddy.notify

import android.app.Notification
import android.content.pm.PackageManager
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.instinct.InstinctFeed
import com.akshatgg.buddy.instinct.InstinctPost
import com.akshatgg.buddy.instinct.ReplyHandle
import com.akshatgg.buddy.instinct.postOf
import com.akshatgg.buddy.instinct.replyOf

/**
 * Buddy can read your notifications: on only when the person turns it on in Android's Notification access settings.
 * Each notification posted goes into AppGraph's NotifStore (in memory only), and each one an app takes away leaves it.
 * Nothing is said or shown here: the chat reads the store when the person asks.
 *
 * Instinct's conversation only (instinct/InstinctMatch.kt) is also handed to InstinctHub: its messages while a request is
 * out, and its reply action, in memory. Every other chat is dropped before any of it goes further.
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
        shown?.forEach(::keep)
        tellInstinct { f -> f.connected(shown.orEmpty().mapNotNull { instinctOf(it, f) }) }
    }

    // Notification access turned off (or Android let go of the listener): nothing heard before is kept.
    override fun onListenerDisconnected() {
        store.clear()
        tellInstinct { it.disconnected() }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        keep(sbn)
        tellInstinct { f -> instinctOf(sbn, f)?.let { (post, reply) -> f.posted(post, reply) } }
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
     * Instinct's conversation in `sbn` with its reply action, or null for any other chat (Buddy's own included): the hub's
     * matcher is asked before the reply is looked at, and nothing of another chat is passed on.
     */
    private fun instinctOf(sbn: StatusBarNotification, f: InstinctFeed): Pair<InstinctPost, ReplyHandle?>? {
        if (sbn.packageName == packageName) return null
        val post = postOf(sbn, labelOf(sbn.packageName)) ?: return null
        if (!f.isInstinct(post)) return null
        return post to replyOf(this, sbn)
    }

    /**
     * Keeps one notification. Reading one can throw (a bad parcel in its extras, its app gone): that one is skipped, and
     * only a fixed line is logged, never what it says.
     */
    private fun keep(sbn: StatusBarNotification) {
        if (!store.posted(sbn.key) { notifOf(sbn) }) Log.w("Buddy", "notifications: skipped one that could not be read")
    }

    private fun notifOf(sbn: StatusBarNotification): Notif? {
        val n = sbn.notification ?: return null
        val extras = n.extras ?: return null
        return notifFrom(
            key = sbn.key, pkg = sbn.packageName, own = packageName,
            // A foreground service's own (a music player, a download) can be swiped away on Android 14, so is no
            // longer "ongoing": it is skipped all the same.
            ongoing = sbn.isOngoing || n.flags and Notification.FLAG_FOREGROUND_SERVICE != 0,
            summary = n.flags and Notification.FLAG_GROUP_SUMMARY != 0, category = n.category,
            app = labelOf(sbn.packageName),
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
