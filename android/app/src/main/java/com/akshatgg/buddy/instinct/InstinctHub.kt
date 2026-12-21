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
 * notification's reply action while that notification is in the shade (used only when the person picked an app and the reply
 * is that app's; in Telegram only the conversation learned to be Instinct's). It takes Instinct's conversation from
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
    private var ownApp: String? = null // the package Instinct's own app was last seen posting from (matched by its label)
    private var learnedTelegram: Pair<String, String>? = null // the Telegram name saved, and the conversation learned to be Instinct's
    private var learning = false // a send was made by opening Telegram's chat: a matching notification of the watch with only newer messages is that chat
    private var openedAt = 0L // when Buddy opened Telegram's chat for that send
    private var firstTelegram: String? = null // the first Telegram conversation matching the name since that opening
    private val ownSends = OwnSends() // what Buddy sent that has not come back in the notifications yet
    private var epoch = 0 // up by one at every stop(): a send that was under way when it happened leaves nothing behind
    private var workingClock: Job? = null

    override val modeOn: Boolean get() = settings.instinctMode

    override fun setMode(on: Boolean) {
        settings.instinctMode = on
    }

    override val offered: Boolean get() = settings.instinctMode || InstinctApp.of(settings.instinctApp) != null

    override val appLabel: String get() = (InstinctApp.of(settings.instinctApp) ?: InstinctApp.MESSAGES).label

    private fun telegramName(): String? = telegramUsername(settings.instinctTelegram)

    /** Whether a chat's title on screen in `app` is Instinct's (its name or number, and the Telegram name saved in Settings only in Telegram's app). */
    fun isName(title: String, app: String): Boolean = InstinctMatch.isNameIn(title, app, telegramName())

    private fun smsApps(): Set<String> = InstinctMatch.SMS_APPS + listOfNotNull(defaultSms())

    override fun isInstinct(post: InstinctPost): Boolean {
        if (!InstinctMatch.isInstinct(post, smsApps(), telegramName(), watching)) return false
        return telegramMayBeRead(post)
    }

    private fun isTelegramChat(post: InstinctPost) =
        post.pkg in InstinctMatch.TELEGRAM_APPS && !post.label.trim().equals(InstinctMatch.OWN_APP_LABEL, ignoreCase = true) && post.conversation.isNotEmpty()

    private fun learnedConversation(): String? = learnedTelegram?.takeIf { it.first == telegramName() }?.second

    /**
     * Telegram, once a conversation is learned, is read only from it; a different conversation matching the name then makes it
     * doubtful, so it is forgotten (and nothing of that other one is read). Before one is learned, a second conversation seen since
     * Buddy opened the chat means nobody can tell which is Instinct's: nothing is learned from this opening.
     */
    private fun telegramMayBeRead(post: InstinctPost): Boolean {
        if (!isTelegramChat(post)) return true
        val learned = learnedConversation()
        if (learned != null) {
            if (learned == post.conversation) return true
            forgetTelegram()
            return false
        }
        val first = firstTelegram
        if (first == null) firstTelegram = post.conversation else if (first != post.conversation) forgetTelegram()
        return true
    }

    /** Two conversations of Instinct's name: nothing is learned, a Telegram reply held is dropped, and the next send opens the chat again. */
    private fun forgetTelegram() {
        learnedTelegram = null
        learning = false
        firstTelegram = null
        held?.takeIf { it.app in InstinctMatch.TELEGRAM_APPS }?.let(::drop)
    }

    /**
     * Whether a held reply may be used: the person picked an app, the reply is that app's, and in Telegram it is the conversation
     * Buddy learned is Instinct's (a name alone is not Instinct there). Never a reply of another app.
     */
    private fun usable(reply: ReplyHandle?): Boolean {
        if (reply == null) return false
        val app = InstinctApp.of(settings.instinctApp) ?: return false
        if (!app.owns(reply.app, defaultSms())) return false
        return when (app) {
            InstinctApp.TELEGRAM -> {
                val name = telegramName()
                val learned = learnedTelegram
                name != null && learned != null && learned.first == name && reply.conversation.isNotEmpty() && reply.conversation == learned.second
            }
            InstinctApp.APP -> reply.app == ownApp
            else -> true
        }
    }

    private fun refreshReady() {
        isReady.value = usable(held)
    }

    /** Whether a reply that can be used is held now (Settings: "Connected"), as the settings stand at this moment. */
    fun readyNow(): Boolean = usable(held)

    // ---- asking ----

    override suspend fun ask(text: String, from: InstinctListener, spoken: Boolean, aside: suspend () -> Unit): InstinctAsked {
        val first = !watching
        val mine = epoch
        val asked = now() // the chat is opened after this moment
        watch() // before the send: a fast "On it" is never missed
        asker = from
        aloud = spoken
        val reply = held?.takeIf(::usable)
        ownSends.add(text) // before the send: its copy can come back before the send returns
        val result = try {
            sender.send(text, reply, aside)
        } catch (e: Throwable) {
            ownSends.forget(text)
            if (first) endWatch()
            throw e
        }
        // A reply that did not do it (its app took it back): the chat was opened instead, and the reply is not used again.
        if (reply != null && !(result is InstinctSent.Done && result.quiet)) drop(reply)
        if (mine != epoch) return afterStop(result) // Buddy was turned off during the send: nothing is recorded, watched or worked on
        if (result is InstinctSent.Failed || !notifsOn()) ownSends.forget(text) // it never went, or its copy will never be read back
        return when (result) {
            is InstinctSent.Done -> {
                learnTelegram(opened = !result.quiet, at = asked)
                sent(text)
                InstinctAsked.Sent(result.quiet, reading = notifsOn())
            }
            InstinctSent.Unsure -> {
                learnTelegram(opened = true, at = asked)
                sent(text)
                InstinctAsked.Unsure
            }
            // The person may press Send: the watch stays on, and Instinct is at work only once their message is found.
            // With the screen checked (no code), the chat on it was Instinct's, so it is the one a notification may be learned from.
            is InstinctSent.Ready -> {
                addLine(fromYou = true, text) // in the chat already; the person's own Send of it is Buddy's copy, not a phone message
                learnTelegram(opened = result.code == null, at = asked)
                InstinctAsked.Ready(result.line, result.code)
            }
            is InstinctSent.Failed -> {
                if (first) endWatch()
                InstinctAsked.Failed(result.line, result.code)
            }
        }
    }

    /**
     * A send that opened Telegram's chat (its link, the screen checked), at `at`: the matching Telegram notification of this watch
     * whose every message is newer than that (less TELEGRAM_SLACK_MS) tells which conversation it is. Opening the chat marks it
     * read, so its next notification holds only new messages; a stranger's unread chat carries older ones.
     */
    private fun learnTelegram(opened: Boolean, at: Long) {
        if (opened && InstinctApp.of(settings.instinctApp) == InstinctApp.TELEGRAM && learnedTelegram?.first != telegramName()) {
            learning = true
            openedAt = at
            firstTelegram = null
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

    /** How many lines of the conversation are held now (none once the watch is over). */
    internal fun keptLines(): Int = lines.size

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
        noteOwnApp(post)
        if (settings.buddyOn) {
            learn(post)
            // A Telegram reply is held only for the conversation learned to be Instinct's.
            if (reply != null && (post.pkg !in InstinctMatch.TELEGRAM_APPS || learnedConversation() == post.conversation)) keep(reply)
        }
        give(inbox.take(post, give = watching && settings.buddyOn, since = since))
    }

    private fun give(messages: List<PostMessage>) {
        for (m in messages) if (m.mine) fromTheShade(m.text) else fromInstinct(m.text)
    }

    override fun removed(key: String) {
        held?.takeIf { it.key == key }?.let(::drop)
    }

    override fun passed(pkg: String, key: String, intents: () -> List<Any>) {
        val reply = held ?: return
        if (reply.app != pkg || reply.key == key) return
        val mine = reply.intent ?: return
        // Another conversation of the same app carries the very same action: the app shares one reply between chats, so this one is no longer only Instinct's.
        if (intents().any { it == mine }) drop(reply)
    }

    override fun connected(posts: List<Pair<InstinctPost, ReplyHandle?>>, others: List<OtherPost>) {
        held = null
        isReady.value = false
        for ((post, reply) in posts) {
            if (!isInstinct(post)) continue
            noteOwnApp(post)
            // What is in the shade now is history, unless a watch is on and Buddy is on: then what came while the listener was away is
            // given (a message older than the watch never is), and what was taken before is not given twice.
            give(inbox.take(post, give = watching && settings.buddyOn, since = since))
            if (reply != null && settings.buddyOn && (post.pkg !in InstinctMatch.TELEGRAM_APPS || learnedConversation() == post.conversation)) keep(reply)
        }
        // The held reply's action may be shared with another chat's notification of the same app, as a post of one is checked.
        for (other in others) passed(other.pkg, other.key, other.intents)
    }

    override fun disconnected() {
        held = null
        isReady.value = false
    }

    /** A matching Telegram notification after a send that opened its chat, with only messages newer than that, gives that conversation's identity (memory only). */
    private fun learn(post: InstinctPost) {
        if (post.pkg in InstinctMatch.TELEGRAM_APPS && learning && watching && post.conversation.isNotEmpty()) {
            val name = telegramName() ?: return
            if (post.messages.any { it.at < openedAt - TELEGRAM_SLACK_MS }) return // an older message: a chat that was unread before, not the one just opened
            learnedTelegram = name to post.conversation
            learning = false
        }
    }

    private fun noteOwnApp(post: InstinctPost) {
        if (post.label.trim().equals(InstinctMatch.OWN_APP_LABEL, ignoreCase = true)) ownApp = post.pkg
    }

    /** A reply is held when it is the first, or it can be used, or the one held cannot be. */
    private fun keep(reply: ReplyHandle) {
        val now = held
        if (now == null || usable(reply) || !usable(now)) held = reply
        refreshReady()
    }

    private fun drop(reply: ReplyHandle) {
        if (held !== reply) return
        held = null
        isReady.value = false
    }

    /**
     * A message of the person's, found in Instinct's chat: Buddy's own send come back (it is in the chat already: not shown again,
     * and what was said aloud stays so), or one from their phone (shown as theirs; a short closing like "thanks" gives Instinct nothing to do).
     */
    private fun fromTheShade(text: String) {
        val own = ownSends.take(text)
        if (!own) {
            aloud = false
            addLine(fromYou = true, text)
        }
        if (!InstinctWords.isClosing(text)) setWorking(true)
        watch()
        if (!own) deliver { it.instinctMine(text) }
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
        learning = false
        firstTelegram = null
        lines.clear() // what was said is no longer kept once the watch is over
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
        ownSends.clear()
        learning = false
        firstTelegram = null
        learnedTelegram = null
        ownApp = null
    }

    companion object {
        const val WATCH_MS = 10 * 60_000L

        /** "Working" goes off by itself this long after the last send, phone message or progress note (the Mac's WORKING_MAX_MS). */
        const val WORKING_MAX_MS = 180_000L
        const val SKEW_MS = 60_000L

        /** A Telegram message may be this much older than Buddy opening the chat and still be new (the clocks of the two phones differ a little). */
        const val TELEGRAM_SLACK_MS = 5_000L
        const val RECENT_MAX = 8
    }
}
