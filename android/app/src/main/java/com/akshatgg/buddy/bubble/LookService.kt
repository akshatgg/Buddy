package com.akshatgg.buddy.bubble

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_LENGTH
import android.view.accessibility.AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_START_INDEX
import android.view.accessibility.AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY
import androidx.core.os.BundleCompat
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.agent.AgentStop
import com.akshatgg.buddy.agent.ServiceHands
import com.akshatgg.buddy.calls.Confirm
import com.akshatgg.buddy.calls.WhatsAppCallScreen
import com.akshatgg.buddy.instinct.InstinctChat
import com.akshatgg.buddy.instinct.InstinctChatScreen
import com.akshatgg.buddy.instinct.InstinctMatch
import com.akshatgg.buddy.message.ChatState
import com.akshatgg.buddy.message.WhatsAppScreen
import com.akshatgg.buddy.typing.BoxText
import com.akshatgg.buddy.typing.Tag
import com.akshatgg.buddy.typing.TagFlow
import com.akshatgg.buddy.typing.TagShow
import com.akshatgg.buddy.typing.TagTrace
import com.akshatgg.buddy.typing.TypingTarget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Buddy's one Accessibility service, turned on by the person in Android's settings after Settings' disclosure
 * (optional, and only they can turn it on or off). It has two kinds of job, and nothing else.
 *
 * **Typing help**, which works without anyone asking it to do anything for them:
 *
 *  - Look where I type: tells the floating head where the text box the person types in is, so that it turns toward it
 *    (Look.kt, BubbleService). For that it reads only where things are, never the text.
 *  - It remembers the last text box the person typed in (a reference to it, TypingTarget, not its text) and the app
 *    they are in, so that the chat can name the app and find the box after the panel opened over it.
 *  - When the chat asks, and only then, it reads that box's text (`read`: the chat's "box" step, and the text it has
 *    before Buddy puts words in, for Undo) or sets it (`write`).
 *  - Fix where I type (TagFlow, while Buddy and that setting are on): it looks at the text of a box as the person
 *    types in it, only to see whether it has "@buddy" (or the buddy's name) in it. When it does and they pause, it
 *    reads that box, sends the AI only the paragraph the tag ends (and what they wrote after the tag), and sets the box
 *    to the AI's text in its place; a tap on "Fixed ✅" puts the old text back.
 *  - It presses WhatsApp's Send and Call, and Send in the person's Instinct chat (Messages or Telegram), when the chat or a
 *    call asks and the screen still shows what was asked for.
 *
 * **The agent's hands** (`hands`, agent/ServiceHands.kt, behind the `ScreenHands` interface), only while "Use my phone for
 * me" is on and the person has asked Buddy to do something, until the job is done or they stop it: it reads the whole
 * screen of the app in front (its dialogs, menus and the notification shade) as a list of things with names, takes
 * pictures of the screen, and taps, swipes, scrolls, presses the system buttons and types in other apps, as the person
 * would. Asking first before sending, paying, deleting or changing settings, and never opening a password app, is the agent
 * loop's job (agent/), checked there; every one of these runs because that loop called it, and this service reads and
 * does nothing of its own accord. To settle after an act and to guess that the person took over, it keeps the
 * kind, app and time of the latest events in memory (never what they say); it never writes them down.
 *
 * A password box is never kept, read, looked at or written, by either job. It logs nothing and keeps no text: what it
 * reads goes to the chat, to TagFlow or to the agent loop in this process, and from there only with the person's
 * question, the tagged paragraph or their task, to their AI. look_service.xml and the disclosure say so in the same words
 * (`look_service_description`); the three must always agree.
 */
class LookService : AccessibilityService() {
    private val target by lazy { TypingTarget(packageName, ::recycle, ::copy) }

    /** The agent's hands on the phone (ScreenHands): what the loop calls, only while it has a job. */
    val hands: ServiceHands by lazy { ServiceHands(this, packageName) }
    private var scope: CoroutineScope? = null
    private var tags: TagFlow? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        running = this
        val graph = AppGraph.instance
        val settings = graph.settings
        val mine = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        scope = mine
        // The clicks, scrolls and window changes of other apps are listened to (and what a job saw is kept) only while a job runs.
        mine.launch { AgentStop.active.collect { hands.working(it) } }
        tags = TagFlow(
            scope = mine,
            box = graph.typeIn,
            ask = graph.ask,
            wanted = { settings.buddyOn && settings.tagOn },
            names = { Tag.tagNames(settings.buddyName) },
            show = BusTagShow,
        )
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val from = event.packageName?.toString()
        val fromBuddy = from == packageName
        val keyboard = keyboardPackage()
        val fromKeyboard = from != null && from == keyboard
        val type = event.eventType
        hands.onEvent(event, keyboard) // the kind, app and time only: for settling and the took-over guess
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) target.onWindow(from, fromKeyboard)
        if (fromBuddy || fromKeyboard) return // LookFilter says NONE, and TypingTarget keeps nothing of theirs
        // Only the agent's hands want these (settling, took over): the head and the tag have nothing to do with them.
        if (type == AccessibilityEvent.TYPE_VIEW_CLICKED || type == AccessibilityEvent.TYPE_VIEW_LONG_CLICKED ||
            type == AccessibilityEvent.TYPE_VIEW_SCROLLED || type == AccessibilityEvent.TYPE_WINDOWS_CHANGED
        ) {
            return
        }
        if (type == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) {
            contentChanged(event, from)
            return
        }
        // The box: the event's own, or, from an app whose own box does not say it is one (a custom one), the box that
        // has the keyboard now.
        val source = if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) null else event.source
        val node = if (type == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED && (source == null || !isBox(source))) {
            source?.let(::recycle)
            focusedBox(from)
        } else {
            source
        }
        try {
            val editable = node?.let(::isBox) == true
            val password = node?.isPassword == true
            if (node != null && editable && type in BOX_EVENTS) {
                // A copy is kept, which only TypingTarget touches (under its lock): this one is used below for the
                // look, on this thread, while the chat may be using the kept one on another.
                if (password) target.onPassword(from) else target.onBox(from, copy(node))
            }
            if (type == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED && node != null && editable) {
                // Fix where I type: only to look for the tag, and never in a password box.
                TagTrace.typedIn(labelOf(from))
                if (password || event.isPassword) tags?.stop() else tags?.onTyped(typed(event, node))
            }
            if (!BubbleBus.listening) return // no buddy on screen: nobody to turn
            when (LookFilter.action(type, fromBuddy, fromKeyboard, editable, password)) {
                LookAction.LOOK -> node?.let(::where)?.let { BubbleBus.lookAt(it.x, it.y) }
                LookAction.AWAY -> BubbleBus.lookAway()
                LookAction.NONE -> Unit
            }
        } finally {
            node?.let(::recycle)
        }
    }

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        if (running === this) running = null
        // A phone job cannot read or touch anything without this service: it ends, with its own line.
        AgentStop.request(AgentStop.Reason.ACCESSIBILITY_OFF)
        hands.close()
        tags?.stop()
        tags = null
        scope?.cancel()
        scope = null
        BubbleBus.lookAway()
        super.onDestroy()
    }

    private var lastContentLook = 0L // when a content change was last looked at for a box's text (contentChanged)

    /**
     * Some apps' own text boxes (drawn by the app, not Android's) say a change of text only as "the window's content
     * changed". With Fix where I type on, such a change from the app the person types in is looked at, at most every
     * CONTENT_LOOK_MS: the box with the keyboard, if it is one, is taken as typed in.
     */
    private fun contentChanged(event: AccessibilityEvent, from: String?) {
        if (from == null || tags == null || from == packageName) return
        if (event.contentChangeTypes and AccessibilityEvent.CONTENT_CHANGE_TYPE_TEXT == 0) return
        val settings = AppGraph.instance.settings
        if (!settings.buddyOn || !settings.tagOn) return
        val now = SystemClock.uptimeMillis()
        if (now - lastContentLook < CONTENT_LOOK_MS) return
        lastContentLook = now
        val box = focusedBox(from) ?: return
        try {
            if (box.isPassword) return
            target.onBox(from, copy(box))
            TagTrace.typedIn(labelOf(from))
            tags?.onTyped(if (box.isShowingHintText) "" else box.text ?: "")
        } finally {
            recycle(box)
        }
    }

    /** A node Buddy can type in: one that says it is editable, or that takes its text set (some apps' own boxes). */
    private fun isBox(node: AccessibilityNodeInfo): Boolean =
        node.isEditable || node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SET_TEXT }

    /** The box that has the keyboard now, in `from`'s window (not Buddy's, not a password's), or null. */
    private fun focusedBox(from: String?): AccessibilityNodeInfo? {
        val focused = try {
            findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        } catch (e: RuntimeException) {
            null
        } ?: return null
        if (focused.packageName?.toString() != from || from == packageName || !isBox(focused)) {
            recycle(focused)
            return null
        }
        return focused
    }

    /** An app's label, for Settings' last step of Fix where I type, or its package when it has none. */
    private fun labelOf(pkg: String?): String? {
        if (pkg == null) return null
        return try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString().trim().ifEmpty { pkg }
        } catch (e: PackageManager.NameNotFoundException) {
            pkg
        }
    }

    /** The text a box changed to: the event's, else the box's own (empty while it only shows its hint). */
    private fun typed(event: AccessibilityEvent, box: AccessibilityNodeInfo): CharSequence {
        val said = event.text.joinToString("")
        if (said.isNotEmpty()) return said
        return if (box.isShowingHintText) "" else box.text ?: ""
    }

    private val whatsApp = WhatsAppScreen<AccessibilityNodeInfo>(
        byId = { root, id -> root.findAccessibilityNodeInfosByViewId(id).orEmpty() },
        text = { it.text?.toString() }, describe = { it.contentDescription?.toString() },
        kids = { n -> (0 until n.childCount).mapNotNull { n.getChild(it) } },
        idOf = { it.viewIdResourceName }, hint = { it.isShowingHintText },
    )

    /**
     * The root of app `app`'s window, or null when it is not on screen. Its window is looked for among all the
     * interactive ones first, as Buddy's own floating head or the system may be the active one while the app shows;
     * the active window is the fallback. The caller recycles it.
     */
    private fun appRoot(app: String): AccessibilityNodeInfo? {
        for (window in windows) {
            val root = window.root
            if (root?.packageName?.toString() == app) return root
            root?.let(::recycle)
        }
        val active = rootInActiveWindow ?: return null
        if (active.packageName?.toString() == app) return active
        recycle(active)
        return null
    }

    /** The open WhatsApp chat (its name and its box), or null when WhatsApp (`app`) is not showing a chat. Off the main thread. */
    fun whatsAppChat(app: String): ChatState? {
        val root = appRoot(app) ?: return null
        try {
            return whatsApp.chat(root, app)
        } finally {
            recycle(root)
        }
    }

    /**
     * Presses Send in the open WhatsApp chat, only when the screen it is found on still shows `name`'s chat with
     * exactly `text` in its box (checked at the press, as the chat may have changed since Buddy last looked). False
     * when anything is off, Send is not there, or it did not take the press. Off the main thread.
     */
    fun pressWhatsAppSend(app: String, name: String, text: String): Boolean {
        val root = appRoot(app) ?: return false
        try {
            val send = whatsApp.sendButtonFor(root, app, name, text) ?: return false
            return send.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        } finally {
            recycle(root)
        }
    }

    private val instinct = InstinctChatScreen<AccessibilityNodeInfo>(
        byId = { root, id -> root.findAccessibilityNodeInfosByViewId(id).orEmpty() },
        text = { it.text?.toString() }, describe = { it.contentDescription?.toString() },
        kids = { n -> (0 until n.childCount).mapNotNull { n.getChild(it) } }, parent = { it.parent },
        idOf = { it.viewIdResourceName }, hint = { it.isShowingHintText },
        editable = { it.isEditable && !it.isPassword }, clickable = { it.isClickable }, enabled = { it.isEnabled },
        scrollable = { it.isScrollable || it.className?.toString()?.let { c -> c.endsWith("RecyclerView") || c.endsWith("ListView") || c.endsWith("ScrollView") } == true },
        isName = { title, app -> instinctNames(title, app) },
    )

    /** The open chat of messaging app `app` (is it Instinct's, and what its box holds), or null with no box on screen. Off the main thread. */
    fun instinctChat(app: String): InstinctChat? {
        val root = appRoot(app) ?: return null
        try {
            return instinct.chat(root, app)
        } finally {
            recycle(root)
        }
    }

    /**
     * Presses Send in the open chat of `app`, only when the screen it is found on still shows Instinct's chat with
     * exactly `text` in its box (checked at the press, as the chat may have changed since Buddy last looked). False when
     * anything is off, Send is not there, or it did not take the press. Off the main thread.
     */
    fun pressInstinctSend(app: String, text: String): Boolean {
        val root = appRoot(app) ?: return false
        try {
            return instinct.sendButtonFor(root, app, text)?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        } finally {
            recycle(root)
        }
    }

    /** Home, so that Instinct's answer comes as a notification (an app does not notify about the chat on screen). */
    fun leaveApp(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)

    private val whatsAppCalls = WhatsAppCallScreen(
        whatsApp,
        byId = { root, id -> root.findAccessibilityNodeInfosByViewId(id).orEmpty() },
        text = { it.text?.toString() }, describe = { it.contentDescription?.toString() },
        kids = { n -> (0 until n.childCount).mapNotNull { n.getChild(it) } },
        idOf = { it.viewIdResourceName }, kind = { it.className?.toString() },
    )

    /**
     * Presses the voice or video call button in the open WhatsApp chat, only when the screen it is found on still shows
     * `name`'s chat. False when anything is off, it is not there, or it did not take the press. Off the main thread.
     */
    fun pressWhatsAppCall(app: String, name: String, video: Boolean): Boolean {
        val root = appRoot(app) ?: return false
        try {
            val button = whatsAppCalls.callButtonFor(root, app, name, video) ?: return false
            return button.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        } finally {
            recycle(root)
        }
    }

    /**
     * WhatsApp's own "Call …?" question: answered (its Call pressed) only when `press` (the first time Buddy sees it)
     * and it names `name`. The question is a window of its own, so every window of `app` is looked in, not only the
     * first. Off the main thread.
     */
    fun whatsAppCallQuestion(app: String, name: String, press: Boolean): Confirm {
        val roots = appRoots(app)
        try {
            val root = roots.firstOrNull(whatsAppCalls::asks) ?: return Confirm.NONE
            return whatsAppCalls.answer(root, name, press) { it.performAction(AccessibilityNodeInfo.ACTION_CLICK) }
        } finally {
            roots.forEach(::recycle)
        }
    }

    /**
     * The open WhatsApp chat in any of `app`'s windows, so that one behind a question of WhatsApp's still counts: a
     * call has started only when no window shows the chat any more. Null when none does. Off the main thread.
     */
    fun whatsAppChatBehind(app: String): ChatState? {
        val roots = appRoots(app)
        try {
            return roots.firstNotNullOfOrNull { whatsApp.chat(it, app) }
        } finally {
            roots.forEach(::recycle)
        }
    }

    /** The roots of every interactive window of app `app` (else the active one, when it is the app's). The caller recycles them. */
    private fun appRoots(app: String): List<AccessibilityNodeInfo> {
        val roots = mutableListOf<AccessibilityNodeInfo>()
        for (window in windows) {
            val root = window.root ?: continue
            if (root.packageName?.toString() == app) roots += root else recycle(root)
        }
        if (roots.isNotEmpty()) return roots
        val active = rootInActiveWindow ?: return roots
        if (active.packageName?.toString() == app) roots += active else recycle(active)
        return roots
    }

    /** The label of the app the person was last in, or null. */
    fun appName(): String? {
        val pkg = target.app ?: return null
        return try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString().trim().ifEmpty { null }
        } catch (e: PackageManager.NameNotFoundException) {
            null
        }
    }

    /**
     * The kept box as it is now, read because the chat asked: its text (empty when it only shows its hint) and its
     * selection. Null when there is none, it has gone, it cannot be read, or it has become a password box.
     */
    fun read(): BoxText? = target.withBox { node ->
        val box = fresh(node) ?: return@withBox null
        val text = if (box.isShowingHintText) "" else box.text?.toString().orEmpty()
        BoxText(text, box.textSelectionStart, box.textSelectionEnd)
    }

    /**
     * Set the kept box's whole text and put the cursor at `cursor`: false when it could not be set. Some apps ignore a
     * text set from outside, or put their own back at once (a box they keep the text of themselves): then the text is
     * pasted over all of it instead, as the person would, and their clipboard is given back after.
     */
    fun write(text: String, cursor: Int): Boolean = target.withBox { node ->
        val box = fresh(node) ?: return@withBox false
        val words = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        val set = box.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, words)
        if (!set || !holds(box, text)) {
            if (!paste(box, text)) return@withBox false
        }
        val at = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursor)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursor)
        }
        box.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, at) // the cursor after the words: nice, not needed
        true
    } == true

    /** Whether the box has `text` now (after a moment: some apps take one to show it). */
    private fun holds(box: AccessibilityNodeInfo, text: String): Boolean {
        repeat(3) {
            if (box.refresh() && box.text?.toString() == text) return true
            Thread.sleep(WRITE_SETTLE_MS)
        }
        return false
    }

    /** `text` pasted over all of the box, through the clipboard, whose own words are put back after. */
    private fun paste(box: AccessibilityNodeInfo, text: String): Boolean {
        if (!box.actionList.any { it.id == AccessibilityNodeInfo.ACTION_PASTE }) return false
        val clipboard = getSystemService(ClipboardManager::class.java) ?: return false
        val before = try {
            clipboard.primaryClip
        } catch (e: SecurityException) {
            null
        }
        clipboard.setPrimaryClip(ClipData.newPlainText("Buddy", text))
        val all = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, box.text?.length ?: 0)
        }
        box.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, all)
        val pasted = box.performAction(AccessibilityNodeInfo.ACTION_PASTE) && holds(box, text)
        Thread.sleep(WRITE_SETTLE_MS) // the app reads the clipboard as it pastes: give it back after that
        // Their own clipboard back. When Android would not let Buddy read it, there is nothing to give back: the fixed
        // text stays on it (it is never cleared, which could lose theirs).
        if (before != null) clipboard.setPrimaryClip(before)
        return pasted
    }

    /**
     * The chat's copy of the kept box (TypingTarget.withBox), brought up to date; null when it is gone or is not a box
     * Buddy may touch. A node Android has let go of throws IllegalStateException, which withBox takes as gone.
     */
    private fun fresh(box: AccessibilityNodeInfo): AccessibilityNodeInfo? =
        box.takeIf { it.refresh() && it.isEditable && !it.isPassword }

    /** The keyboard's package, from the default input method ("pkg/.Cls"), or null. */
    private fun keyboardPackage(): String? =
        Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.substringBefore('/')

    /** Where to look for this box: its cursor when Android can say where that is, else its middle. */
    private fun where(box: AccessibilityNodeInfo): LookPoint? {
        val r = Rect()
        box.getBoundsInScreen(r)
        if (r.isEmpty) return null
        return Look.point(ScreenRect(r.left.toFloat(), r.top.toFloat(), r.right.toFloat(), r.bottom.toFloat()), cursor(box))
    }

    /**
     * The cursor, as a line on the screen: the right edge of the character before it (the left edge of the first one
     * when it is at the start). Null when the box does not say where its characters are, or the character is not on
     * screen.
     */
    private fun cursor(box: AccessibilityNodeInfo): ScreenRect? {
        if (EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY !in box.availableExtraData) return null
        val end = box.textSelectionEnd
        if (end < 0) return null
        val before = end > 0
        val args = Bundle().apply {
            putInt(EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_START_INDEX, if (before) end - 1 else 0)
            putInt(EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_LENGTH, 1)
        }
        if (!box.refreshWithExtraData(EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY, args)) return null
        val places = BundleCompat.getParcelableArray(box.extras, EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY, RectF::class.java)
        val c = places?.firstOrNull() as? RectF ?: return null
        val x = if (before) c.right else c.left
        return ScreenRect(x, c.top, x, c.bottom)
    }

    /** A node of one's own, for the same box: it reaches the app as the original does (refresh, actions). */
    private fun copy(node: AccessibilityNodeInfo): AccessibilityNodeInfo =
        if (Build.VERSION.SDK_INT >= 33) AccessibilityNodeInfo(node) else @Suppress("DEPRECATION") AccessibilityNodeInfo.obtain(node)

    private fun recycle(node: AccessibilityNodeInfo) {
        // Android asks for it before 13, and does it by itself from 13.
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT < 33) node.recycle()
    }

    companion object {
        private const val CONTENT_LOOK_MS = 300L
        private const val WRITE_SETTLE_MS = 120L
        private val BOX_EVENTS = setOf(
            AccessibilityEvent.TYPE_VIEW_FOCUSED,
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED,
            AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED,
        )

        /** How a chat's title in an app is known as Instinct's: the hub's (ServiceInstinctScreen sets it), else its name and number alone. */
        @Volatile
        var instinctNames: (String, String) -> Boolean = { title, app -> InstinctMatch.isNameIn(title, app, null) }

        /** The service while Android has it running; null when it is off. */
        @Volatile
        var running: LookService? = null
            private set

        /** Whether the person has turned the service on in Android's Accessibility settings. */
        fun isEnabled(context: Context): Boolean = LookSetting.enabled(
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES),
            context.packageName,
            LookService::class.java.name,
        )
    }
}

/** Fix where I type shows itself on the floating buddy. */
private object BusTagShow : TagShow {
    override fun mood(mood: Mood) = BubbleBus.mood(mood)
    override fun say(text: String, onTap: (() -> Unit)?) = BubbleBus.say(text, onTap)
}
