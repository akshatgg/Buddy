package com.akshatgg.buddy.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.Display
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import com.akshatgg.buddy.bubble.BubbleBus
import com.akshatgg.buddy.bubble.LookService
import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.typing.BoxText
import com.akshatgg.buddy.typing.PutMode
import com.akshatgg.buddy.typing.TextEdit
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume

/** The agent's pictures below Android 11, which has no takeScreenshot (see capture/ProjectionShots). */
fun interface LegacyShots {
    suspend fun capture(maxEdge: Int): ShotResult
}

/** What a picture costs the screen's owner: the head and its words are hidden for one frame while it is taken. */
private const val HIDE_FRAME_MS = 80L
private const val SHOT_RETRY_MS = 350L
private const val READ_BACK_MS = 500L
private const val READ_POLL_MS = 50L
private const val POPUP_WAIT_MS = 1000L
private const val TOGGLE_WAIT_MS = 2000L // a switch may take this long to show it changed (a radio, an animation, a slow app)
private const val OPTION_NODES = 400
private const val SHIELD_MS = 80L // the head and its words stop taking touches a frame before a gesture, so that it goes through them

/**
 * The agent's hands on the real phone: LookService's Accessibility, behind ScreenHands (`LookService.hands`). It needs no
 * more than what the service already has (windows, gestures, screenshots; look_service.xml), reads and acts only when
 * the loop calls it, and keeps nothing but node references for the last 8 looks. The only thing it listens to all the
 * time is the type, app and time of events (never their text), to settle after an act and to guess that the person took
 * over.
 *
 * Acts run on the main thread; the walk of a big tree runs on a worker (it waits on Android a lot).
 */
