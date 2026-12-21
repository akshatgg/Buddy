package com.akshatgg.buddy.instinct

import android.util.Log
import com.akshatgg.buddy.store.AppSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** One line of the conversation with Instinct: what the person sent it (`fromYou`) or what it said. */
data class InstinctLine(val fromYou: Boolean, val text: String, val at: Long)

/** A chat that shows Instinct's conversation (PanelModel). Called on the main thread. */
interface InstinctListener {
    val onScreen: Boolean
    fun instinctSaid(text: String, aloud: Boolean)
    fun instinctMine(text: String)
}

/** Where a line goes when no chat takes it: the speech bubble, and the voice when the request was said. */
fun interface InstinctAlone {
    fun said(line: String, aloud: Boolean)
}

sealed interface InstinctAsked {
    /** Sent. `reading`: Notification access is on, so Instinct's answer can be read. */
    data class Sent(val quiet: Boolean, val reading: Boolean) : InstinctAsked

    data object Unsure : InstinctAsked
    data class Ready(val line: String, val code: String?) : InstinctAsked
    data class Failed(val line: String, val code: String?) : InstinctAsked
}

/** What a chat needs of Instinct (a fake in PanelModel's tests). */
interface InstinctAsking {
    val modeOn: Boolean
    fun setMode(on: Boolean)

    /** The header's Instinct button shows: Instinct's app picked in Settings, or the mode on. */
    val offered: Boolean

    /** The name of the app Instinct is reached in, as the person knows it ("Messages" until they pick one): for "Check Messages". */
    val appLabel: String
    suspend fun ask(text: String, from: InstinctListener, spoken: Boolean, aside: suspend () -> Unit): InstinctAsked
    fun recent(): List<InstinctLine>
    fun attach(listener: InstinctListener)
    fun detach(listener: InstinctListener)
}

/**
 * The one Instinct of the process (AppGraph.instinct). It holds, in memory only: the watch (from a request until ten minutes
 * after Instinct's last message), whether Instinct is at work, the last few lines, the chats that show them, and Instinct's
 * notification's reply action while that notification is in the shade. It takes Instinct's conversation from
 * BuddyNotifications (InstinctFeed) and sends through InstinctSender. Everything here runs on the main thread, where the
 * listener's own callbacks run; `scope` is Main. A message is shown only while the watch is on and Buddy is on: what came
 * before or outside it is taken and never shown later.
 */