class ServiceHands(
    private val service: AccessibilityService,
    private val buddyPkg: String,
) : ScreenHands {
    private val looks = Looks<AccessibilityNodeInfo>(onDrop = { look -> look.refs.values.forEach(::release) })
    private val log = ChangeLog()
    private val guess = TookOverGuess()
    private val took = MutableSharedFlow<TookOver>(extraBufferCapacity = 4, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    @Volatile
    private var keyboardPkg: String? = null

    /** The packages of the windows of the latest look (the app, its dialogs, the shade): a touch must land on one of them. */
    @Volatile
    private var lastRead: Set<String> = emptySet()

    private class Before(val mark: Long, val state: ScreenState?)

    @Volatile
    private var before: Before? = null

    /** The agent's pictures below Android 11 (null: none, `screenshot` then says it is not there). */
    @Volatile
    var legacyShots: LegacyShots? = null

    override val tookOver: Flow<TookOver> = took.asSharedFlow()

    // ----- events -----

    /**
     * Called by LookService for every event, on its thread. Keeps the event's kind, app and time (never its text), and
     * guesses a take-over while a job runs or someone is listening. For that guess a click's own words (the control's label) are
     * compared with what Buddy itself pressed, at once, and not kept; a typed text is never read, only how many characters changed.
     */
    fun onEvent(event: AccessibilityEvent, keyboard: String?) {
        keyboardPkg = keyboard
        val kind = ScreenEvent.of(event.eventType)
        if (kind == ScreenEvent.OTHER) return
        val from = event.packageName?.toString()
        val now = SystemClock.uptimeMillis()
        log.add(now, kind, from)
        if (!AgentStop.running && took.subscriptionCount.value == 0) return
        if (kind != ScreenEvent.CLICKED && kind != ScreenEvent.LONG_CLICKED && kind != ScreenEvent.TEXT_CHANGED) return
        val typing = kind == ScreenEvent.TEXT_CHANGED
        val facts = EventFacts(
            kind, from, event.windowId, event.className?.toString().orEmpty(),
            text = if (typing) "" else (event.contentDescription?.toString() ?: event.text.joinToString(" ")).take(EVENT_TEXT_MAX),
            added = event.addedCount.coerceAtLeast(0), removed = event.removedCount.coerceAtLeast(0), keyboardUp = typing && keyboardUp(),
        )
        if (guess.check(facts, now, buddyPkg, keyboard)) {
            took.tryEmit(TookOver(from.orEmpty(), kind.name, now))
            AgentStop.request(AgentStop.Reason.TOOK_OVER)
        }
    }

    @Volatile
    private var closed = false

    override val on: Boolean get() = !closed

    private fun off() = BuddyError("no_accessibility", ScreenActResult.NOTES.getValue("no_accessibility"))

    /**
     * A phone job begins (`true`) or ends (`false`). The clicks, scrolls and window changes of every app are listened to only while it
     * runs (JobEvents), and what a job saw (the looks and their nodes) is let go of when it ends.
     */
    fun working(on: Boolean) {
        try {
            val info = service.serviceInfo
            if (info != null) {
                info.eventTypes = if (on) JobEvents.during(info.eventTypes) else JobEvents.after(info.eventTypes)
                service.serviceInfo = info
            }
        } catch (e: RuntimeException) { /* the service is going away */ }
        if (!on) {
            looks.clear()
            lastRead = emptySet()
            before = null
        }
    }

    /** The service is going away: give the nodes back, and refuse everything from now on (a job that still holds these hands is told so). */
    fun close() {
        closed = true
        looks.clear()
    }

    // ----- looking -----

    @Volatile
    private var isPrivate: (String, String) -> Boolean = { _, _ -> false }

    override fun neverRead(isPrivate: (pkg: String, label: String) -> Boolean) {
        this.isPrivate = isPrivate
    }

    override suspend fun tree(maxNodes: Int): AgentTree {
        if (closed) throw off()
        before = null // a mark left from an act that was never settled must not make the next settle end at once
        val prepared = onHands { prepare() }
        // A password manager's windows are not walked at all: the check is before the walk, not after it (what is not read cannot be kept).
        val labels = HashMap<String, String>()
        val (allowed, frontPrivate) = AgentNodes.withoutPrivate(prepared.plan) { pkg -> isPrivate(pkg, labels.getOrPut(pkg) { labelOf(pkg) }) }
        val wanted = allowed.picks.map { it.win.index }.toSet()
        prepared.roots.forEach { if (it.index !in wanted) release(it.node) }
        val plan = Prepared(allowed, prepared.roots.filter { it.index in wanted }, prepared.screen)
        if (frontPrivate) {
            lastRead = emptySet()
            val gen = looks.nextGen()
            val pkg = plan.plan.activePkg.orEmpty()
            looks.add(Look(gen, pkg, emptyMap(), emptyMap()))
            return AgentTree(gen, pkg, labels[pkg] ?: labelOf(pkg), "", emptyList(), null, false, false, plan.plan.keyboardUp, plan.screen.first, plan.screen.second)
        }
        val roots = plan.roots
        val walked = withContext(Dispatchers.Default) { AgentNodes.walk(source, roots.map { WindowRoot(it.node, it.kind, it.title) }, maxNodes) }
        val gen = looks.nextGen()
        lastRead = plan.plan.picks.mapNotNull { it.win.pkg }.toSet()
        val pkg = plan.plan.activePkg.orEmpty()
        looks.add(Look(gen, pkg, walked.refs, walked.snaps))
        // The roots of the main windows were given back by the walk; the others are kept in refs.
        val title = roots.firstOrNull { it.kind == WindowKind.MAIN }?.title ?: roots.firstOrNull()?.title.orEmpty()
        return AgentTree(
            gen = gen, pkg = pkg, label = if (pkg.isEmpty()) "" else labelOf(pkg), title = title,
            nodes = walked.nodes, focused = walked.focused, secureFocused = walked.secureFocused,
            truncated = walked.truncated, keyboardUp = plan.plan.keyboardUp,
            screenW = plan.screen.first, screenH = plan.screen.second,
        )
    }

    private class Root(val node: AccessibilityNodeInfo, val kind: WindowKind, val title: String, val index: Int)

    private class Prepared(val plan: WindowPlan, val roots: List<Root>, val screen: Pair<Int, Int>)

    /**
     * Every window the phone lists (the interactive ones), as the planner and the cover check need them. With `rootOf` the roots of
     * the apps' and the system's windows are kept in it by index (the caller gives them back); without, they are read for the package only.
     */
    private fun listWindows(rootOf: MutableMap<Int, AccessibilityNodeInfo>?): List<WinFacts> {
        val windows = try {
            service.windows.orEmpty()
        } catch (e: RuntimeException) {
            emptyList()
        }
        val facts = ArrayList<WinFacts>()
        for ((i, w) in windows.withIndex()) {
            val type = when (w.type) {
                AccessibilityWindowInfo.TYPE_APPLICATION -> WinType.APP
                AccessibilityWindowInfo.TYPE_SYSTEM -> WinType.SYSTEM
                AccessibilityWindowInfo.TYPE_INPUT_METHOD -> WinType.IME
                else -> WinType.OTHER
            }
            val bounds = Rect().also { w.getBoundsInScreen(it) }
            var pkg: String? = null
            if (type == WinType.APP || type == WinType.SYSTEM) {
                val root = try { w.root } catch (e: RuntimeException) { null }
                if (root != null) {
                    pkg = root.packageName?.toString()
                    if (rootOf != null) rootOf[i] = root else release(root)
                }
            }
            facts += WinFacts(i, type, w.layer, w.isActive, w.isFocused, rectOf(bounds), pkg, w.title?.toString().orEmpty())
        }
        return facts
    }

    private val thread = HandsThread()

    /** Node work, on the hands' own thread: never the main one, which an app that hangs would hang with it (the head, the panel). */
    private suspend fun <T> onHands(body: suspend () -> T): T = thread.run(body)

    /** The windows to walk, with their roots, from what the phone says is on screen now. Main thread. */
    private fun prepare(): Prepared {
        val screen = screenSize()
        val rootOf = HashMap<Int, AccessibilityNodeInfo>()
        val facts = ArrayList(listWindows(rootOf))
        if (facts.none { it.type == WinType.APP }) {
            // A phone that does not list its windows: the active one is the whole picture.
            service.rootInActiveWindow?.let { root ->
                val bounds = Rect().also(root::getBoundsInScreen)
                val i = facts.size
                rootOf[i] = root
                facts += WinFacts(i, WinType.APP, 0, true, true, rectOf(bounds), root.packageName?.toString())
            }
        }
        val plan = AgentNodes.planWindows(facts, buddyPkg, screen.first, screen.second)
        val picked = plan.picks.map { it.win.index }.toSet()
        rootOf.forEach { (i, node) -> if (i !in picked) release(node) }
        val roots = plan.picks.mapNotNull { p -> rootOf[p.win.index]?.let { Root(it, p.kind, p.win.title, p.win.index) } }
        return Prepared(plan, roots, screen)
    }

    private val source = object : NodeSource<AccessibilityNodeInfo> {
        override fun facts(node: AccessibilityNodeInfo) = factsOf(node)

        override fun children(node: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
            val out = ArrayList<AccessibilityNodeInfo>(node.childCount)
            for (i in 0 until node.childCount) node.getChild(i)?.let(out::add)
            return out
        }

        override fun drop(node: AccessibilityNodeInfo) = release(node)
    }

    // ----- acting on an element -----

    override suspend fun act(gen: Int, id: String, op: ElementOp, value: String?): ScreenActResult = onHands {
        if (closed) return@onHands ScreenActResult.failed("no_accessibility")
        val node = when (val r = resolve(gen, id)) {
            is Resolved.Stale -> return@onHands ScreenActResult.stale(r.reason)
            is Resolved.Node -> r.node
        }
        beginAct()
        try {
            when (op) {
                ElementOp.PRESS -> press(node, long = false)
                ElementOp.LONG_PRESS -> press(node, long = true)
                ElementOp.SET_VALUE -> setValue(node, value)
                ElementOp.FOCUS -> focus(node)
                ElementOp.TOGGLE -> toggle(node, value)
                ElementOp.PICK -> pick(node, value)
                ElementOp.SCROLL -> scrollOn(node, value ?: "down")
            }
        } finally {
            endAct()
        }
    }

    private sealed interface Resolved {
        class Node(val node: AccessibilityNodeInfo) : Resolved
        class Stale(val reason: String) : Resolved
    }

    /** The node of look `gen` named `id`, refreshed and checked against what it was (the last 8 looks). */
    private fun resolve(gen: Int, id: String): Resolved {
        val look = looks.find(gen) ?: return Resolved.Stale("an old look")
        val node = look.refs[id] ?: return Resolved.Stale("an old look")
        val was = look.snaps[id] ?: return Resolved.Stale("an old look")
        val alive = try { node.refresh() } catch (e: RuntimeException) { false }
        if (!alive) return Resolved.Stale("gone")
        val reason = AgentNodes.staleReason(was, AgentNodes.snapOf(factsOf(node)))
        return if (reason == null) Resolved.Node(node) else Resolved.Stale(reason)
    }

    private suspend fun press(node: AccessibilityNodeInfo, long: Boolean): ScreenActResult {
        val chain = ArrayList<AccessibilityNodeInfo>()
        chain += node
        var up: AccessibilityNodeInfo? = node
        repeat(AgentNodes.CLICKABLE_PARENTS) {
            up = up?.parent
            up?.let(chain::add)
        }
        val flags = chain.map { if (long) it.isLongClickable else it.isClickable }
        val at = AgentNodes.pressTarget(flags)
        var done = false
        if (at != null) {
            own(chain[at])
            done = chain[at].performAction(if (long) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK)
        }
        chain.drop(1).forEach(::release)
        if (done) return ScreenActResult.done("click")
        val bounds = Rect().also(node::getBoundsInScreen)
        if (bounds.isEmpty) return ScreenActResult.failed("press_failed")
        val kind = if (long) GestureKind.LONG_PRESS else GestureKind.TAP
        val ok = tap(kind, ScreenPoint(bounds.exactCenterX(), bounds.exactCenterY()))
        return if (ok) ScreenActResult.done("tap") else ScreenActResult.failed("press_failed")
    }

    private suspend fun setValue(node: AccessibilityNodeInfo, text: String?): ScreenActResult {
        if (text == null) return ScreenActResult.failed("bad_request")
        if (node.isPassword) return ScreenActResult.failed("secure_field")
        if (!isBox(node)) return ScreenActResult.failed("not_set")
        val was = textOf(node)
        own(node)
        val words = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, words)) return ScreenActResult.failed("not_set")
        return when (readBackFor(node, was, text)) {
            ReadBack.VERIFIED -> ScreenActResult.done("set_text", true)
            ReadBack.CHANGED -> ScreenActResult.done("set_text", false)
            ReadBack.UNCHANGED -> ScreenActResult.failed("not_set")
            ReadBack.UNREADABLE -> ScreenActResult.done("set_text", null)
        }
    }

    private suspend fun focus(node: AccessibilityNodeInfo): ScreenActResult {
        own(node)
        val focused = node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        var clicked = false
        if (isBox(node)) {
            clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            if (!clicked) {
                val b = Rect().also(node::getBoundsInScreen)
                if (!b.isEmpty) clicked = tap(GestureKind.TAP, ScreenPoint(b.exactCenterX(), b.exactCenterY()))
            }
        }
        return if (focused || clicked) ScreenActResult.done("focus") else ScreenActResult.failed("focus_failed")
    }

    @Suppress("DEPRECATION") // isChecked: the newer checkedState is API 36 only
    private suspend fun toggle(node: AccessibilityNodeInfo, value: String?): ScreenActResult {
        val want = AgentNodes.wantedState(value)
        // Not a switch, or no state asked: one click, which cannot be checked.
        if (want == null || !node.isCheckable) return press(node, long = false)
        if (node.isChecked == want) return ScreenActResult.done("already")
        // Pressed once. A second press when the state is not seen to change in time could turn it back (the press worked, the app was slow),
        // so it is never pressed twice: not seen is said as "not confirmed" and the loop looks again.
        val r = press(node, long = false)
        if (!r.ok) return r
        return if (waitFor(TOGGLE_WAIT_MS) { node.refresh() && node.isChecked == want }) r else ScreenActResult.done("toggle", verified = false)
    }

    private suspend fun pick(node: AccessibilityNodeInfo, value: String?): ScreenActResult {
        if (value.isNullOrBlank()) return ScreenActResult.failed("bad_request")
        return when (AgentNodes.roleOf(factsOf(node))) {
            "popup" -> pickFromPopup(node, value)
            "tabs", "list", "tab", "row", "group" -> pressOption(listOf(node), value, ownsRoots = false)
            else -> ScreenActResult.failed("no_option")
        }
    }

    /** A Spinner: clicked, then the window that opens is waited for (1 s), then the choice named is clicked in it. */
    private suspend fun pickFromPopup(node: AccessibilityNodeInfo, value: String): ScreenActResult {
        val known = windowIds()
        val opened = press(node, long = false)
        if (!opened.ok) return opened
        var fresh: List<AccessibilityNodeInfo> = emptyList()
        waitFor(POPUP_WAIT_MS) {
            fresh = rootsExcept(known)
            fresh.isNotEmpty()
        }
        val roots = fresh.ifEmpty { prepare().roots.map { it.node } }
        return pressOption(roots, value, ownsRoots = true)
    }

    /**
     * Looks through the nodes under `roots` (not the roots themselves) for the one named `value`, and presses it. With
     * `ownsRoots` the roots are given back after (they came from the windows, not from a look).
     */
    private suspend fun pressOption(roots: List<AccessibilityNodeInfo>, value: String, ownsRoots: Boolean): ScreenActResult {
        val found = ArrayList<AccessibilityNodeInfo>()
        val names = ArrayList<String>()
        var budget = OPTION_NODES
        fun collect(n: AccessibilityNodeInfo) {
            for (i in 0 until n.childCount) {
                if (budget-- <= 0) return
                val c = n.getChild(i) ?: continue
                val f = factsOf(c)
                val name = AgentNodes.nameOf(f)
                if (f.visible && !f.password) {
                    if (name.isNotEmpty()) {
                        found += c
                        names += name
                    }
                    collect(c)
                    if (name.isNotEmpty()) continue
                }
                release(c)
            }
        }
        roots.forEach(::collect)
        val at = AgentNodes.matchOption(names, value)
        val result = if (at == null) ScreenActResult.failed("no_option") else press(found[at], long = false)
        found.forEach(::release)
        if (ownsRoots) roots.forEach(::release)
        return result
    }

    // ----- text -----

    override suspend fun insertText(gen: Int?, id: String?, text: String): ScreenInserted = onHands {
        if (closed) return@onHands ScreenActResult.failed("no_accessibility")
        var temp: AccessibilityNodeInfo? = null
        val box: AccessibilityNodeInfo = if (gen != null && id != null) {
            when (val r = resolve(gen, id)) {
                is Resolved.Stale -> return@onHands ScreenActResult.stale(r.reason)
                is Resolved.Node -> r.node
            }
        } else {
            val focused = try { service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) } catch (e: RuntimeException) { null }
            if (focused == null || focused.packageName?.toString() == buddyPkg) {
                focused?.let(::release)
                return@onHands ScreenActResult.failed("no_focus")
            }
            temp = focused
            focused
        }
        beginAct()
        try {
            if (box.isPassword) return@onHands ScreenActResult.failed("secure_field")
            if (!isBox(box)) return@onHands ScreenActResult.failed("not_inserted")
            val old = textOf(box)
            own(box)
            val edit = TextEdit.put(BoxText(old, box.textSelectionStart, box.textSelectionEnd), PutMode.INSERT, text)
            val words = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, edit.text) }
            // Never retried: a second try could type the words twice.
            if (!box.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, words)) return@onHands ScreenActResult.failed("not_inserted")
            val at = Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, edit.cursor)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, edit.cursor)
            }
            box.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, at) // nice, not needed
            when (readBackFor(box, old, edit.text)) {
                ReadBack.VERIFIED -> ScreenActResult.done("set_text", true)
                ReadBack.CHANGED -> ScreenActResult.done("set_text", false)
                ReadBack.UNCHANGED -> ScreenActResult.failed("not_inserted")
                ReadBack.UNREADABLE -> ScreenActResult.done("set_text", null)
            }
        } finally {
            temp?.let(::release)
            endAct()
        }
    }

    /** What a box holds, without the hint it shows while empty. */
    private fun textOf(box: AccessibilityNodeInfo): String = if (box.isShowingHintText) "" else box.text?.toString().orEmpty()

    /** The box read again for up to 500 ms, until it holds `wanted`. */
    private suspend fun readBackFor(box: AccessibilityNodeInfo, was: String, wanted: String): ReadBack {
        val until = SystemClock.uptimeMillis() + READ_BACK_MS
        var verdict = ReadBack.UNREADABLE
        while (true) {
            val after = try { if (box.refresh()) textOf(box) else null } catch (e: RuntimeException) { null }
            verdict = AgentNodes.readBack(was, wanted, after)
            if (verdict == ReadBack.VERIFIED || SystemClock.uptimeMillis() >= until) return verdict
            delay(READ_POLL_MS)
        }
    }

    // ----- scrolling -----

    override suspend fun scroll(dir: String, gen: Int?, id: String?): ScreenActResult = onHands {
        if (closed) return@onHands ScreenActResult.failed("no_accessibility")
        var node: AccessibilityNodeInfo? = null
        if (gen != null && id != null) {
            node = when (val r = resolve(gen, id)) {
                is Resolved.Stale -> return@onHands ScreenActResult.stale(r.reason)
                is Resolved.Node -> r.node
            }
        }
        beginAct()
        try {
            scrollOn(node, dir)
        } finally {
            endAct()
        }
    }

    private suspend fun scrollOn(node: AccessibilityNodeInfo?, dir: String): ScreenActResult {
        var own: AccessibilityNodeInfo? = null
        var target = node?.takeIf { scrolls(it) }
        if (target == null) {
            own = biggestScrollable(node)
            target = own
        }
        try {
            if (target != null) {
                val kind = AgentNodes.scrollPlan(dir) { k -> target.actionList.any { it.id == actionId(k) } }
                if (kind != null) {
                    // The list takes the action; at its end it says no, which is not a failure.
                    return if (target.performAction(actionId(kind))) ScreenActResult.done("scroll") else ScreenActResult.done("end")
                }
            }
            val frame = (target ?: node)?.let { n -> Rect().also(n::getBoundsInScreen) }?.let(::rectOf) ?: frontFrame()
            val (from, to) = GesturePaths.scrollSwipe(dir, frame) ?: return ScreenActResult.failed("bad_request")
            return if (swipe(from, to)) ScreenActResult.done("swipe") else ScreenActResult.failed("gesture_failed")
        } finally {
            own?.let(::release)
        }
    }

    private fun scrolls(n: AccessibilityNodeInfo) = n.isScrollable || n.actionList.any { it.id in SCROLL_IDS }

    /** The scrollable node with the most area in the window of `from` (else of the app in front), or null. */
    private fun biggestScrollable(from: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        val mine = ArrayList<AccessibilityNodeInfo>() // nodes this call got and gives back
        val start: AccessibilityNodeInfo?
        if (from != null) {
            var top: AccessibilityNodeInfo = from
            var climbed = 0
            while (climbed++ < MAX_CLIMB) {
                val parent = top.parent ?: break
                if (top !== from) release(top)
                top = parent
            }
            start = top
            if (top !== from) mine += top
        } else {
            val p = prepare()
            start = (p.roots.firstOrNull { it.kind == WindowKind.MAIN } ?: p.roots.firstOrNull())?.node
            p.roots.forEach { mine += it.node }
        }
        var best: AccessibilityNodeInfo? = null
        var bestArea = 0L
        var budget = OPTION_NODES
        fun search(n: AccessibilityNodeInfo) {
            if (budget-- <= 0 || !n.isVisibleToUser) return
            if (scrolls(n)) {
                val area = rectOf(Rect().also(n::getBoundsInScreen)).area
                if (area > bestArea) {
                    best?.let(::release)
                    best = copyOf(n)
                    bestArea = area
                }
            }
            for (i in 0 until n.childCount) n.getChild(i)?.let { c -> search(c); release(c) }
        }
        start?.let(::search)
        mine.forEach(::release)
        return best
    }

    private fun frontFrame(): PxRect {
        val p = prepare()
        val main = p.roots.firstOrNull { it.kind == WindowKind.MAIN } ?: p.roots.firstOrNull()
        val frame = main?.let { rectOf(Rect().also(it.node::getBoundsInScreen)) }
        p.roots.forEach { release(it.node) }
        if (frame != null && !frame.isEmpty) return frame
        val (w, h) = screenSize()
        return PxRect(0, 0, w, h)
    }

    // ----- gestures and global actions -----

    override suspend fun gesture(kind: GestureKind, from: ScreenPoint, to: ScreenPoint?): ScreenActResult = onHands {
        if (closed) return@onHands ScreenActResult.failed("no_accessibility")
        val (w, h) = screenSize()
        val plan = GesturePaths.plan(kind, from, to, w, h) ?: return@onHands ScreenActResult.failed("bad_request")
        beginAct()
        try {
            when (val t = touch(plan)) {
                Touch.Done -> ScreenActResult.done("gesture")
                Touch.Failed -> ScreenActResult.failed("gesture_failed")
                is Touch.Covered -> ScreenActResult.failed("covered", "I didn't touch the screen: ${t.by.words} is on top there.")
            }
        } finally {
            endAct()
        }
    }

    private suspend fun tap(kind: GestureKind, at: ScreenPoint): Boolean {
        val (w, h) = screenSize()
        return GesturePaths.plan(kind, at, null, w, h)?.let { touch(it) is Touch.Done } ?: false
    }

    private suspend fun swipe(from: ScreenPoint, to: ScreenPoint): Boolean {
        val (w, h) = screenSize()
        return GesturePaths.plan(GestureKind.SWIPE, from, to, w, h)?.let { touch(it) is Touch.Done } ?: false
    }

    private sealed interface Touch {
        data object Done : Touch
        data object Failed : Touch
        class Covered(val by: Cover) : Touch
    }

    /**
     * A touch, only when what is on top at every point of it is the app that was read (the last look). Buddy's head and its words
     * stop taking touches for it (a tap would be theirs), the phone is asked which window is on top where the finger goes, and the
     * keyboard, Buddy's panel or another app there makes it `Covered`: nothing is touched.
     */
    private suspend fun touch(plan: GesturePlan): Touch = untouchable {
        val cover = coverOf(plan.strokes.flatMap { listOf(it.from, it.to) })
        if (cover != null) Touch.Covered(cover) else { ownPoint(); if (dispatch(plan)) Touch.Done else Touch.Failed }
    }

    override suspend fun coverAt(point: ScreenPoint): Cover? = onHands { untouchable { coverOf(listOf(point)) } }

    private fun coverOf(points: List<ScreenPoint>): Cover? {
        val wins = listWindows(null)
        if (wins.isEmpty()) return null // the phone lists no windows: it cannot be checked
        for (p in points) AgentNodes.coverAt(wins, p.x.toInt(), p.y.toInt(), lastRead, buddyPkg)?.let { return it }
        return null
    }

    /** Buddy's head and words take no touches while `body` runs (a frame before it, for the window to be let go of), and again after. */
    private suspend fun <T> untouchable(body: suspend () -> T): T {
        BubbleBus.untouchable(true)
        try {
            if (BubbleBus.listening) delay(SHIELD_MS)
            return body()
        } finally {
            BubbleBus.untouchable(false)
        }
    }

    /** Draws the plan on the phone and waits until it is done (true) or cancelled (false). */
    private suspend fun dispatch(plan: GesturePlan): Boolean = suspendCancellableCoroutine { cont ->
        val builder = GestureDescription.Builder()
        for (s in plan.strokes) {
            val path = Path().apply {
                moveTo(s.from.x, s.from.y)
                if (s.to != s.from) lineTo(s.to.x, s.to.y)
            }
            builder.addStroke(GestureDescription.StrokeDescription(path, s.startMs, s.durationMs))
        }
        val taken = try {
            service.dispatchGesture(
                builder.build(),
                object : AccessibilityService.GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) = answer(cont, true)
                    override fun onCancelled(gestureDescription: GestureDescription?) = answer(cont, false)
                },
                null,
            )
        } catch (e: RuntimeException) {
            false
        }
        if (!taken) answer(cont, false)
    }

    private fun answer(cont: CancellableContinuation<Boolean>, ok: Boolean) {
        if (cont.isActive) cont.resume(ok)
    }

    override suspend fun global(action: GlobalAction): Boolean = onHands {
        if (closed) return@onHands false
        beginAct()
        try {
            service.performGlobalAction(
                when (action) {
                    GlobalAction.BACK -> AccessibilityService.GLOBAL_ACTION_BACK
                    GlobalAction.HOME -> AccessibilityService.GLOBAL_ACTION_HOME
                    GlobalAction.RECENTS -> AccessibilityService.GLOBAL_ACTION_RECENTS
                    GlobalAction.NOTIFICATIONS -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
                    GlobalAction.QUICK_SETTINGS -> AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS
                },
            )
        } finally {
            endAct()
        }
    }

    // ----- screenshots -----

    override suspend fun screenshot(maxEdge: Int): ShotResult {
        if (closed) return ShotResult.None(NoShot.UNAVAILABLE, ScreenActResult.NOTES.getValue("no_accessibility"))
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            val legacy = legacyShots
                ?: return ShotResult.None(NoShot.UNAVAILABLE, "Pictures of the screen need Android 11 or newer. I can still read the screen without.")
            return onHands { shielded { legacy.capture(maxEdge) } }
        }
        return onHands { shielded { takeR(maxEdge) } }
    }

    /** The head and its words hidden while `body` runs, for one frame before it. */
    private suspend fun <T> shielded(body: suspend () -> T): T {
        BubbleBus.hideForShot(true)
        try {
            if (BubbleBus.listening) delay(HIDE_FRAME_MS)
            return body()
        } finally {
            BubbleBus.hideForShot(false)
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun takeR(maxEdge: Int): ShotResult {
        var got = grab()
        if (got is Grab.Failed && got.code == AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
            delay(SHOT_RETRY_MS) // Android allows one picture every ~333 ms
            got = grab()
        }
        return when (got) {
            is Grab.Ok -> withContext(Dispatchers.Default) {
                val bitmap = got.bitmap
                try {
                    if (ShotEncode.blank(bitmap)) ShotResult.None(NoShot.SECURE, SECURE_SCREEN)
                    else ShotResult.Picture(ShotEncode.encode(bitmap, maxEdge))
                } finally {
                    bitmap.recycle()
                }
            }
            is Grab.Failed -> when (got.code) {
                AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW -> ShotResult.None(NoShot.SECURE, SECURE_SCREEN)
                AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT ->
                    ShotResult.None(NoShot.TOO_SOON, "The phone would not take another picture so soon. Try again in a moment.")
                else -> ShotResult.None(NoShot.FAILED, "The phone could not take a picture of the screen.")
            }
        }
    }

    private sealed interface Grab {
        class Ok(val bitmap: Bitmap) : Grab
        class Failed(val code: Int) : Grab
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun grab(): Grab = suspendCancellableCoroutine { cont ->
        try {
            service.takeScreenshot(
                Display.DEFAULT_DISPLAY,
                service.mainExecutor,
                object : AccessibilityService.TakeScreenshotCallback {
                    override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                        val buffer = screenshot.hardwareBuffer
                        val hardware = try { Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace) } catch (e: RuntimeException) { null }
                        val soft = hardware?.copy(Bitmap.Config.ARGB_8888, false)
                        hardware?.recycle()
                        buffer.close()
                        if (!cont.isActive) { soft?.recycle(); return }
                        cont.resume(if (soft != null) Grab.Ok(soft) else Grab.Failed(AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERNAL_ERROR))
                    }

                    override fun onFailure(errorCode: Int) {
                        if (cont.isActive) cont.resume(Grab.Failed(errorCode))
                    }
                },
            )
        } catch (e: RuntimeException) {
            if (cont.isActive) cont.resume(Grab.Failed(AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERNAL_ERROR))
        }
    }

    // ----- settling -----

    override suspend fun watch() {
        onHands { before = Before(log.mark(), readState()) }
    }

    /** Buddy touches this node itself: the click or text change it causes is Buddy's, not the person's (until the act ends and a moment more). */
    private fun own(node: AccessibilityNodeInfo) {
        val f = factsOf(node)
        guess.touch(OwnTouch(windowId = f.windowId, className = f.className.orEmpty(), text = AgentNodes.nameOf(f)), SystemClock.uptimeMillis())
    }

    /** Buddy touches the screen at a point: a click of the windows it may land on is Buddy's. */
    private fun ownPoint() = guess.touch(OwnTouch(pkgs = lastRead), SystemClock.uptimeMillis())

    private fun keyboardUp(): Boolean = try {
        service.windows.orEmpty().any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
    } catch (e: RuntimeException) {
        false
    }

    private fun beginAct() {
        before = Before(log.mark(), readState())
    }

    private fun endAct() = guess.actEnded(SystemClock.uptimeMillis())

    override suspend fun settle(pkg: String?, timeoutMs: Long, quietMs: Long): Settled = onHands {
        run {
            val start = SystemClock.uptimeMillis()
            val was = before
            before = null // one settle per act, like the Mac's before-state
            val mark = was?.mark ?: log.mark()
            val counts = { e: ScreenEvent, from: String? -> Settle.counts(e, from, pkg, buddyPkg, keyboardPkg) }
            val signals = arrayListOf("events")
            var stateChange: Long? = null
            if (was?.state != null && readState() != was.state) {
                stateChange = start
                signals += "state"
            }
            var settled: Settled? = null
            while (settled == null) {
                val last = listOfNotNull(log.lastSince(mark, counts), stateChange).maxOrNull()
                when (val step = Settle.step(SystemClock.uptimeMillis(), start, timeoutMs, quietMs, last)) {
                    is SettleStep.Done -> settled = Settled(step.changed, step.ms, signals)
                    SettleStep.Wait -> delay(Settle.POLL_MS)
                }
            }
            settled
        }
    }

    /** The screen at a glance, for telling later whether an act changed it. */
    private fun readState(): ScreenState? = try {
        val wins = service.windows.orEmpty().filter {
            it.type == AccessibilityWindowInfo.TYPE_APPLICATION || it.type == AccessibilityWindowInfo.TYPE_SYSTEM
        }
        val active = wins.firstOrNull { it.isActive }
        val focus = service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        val focusKey = focus?.let { "${it.viewIdResourceName}|${it.className}|${Rect().also(it::getBoundsInScreen)}" }
        focus?.let(::release)
        ScreenState(active?.root?.packageName?.toString(), wins.size, active?.title?.toString().orEmpty(), focusKey)
    } catch (e: RuntimeException) {
        null
    }

    // ----- helpers -----

    private fun windowIds(): Set<Int> = try {
        service.windows.orEmpty().map { it.id }.toSet()
    } catch (e: RuntimeException) {
        emptySet()
    }

    /** Roots of windows that were not there before (a popup that opened). The caller gives them back. */
    private fun rootsExcept(known: Set<Int>): List<AccessibilityNodeInfo> = try {
        service.windows.orEmpty().filter { it.id !in known && it.type != AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            .mapNotNull { it.root }.filter { it.packageName?.toString() != buddyPkg }
    } catch (e: RuntimeException) {
        emptyList()
    }

    private suspend fun waitFor(ms: Long, ready: () -> Boolean): Boolean {
        val until = SystemClock.uptimeMillis() + ms
        while (true) {
            if (try { ready() } catch (e: RuntimeException) { false }) return true
            if (SystemClock.uptimeMillis() >= until) return false
            delay(READ_POLL_MS)
        }
    }

    /** A node Buddy can type in: one that says it is editable, or that takes its text set (some apps' own boxes). */
    private fun isBox(node: AccessibilityNodeInfo): Boolean =
        node.isEditable || node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SET_TEXT }

    /** What a node says of itself, as plain values. A password's text is never read. */
    @Suppress("DEPRECATION") // isChecked: the newer checkedState is API 36 only
    private fun factsOf(n: AccessibilityNodeInfo): NodeFacts {
        val password = n.isPassword
        val bounds = Rect().also(n::getBoundsInScreen)
        return NodeFacts(
            className = n.className?.toString(),
            text = if (password) null else n.text?.let { if (it.length > TEXT_MAX) it.subSequence(0, TEXT_MAX) else it }?.toString(),
            description = n.contentDescription?.toString(),
            hint = n.hintText?.toString(),
            viewId = n.viewIdResourceName,
            pkg = n.packageName?.toString(),
            windowId = n.windowId,
            bounds = rectOf(bounds),
            visible = n.isVisibleToUser,
            enabled = n.isEnabled,
            selected = n.isSelected,
            checkable = n.isCheckable,
            checked = n.isChecked,
            clickable = n.isClickable,
            longClickable = n.isLongClickable,
            focused = n.isFocused,
            editable = n.isEditable || n.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SET_TEXT },
            multiLine = n.isMultiLine,
            password = password,
            scrollable = n.isScrollable,
            showingHint = n.isShowingHintText,
            collectionItem = n.collectionItemInfo != null,
            collection = n.collectionInfo != null,
            childCount = n.childCount,
        )
    }

    private fun rectOf(r: Rect) = PxRect(r.left, r.top, r.right, r.bottom)

    private fun actionId(k: ScrollKind): Int = when (k) {
        ScrollKind.DOWN -> AccessibilityAction.ACTION_SCROLL_DOWN.id
        ScrollKind.UP -> AccessibilityAction.ACTION_SCROLL_UP.id
        ScrollKind.LEFT -> AccessibilityAction.ACTION_SCROLL_LEFT.id
        ScrollKind.RIGHT -> AccessibilityAction.ACTION_SCROLL_RIGHT.id
        ScrollKind.FORWARD -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
        ScrollKind.BACKWARD -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
    }

    private fun labelOf(pkg: String): String = try {
        service.packageManager.getApplicationLabel(service.packageManager.getApplicationInfo(pkg, 0)).toString().trim().ifEmpty { pkg }
    } catch (e: PackageManager.NameNotFoundException) {
        pkg
    }

    /** The screen's size in pixels, as the gestures and the pictures count them. */
    private fun screenSize(): Pair<Int, Int> {
        val windows = service.getSystemService(WindowManager::class.java)
        if (Build.VERSION.SDK_INT >= 30) {
            val b = windows.maximumWindowMetrics.bounds
            return b.width() to b.height()
        }
        val m = DisplayMetrics()
        @Suppress("DEPRECATION")
        windows.defaultDisplay.getRealMetrics(m)
        return m.widthPixels to m.heightPixels
    }

    private fun copyOf(node: AccessibilityNodeInfo): AccessibilityNodeInfo =
        if (Build.VERSION.SDK_INT >= 33) AccessibilityNodeInfo(node) else @Suppress("DEPRECATION") AccessibilityNodeInfo.obtain(node)

    /** Gives a node back to Android (needed before 13; from 13 it is done by itself). */
    private fun release(node: AccessibilityNodeInfo) {
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT < 33) {
            try { node.recycle() } catch (e: IllegalStateException) { /* already given back */ }
        }
    }

    private companion object {
        const val TEXT_MAX = 2000
        const val EVENT_TEXT_MAX = 80
        const val MAX_CLIMB = 60
        const val SECURE_SCREEN = "That screen does not allow screenshots (a password, bank or private app). I can still read what the app shows."

        val SCROLL_IDS: Set<Int> = setOf(
            AccessibilityNodeInfo.ACTION_SCROLL_FORWARD, AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD,
        )
    }
}

/** The hands when Buddy is not on in Accessibility: nothing works, and the reason is the one the panel already shows. */
internal object OffHands : ScreenHands {
    override val on: Boolean get() = false

    private fun off() = BuddyError("no_accessibility", ScreenActResult.NOTES.getValue("no_accessibility"))

    override suspend fun tree(maxNodes: Int): AgentTree = throw off()
    override suspend fun act(gen: Int, id: String, op: ElementOp, value: String?) = ScreenActResult.failed("no_accessibility")
    override suspend fun insertText(gen: Int?, id: String?, text: String): ScreenInserted = ScreenActResult.failed("no_accessibility")
    override suspend fun scroll(dir: String, gen: Int?, id: String?) = ScreenActResult.failed("no_accessibility")
    override suspend fun gesture(kind: GestureKind, from: ScreenPoint, to: ScreenPoint?) = ScreenActResult.failed("no_accessibility")
    override suspend fun global(action: GlobalAction) = false
    override suspend fun screenshot(maxEdge: Int): ShotResult = ShotResult.None(NoShot.UNAVAILABLE, ScreenActResult.NOTES.getValue("no_accessibility"))
    override suspend fun settle(pkg: String?, timeoutMs: Long, quietMs: Long) = Settled(false, 0)
    override val tookOver: Flow<TookOver> = emptyFlow()
}

internal object ScreenHandsHolder {
    fun current(): ScreenHands = LookService.running?.hands ?: OffHands
}