class InstinctHub(
    private val scope: CoroutineScope,
    private val sender: InstinctSending,
    private val settings: AppSettings,
    private val notifsOn: () -> Boolean,
    private val defaultSms: () -> String?,
    private val alone: InstinctAlone,
    private val now: () -> Long = System::currentTimeMillis,
) : InstinctAsking, InstinctFeed {
    private val isWorking = MutableStateFlow(false)
    private val isReady = MutableStateFlow(false)

    /** Instinct is at work on a request: from the send until its answer (an "On it" does not end it), or the end of the watch. */
    val working: StateFlow<Boolean> = isWorking.asStateFlow()

    /** A reply action is held (Settings: "Connected"). */
    val ready: StateFlow<Boolean> = isReady.asStateFlow()

    private val inbox = InstinctInbox()
    private val listeners = mutableListOf<InstinctListener>()
    private val lines = ArrayDeque<InstinctLine>()
    private var asker: InstinctListener? = null
    private var aloud = false
    private var watching = false
    private var since = 0L
    private var watch: Job? = null
    private var held: ReplyHandle? = null
    private var lastAsked = ""
    private var sending: String? = null // the text being sent now: its echo may come before the send returns
    private var epoch = 0 // up by one at every stop(): a send that was under way when it happened leaves nothing behind
    private var workingClock: Job? = null

    override val modeOn: Boolean get() = settings.instinctMode

    override fun setMode(on: Boolean) {
        settings.instinctMode = on
    }

    override val offered: Boolean get() = settings.instinctMode || InstinctApp.of(settings.instinctApp) != null

    override val appLabel: String get() = (InstinctApp.of(settings.instinctApp) ?: InstinctApp.MESSAGES).label

    private fun telegramName(): String? = telegramUsername(settings.instinctTelegram)

    /** Whether a chat's title is Instinct's (its name, its number, or the Telegram name saved in Settings). */
    fun isName(title: String): Boolean = InstinctMatch.isName(title, telegramName())

    override fun isInstinct(post: InstinctPost): Boolean =
        InstinctMatch.isInstinct(post, InstinctMatch.APPS + listOfNotNull(defaultSms()), telegramName())

    // ---- asking ----

    override suspend fun ask(text: String, from: InstinctListener, spoken: Boolean, aside: suspend () -> Unit): InstinctAsked {
        val first = !watching
        val mine = epoch
        watch() // before the send: a fast "On it" is never missed
        asker = from
        aloud = spoken
        val reply = held
        sending = text
        val result = try {
            sender.send(text, reply, aside)
        } catch (e: Throwable) {
            if (first) endWatch()
            throw e
        } finally {
            sending = null
        }
        // A reply that did not do it (its app took it back): the chat was opened instead, and the reply is not used again.
        if (reply != null && !(result is InstinctSent.Done && result.quiet)) drop(reply)
        if (mine != epoch) return afterStop(result) // Buddy was turned off during the send: nothing is recorded, watched or worked on
        return when (result) {
            is InstinctSent.Done -> {
                sent(text)
                InstinctAsked.Sent(result.quiet, reading = notifsOn())
            }
            InstinctSent.Unsure -> {
                sent(text)
                InstinctAsked.Unsure
            }
            // The person may press Send: the watch stays on, and Instinct is at work only once their message is found.
            is InstinctSent.Ready -> InstinctAsked.Ready(result.line, result.code)
            is InstinctSent.Failed -> {
                if (first) endWatch()
                InstinctAsked.Failed(result.line, result.code)
            }
        }
    }

    /** What the chat is told of a send that finished after stop(): the same words, with no watch, line or working left behind. */
    private fun afterStop(result: InstinctSent): InstinctAsked = when (result) {
        is InstinctSent.Done -> InstinctAsked.Sent(result.quiet, reading = notifsOn())
        InstinctSent.Unsure -> InstinctAsked.Unsure
        is InstinctSent.Ready -> InstinctAsked.Ready(result.line, result.code)
        is InstinctSent.Failed -> InstinctAsked.Failed(result.line, result.code)
    }

    private fun sent(text: String) {
        lastAsked = text
        addLine(fromYou = true, text)
        setWorking(true)
    }

    /**
     * Working on or off. Turning it on needs Buddy to be able to read Instinct's answer (Notification access), and starts its own
     * WORKING_MAX_MS clock (not the watch's end): a send, a message from the phone or an under-way note start it over, and with no
     * answer or note for that long it goes off by itself.
     */
    private fun setWorking(on: Boolean) {
        workingClock?.cancel()
        workingClock = null
        if (on && notifsOn()) {
            isWorking.value = true
            workingClock = scope.launch {
                delay(WORKING_MAX_MS)
                workingClock = null
                isWorking.value = false
            }
        } else {
            isWorking.value = false
        }
    }

    override fun recent(): List<InstinctLine> = if (watching) lines.toList() else emptyList()

    override fun attach(listener: InstinctListener) {
        if (listener !in listeners) listeners += listener
    }

    override fun detach(listener: InstinctListener) {
        listeners -= listener
        if (asker === listener) asker = null
    }

    // ---- what the notifications say ----

    override fun posted(post: InstinctPost, reply: ReplyHandle?) {
        if (!isInstinct(post)) return // nothing of another chat is touched
        if (reply != null) keep(reply)
        val given = inbox.take(post, give = watching && settings.buddyOn, since = since)
        for (m in given) if (m.mine) fromTheShade(m.text) else fromInstinct(m.text)
    }

    override fun removed(key: String) {
        held?.takeIf { it.key == key }?.let(::drop)
    }

    override fun connected(posts: List<Pair<InstinctPost, ReplyHandle?>>) {
        held = null
        isReady.value = false
        for ((post, reply) in posts) {
            if (!isInstinct(post)) continue
            inbox.take(post, give = false, since = 0) // what is in the shade now is history
            if (reply != null) keep(reply)
        }
    }

    override fun disconnected() {
        held = null
        isReady.value = false
    }

    /** The reply of the picked app, else the newest: kept when it is from the picked app, or none held is. */
    private fun keep(reply: ReplyHandle) {
        val now = held
        if (now == null || isPicked(reply.app) || !isPicked(now.app)) {
            held = reply
            isReady.value = true
        }
    }

    private fun drop(reply: ReplyHandle) {
        if (held !== reply) return
        held = null
        isReady.value = false
    }

    private fun isPicked(pkg: String): Boolean = when (InstinctApp.of(settings.instinctApp)) {
        InstinctApp.MESSAGES -> pkg == defaultSms() || pkg in InstinctMatch.APPS - InstinctMatch.TELEGRAM_APPS - InstinctMatch.SIGNAL_APP
        InstinctApp.TELEGRAM -> pkg in InstinctMatch.TELEGRAM_APPS
        InstinctApp.SIGNAL -> pkg == InstinctMatch.SIGNAL_APP
        InstinctApp.APP, null -> false
    }

    /** A message of the person's, found in Instinct's chat: Buddy's own send echoed (skipped), or their reply from the shade. */
    private fun fromTheShade(text: String) {
        val t = text.trim()
        if (t == lastAsked.trim() || t == sending?.trim()) return
        lastAsked = text
        aloud = false
        addLine(fromYou = true, text)
        if (!InstinctWords.isClosing(text)) setWorking(true) // "thanks" from the phone gives Instinct nothing to do
        watch()
        deliver { it.instinctMine(text) }
    }

    private fun fromInstinct(text: String) {
        addLine(fromYou = false, text)
        watch()
        if (!InstinctWords.looksUnderWay(text)) setWorking(false) // an acknowledgement or a progress note leaves it working,
        else if (isWorking.value) setWorking(true) // and keeps the clock going
        val chat = target()
        if (chat == null) {
            alone.said(InstinctWords.aloneLine(text), aloud)
            return
        }
        deliver(chat) { it.instinctSaid(text, aloud) }
    }

    /** The chat on screen, else the chat that asked (while it is still there). */
    private fun target(): InstinctListener? = listeners.firstOrNull { it.onScreen } ?: asker?.takeIf { it in listeners }

    private fun deliver(chat: InstinctListener? = target(), what: (InstinctListener) -> Unit) {
        if (chat == null) return
        try {
            what(chat)
        } catch (e: RuntimeException) {
            Log.w("Buddy", "instinct: a chat could not take a line") // a listener never breaks the watch
        }
    }

    private fun addLine(fromYou: Boolean, text: String) {
        lines.addLast(InstinctLine(fromYou, text, now()))
        while (lines.size > RECENT_MAX) lines.removeFirst()
    }

    // ---- the watch ----

    /** Starts the watch, or gives a watch going ten more minutes. */
    private fun watch() {
        if (!watching) {
            watching = true
            since = now() - SKEW_MS
            lines.clear()
        }
        watch?.cancel()
        watch = scope.launch {
            delay(WATCH_MS)
            endWatch()
        }
    }

    private fun endWatch() {
        watch?.cancel()
        watch = null
        watching = false
        asker = null
        setWorking(false)
    }

    /** Buddy turned off (or the service ended): nothing is watched, held, shown or told any more. */
    fun stop() {
        epoch++
        endWatch()
        listeners.clear()
        lines.clear()
        held = null
        isReady.value = false
        lastAsked = ""
    }

    companion object {
        const val WATCH_MS = 10 * 60_000L

        /** "Working" goes off by itself this long after the last send, phone message or progress note (the Mac's WORKING_MAX_MS). */
        const val WORKING_MAX_MS = 180_000L
        const val SKEW_MS = 60_000L
        const val RECENT_MAX = 8
    }
}
