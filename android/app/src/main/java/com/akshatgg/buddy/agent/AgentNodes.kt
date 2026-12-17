package com.akshatgg.buddy.agent

import kotlin.math.abs

/** A rectangle in screen pixels. Pure, so that the JVM tests can build one (android.graphics.Rect is empty there). */
data class PxRect(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width: Int get() = right - left
    val height: Int get() = bottom - top
    val isEmpty: Boolean get() = width <= 0 || height <= 0
    val area: Long get() = if (isEmpty) 0L else width.toLong() * height
    val centerX: Int get() = (left + right) / 2
    val centerY: Int get() = (top + bottom) / 2

    /** Whether the pixel (x, y) is inside (the right and bottom edges are outside). */
    fun contains(x: Int, y: Int): Boolean = x >= left && x < right && y >= top && y < bottom

    companion object {
        val NONE = PxRect(0, 0, 0, 0)
    }
}

/**
 * One thing on the screen, as the AI is shown it (the Mac's element: id, role, name, value, frame, focused, secure).
 * `id` is "e<n>", valid with the `gen` of the AgentTree it came in. `value` is the text of an editable field, never
 * of a password field (`secure`). `checked` is null for what is not a switch or a box.
 */
data class AgentNode(
    val id: String,
    val role: String,
    val name: String,
    val value: String? = null,
    val secure: Boolean = false,
    val disabled: Boolean = false,
    val selected: Boolean = false,
    val checked: Boolean? = null,
    val frame: PxRect = PxRect.NONE,
    val depth: Int = 0,
    val scrollable: Boolean = false,
    val editable: Boolean = false,
    /** The node can be pressed itself (the app says so). */
    val clickable: Boolean = false,
    /**
     * The id of the element a press on this one reaches: itself when it is clickable, else the nearest clickable parent within
     * the hands' reach (CLICKABLE_PARENTS up), else null (the hands then tap its middle, and whatever is there gets the tap).
     */
    val via: String? = null,
    /** The app this node belongs to: its own package, or System UI for anything under the notification shade. */
    val pkg: String = "",
)

/**
 * What the screen shows now. `gen` names this look: the ids in it are good for the next 8 looks (see Looks). `pkg` is
 * the app Buddy is looking at ("" when nothing is), `label` its name, `title` its window's title. `focused` is the id
 * of the box with the keyboard; `secureFocused` is true when that is a password box (it is then not in `focused`'s
 * value, which is never read). `truncated`: the node or time budget ran out.
 */
data class AgentTree(
    val gen: Int,
    val pkg: String,
    val label: String,
    val title: String,
    val nodes: List<AgentNode>,
    val focused: String?,
    val secureFocused: Boolean,
    val truncated: Boolean,
    val keyboardUp: Boolean,
    /** The display's size in pixels (0: not said). */
    val screenW: Int = 0,
    val screenH: Int = 0,
)

/**
 * What one node says about itself: the fields Buddy reads from an AccessibilityNodeInfo, as plain values. The service
 * fills it from the real node; the tests fill it by hand.
 */
data class NodeFacts(
    val className: String? = null,
    val text: String? = null,
    val description: String? = null,
    val hint: String? = null,
    val viewId: String? = null,
    val pkg: String? = null,
    val windowId: Int = 0,
    val bounds: PxRect = PxRect.NONE,
    val visible: Boolean = true,
    val enabled: Boolean = true,
    val selected: Boolean = false,
    val checkable: Boolean = false,
    val checked: Boolean = false,
    val clickable: Boolean = false,
    val longClickable: Boolean = false,
    val focused: Boolean = false,
    val editable: Boolean = false,
    val multiLine: Boolean = false,
    val password: Boolean = false,
    val scrollable: Boolean = false,
    val showingHint: Boolean = false,
    val collectionItem: Boolean = false,
    val collection: Boolean = false,
    val childCount: Int = 0,
)

/** Where nodes come from: the real thing in the service, a fake in a test. `N` is the node type. */
interface NodeSource<N> {
    fun facts(node: N): NodeFacts
    fun children(node: N): List<N>

    /** Called for a node the walk looked at and does not keep (an invisible one, a flattened layout), to give it back. */
    fun drop(node: N) = Unit
}

/** What makes a node the same node later: its kind, its name, its place, its app and its window. */
data class NodeSnap(val className: String, val name: String, val pkg: String, val windowId: Int, val bounds: PxRect)

/** What kind of window a part of the tree is from. */
enum class WindowKind { MAIN, DIALOG, SHADE }

/** A window's root, ready to walk, and what kind it is. `title` names the root node of a dialog or the shade. */
data class WindowRoot<N>(val root: N, val kind: WindowKind, val title: String = "")

/** The result of a walk: the nodes the AI sees, and what is needed to act on them later. */
class Walked<N>(
    val nodes: List<AgentNode>,
    val refs: Map<String, N>,
    val snaps: Map<String, NodeSnap>,
    val focused: String?,
    val secureFocused: Boolean,
    val truncated: Boolean,
)

/** One look at the screen, kept for the last 8: the live nodes by id, and what each one was. */
class Look<N>(val gen: Int, val pkg: String, val refs: Map<String, N>, val snaps: Map<String, NodeSnap>)

/**
 * The last `keep` (8) looks, newest last: an id is good only with the gen it came with, and only while that look is
 * still kept (the Mac's `axLooks`). `onDrop` is told of each look that goes, so that its nodes can be given back.
 */
class Looks<N>(private val keep: Int = KEPT_LOOKS, private val onDrop: (Look<N>) -> Unit = {}) {
    private val list = ArrayList<Look<N>>()
    private var last = 0

    @Synchronized
    fun nextGen(): Int = ++last

    @Synchronized
    fun add(look: Look<N>) {
        list += look
        while (list.size > keep) onDrop(list.removeAt(0))
    }

    @Synchronized
    fun find(gen: Int): Look<N>? = list.firstOrNull { it.gen == gen }

    @Synchronized
    fun clear() {
        list.forEach(onDrop)
        list.clear()
    }

    val size: Int @Synchronized get() = list.size

    companion object {
        const val KEPT_LOOKS = 8
    }
}

/** Why a window is in a look, and which window it is: the pure part of choosing windows (AgentNodes.planWindows). */
enum class WinType { APP, SYSTEM, IME, OTHER }

/** A window of the phone, as the window planner needs it. `pkg` is its root's package (null: no root to read). */
data class WinFacts(
    val index: Int,
    val type: WinType,
    val layer: Int,
    val active: Boolean,
    val focused: Boolean,
    val bounds: PxRect,
    val pkg: String?,
    val title: String = "",
)

data class Picked(val win: WinFacts, val kind: WindowKind)

/** The windows to walk, in the order to walk them, and what else the windows say. */
data class WindowPlan(val picks: List<Picked>, val keyboardUp: Boolean, val activePkg: String?)

/** What is on top at a point where Buddy is about to touch, when it is not the app that was read. */
enum class Cover(val words: String) {
    KEYBOARD("the keyboard"),
    BUDDY("Buddy's own window"),
    OTHER("another window"),
}

/** What a text box held before and after Buddy put words in it (AgentNodes.readBack). */
enum class ReadBack { VERIFIED, CHANGED, UNCHANGED, UNREADABLE }

/** Which way a scroll goes on a node (AgentNodes.scrollPlan): the directional actions (API 23), or forward and backward. */
enum class ScrollKind { DOWN, UP, LEFT, RIGHT, FORWARD, BACKWARD }

/**
 * The arithmetic of the agent's look at the phone, none of which needs a device: roles, names, which windows to walk,
 * the walk itself, the stale check, what to press, how to read a text box back, what to scroll. Tested on the JVM
 * (AgentNodesTest); LookService / ServiceHands only feed it real nodes.
 */
object AgentNodes {
    const val MAX_NODES = 600
    const val MAX_DEPTH = 40
    const val TIME_BUDGET_MS = 5000L
    const val NAME_MAX = 200
    const val VALUE_MAX = 300
    const val MOVED_PX = 8
    const val CLICKABLE_PARENTS = 4

    /** A window this much smaller than the screen, over another, is a dialog. */
    private const val DIALOG_PERCENT = 85
    private const val SHADE_PERCENT = 40

    private val ROLES = mapOf(
        "Button" to "button", "ImageButton" to "button", "MaterialButton" to "button", "AppCompatButton" to "button",
        "AppCompatImageButton" to "button", "FloatingActionButton" to "button", "ExtendedFloatingActionButton" to "button",
        "CheckBox" to "checkbox", "AppCompatCheckBox" to "checkbox", "MaterialCheckBox" to "checkbox",
        "Switch" to "switch", "SwitchCompat" to "switch", "SwitchMaterial" to "switch", "MaterialSwitch" to "switch",
        "ToggleButton" to "switch",
        "RadioButton" to "radio", "AppCompatRadioButton" to "radio", "MaterialRadioButton" to "radio",
        "Spinner" to "popup", "AppCompatSpinner" to "popup",
        "SeekBar" to "slider", "AppCompatSeekBar" to "slider", "Slider" to "slider", "RangeSlider" to "slider",
        "TextView" to "text", "AppCompatTextView" to "text", "MaterialTextView" to "text", "CheckedTextView" to "text",
        "ImageView" to "image", "AppCompatImageView" to "image", "ShapeableImageView" to "image",
        "RecyclerView" to "list", "ListView" to "list", "GridView" to "list", "AbsListView" to "list",
        "TabWidget" to "tabs", "TabLayout" to "tabs",
        "WebView" to "webarea",
    )

    /** The classes whose clickable form is a button (a text or a picture that can be pressed). */
    private val BUTTON_WHEN_CLICKABLE = setOf("text", "image")

    /** The roles an unnamed, plain node of which says nothing: a leaf like that is left out. */
    private val QUIET_ROLES = setOf("text", "image", "group")

    /** The Mac's role words for the kinds Android has no class for: `role` for a node, from what it says of itself. */
    fun roleOf(f: NodeFacts, underTabs: Boolean = false): String {
        if (f.password) return "password-field"
        if (f.editable) return if (f.multiLine) "textarea" else "textfield"
        val simple = f.className?.substringAfterLast('.').orEmpty()
        val byClass = ROLES[simple]
        if (simple.startsWith("TabLayout\$TabView") || simple == "TabView") return "tab"
        if (byClass != null) {
            if (byClass in BUTTON_WHEN_CLICKABLE && f.clickable) return if (underTabs) "tab" else "button"
            return byClass
        }
        if (f.collection) return "list"
        if (underTabs && (f.clickable || f.selected)) return "tab"
        if (f.collectionItem) return "row"
        // android.view.View (Compose's nodes say they are one), a layout and anything else not named above: a pressable one is a button
        // (a card, a row of a custom list), so that the AI sees it and it is judged as one.
        return if (f.clickable) "button" else "group"
    }

    /** The node's name: its description, else its text (not for a text box, whose text is its value), else its hint. */
    fun nameOf(f: NodeFacts): String {
        val d = f.description?.trim().orEmpty()
        if (d.isNotEmpty()) return d.take(NAME_MAX)
        if (!f.editable && !f.password && !f.showingHint) {
            val t = f.text?.trim().orEmpty()
            if (t.isNotEmpty()) return t.take(NAME_MAX)
        }
        val h = f.hint?.trim().orEmpty()
        if (h.isNotEmpty()) return h.take(NAME_MAX)
        // A box showing its hint says the hint as its text, when it has no hint of its own.
        if (f.showingHint) return f.text?.trim().orEmpty().take(NAME_MAX)
        return ""
    }

    /** What makes the node itself: its name, else its text, else its view id. For telling the same node from another. */
    fun identityName(f: NodeFacts): String {
        val n = nameOf(f)
        if (n.isNotEmpty()) return n
        val t = if (f.editable || f.password) "" else f.text?.trim().orEmpty()
        return t.ifEmpty { f.viewId.orEmpty() }.take(NAME_MAX)
    }

    /** A text box's text, never a password's, and not the hint it shows while empty. Null for what is not a box. */
    fun valueOf(f: NodeFacts): String? {
        if (!f.editable || f.password) return null
        if (f.showingHint) return ""
        return f.text.orEmpty().take(VALUE_MAX)
    }

    fun snapOf(f: NodeFacts) = NodeSnap(f.className.orEmpty(), identityName(f), f.pkg.orEmpty(), f.windowId, f.bounds)

    /**
     * Why `now` is not `was` any more, in the Mac's words, or null when it is. The same order as the Mac's axRef: app,
     * kind, name, place (8 px: a field may grow as text goes in). An empty place on one side only counts as moved.
     */
    fun staleReason(was: NodeSnap, now: NodeSnap): String? {
        if (was.pkg != now.pkg || was.windowId != now.windowId) return "another app"
        if (was.className != now.className) return "its kind changed"
        if (was.name != now.name) return "its name changed"
        val a = was.bounds
        val b = now.bounds
        if (a.isEmpty != b.isEmpty) return "it moved"
        if (!a.isEmpty && maxOf(abs(a.left - b.left), abs(a.top - b.top)) > MOVED_PX) return "it moved"
        return null
    }

    /** The error the Mac's helper gives for an id that no longer names what the AI saw. */
    fun staleMessage(reason: String) = "That is not on the screen any more ($reason). Look again."

    /** Whether a node that is not worth a line of its own can be left out, its children kept at the same depth. */
    private fun leftOut(f: NodeFacts, role: String, name: String): Boolean {
        val plain = !f.clickable && !f.longClickable && !f.scrollable && !f.checkable && !f.editable && !f.password
        if (!plain || name.isNotEmpty() || role !in QUIET_ROLES) return false
        // An unnamed layout with one child (or none) says nothing; an unnamed text or picture with nothing in it neither.
        return f.childCount <= 1
    }

    /** The package under the notification shade and Quick Settings, whatever the root of that window says. */
    const val SYSTEM_UI = "com.android.systemui"

    private const val LABEL_DEPTH = 3
    private const val LABEL_NODES = 24

    /**
     * What a pressable container with no name of its own is called, as TalkBack does: the names of what is inside it, in order,
     * leaving out other controls (they are named on their own), boxes and passwords, and what is hidden. `kids` are its children
     * (read for the walk after it too: not given back here); deeper ones are given back at once.
     */
    private fun <N> labelFromKids(source: NodeSource<N>, kids: List<N>): String {
        val parts = ArrayList<String>()
        var budget = LABEL_NODES
        fun read(node: N, level: Int) {
            if (budget-- <= 0) return
            val f = source.facts(node)
            if (!f.visible || f.bounds.isEmpty || f.password || f.editable) return
            if (f.clickable || f.longClickable) return // a control of its own
            val n = nameOf(f)
            if (n.isNotEmpty()) parts += n
            if (level >= LABEL_DEPTH || f.childCount == 0) return
            for (kid in source.children(node)) {
                try { read(kid, level + 1) } finally { source.drop(kid) }
            }
        }
        for (kid in kids) read(kid, 1)
        return parts.joinToString(" ").take(NAME_MAX)
    }

    /**
     * The nodes under `windows`, in order, with the ids "e1", "e2", … Invisible and zero-size nodes are skipped with
     * everything under them. At most `maxNodes` (and depth `MAX_DEPTH`) are taken and the walk stops at `budgetMs`:
     * then `truncated` is true. `clock` is milliseconds, any origin. A pressable container with no name takes the text
     * inside it as its name; each node says which element a press on it reaches (`via`) and which app it belongs to.
     */
    fun <N> walk(
        source: NodeSource<N>,
        windows: List<WindowRoot<N>>,
        maxNodes: Int = MAX_NODES,
        budgetMs: Long = TIME_BUDGET_MS,
        clock: () -> Long = System::currentTimeMillis,
    ): Walked<N> {
        val limit = maxNodes.coerceIn(1, 2000)
        val deadline = clock() + budgetMs
        val nodes = ArrayList<AgentNode>()
        val refs = LinkedHashMap<String, N>()
        val snaps = HashMap<String, NodeSnap>()
        var focused: String? = null
        var secureFocused = false
        var truncated = false

        /** A real parent of a node: whether it can be pressed, and its id when it was kept (a parent left out is never pressable). */
        class Up(val clickable: Boolean, val id: String?)

        fun emit(node: N, f: NodeFacts, role: String, name: String, depth: Int, up: List<Up>, pkg: String): String {
            val id = "e${nodes.size + 1}"
            refs[id] = node
            snaps[id] = snapOf(f)
            val secure = f.password
            val via = if (f.clickable) id else up.take(CLICKABLE_PARENTS).firstOrNull { it.clickable }?.id
            nodes += AgentNode(
                id = id, role = role, name = name, value = valueOf(f), secure = secure,
                disabled = !f.enabled, selected = f.selected, checked = if (f.checkable) f.checked else null,
                frame = f.bounds, depth = depth, scrollable = f.scrollable, editable = f.editable || f.password,
                clickable = f.clickable, via = via, pkg = pkg,
            )
            if (f.focused && f.editable) focused = id
            if (f.focused && f.password) secureFocused = true
            return id
        }

        fun visit(node: N, depth: Int, underTabs: Boolean, up: List<Up>, winPkg: String, shade: Boolean) {
            var kept = false
            try {
                if (truncated) return
                if (nodes.size >= limit || depth > MAX_DEPTH) { truncated = true; return }
                if (clock() > deadline) { truncated = true; return }
                val f = source.facts(node)
                if (!f.visible || f.bounds.isEmpty) return
                val role = roleOf(f, underTabs)
                var name = nameOf(f)
                val kids = if (f.password) emptyList() else source.children(node) // nothing under a password box is read
                if (name.isEmpty() && kids.isNotEmpty() && (f.clickable || f.longClickable || role == "row")) name = labelFromKids(source, kids)
                var childDepth = depth
                val childTabs = underTabs || role == "tabs"
                val pkg = if (shade) SYSTEM_UI else f.pkg?.takeIf { it.isNotEmpty() } ?: winPkg
                var next = up
                if (!leftOut(f, role, name)) {
                    val id = emit(node, f, role, name, depth, up, pkg)
                    kept = true
                    childDepth = depth + 1
                    next = listOf(Up(f.clickable, id)) + up.take(CLICKABLE_PARENTS - 1)
                } else {
                    next = listOf(Up(false, null)) + up.take(CLICKABLE_PARENTS - 1)
                }
                for (kid in kids) visit(kid, childDepth, childTabs, next, winPkg, shade)
            } finally {
                if (!kept) source.drop(node)
            }
        }

        for (w in windows) {
            if (truncated) break
            var depth = 0
            val shown = w.kind != WindowKind.MAIN
            val shade = w.kind == WindowKind.SHADE
            val rootFacts = source.facts(w.root)
            val winPkg = if (shade) SYSTEM_UI else rootFacts.pkg.orEmpty()
            if (shown) {
                val f = rootFacts
                val id = "e${nodes.size + 1}"
                refs[id] = w.root
                snaps[id] = snapOf(f)
                nodes += AgentNode(
                    id = id, role = if (w.kind == WindowKind.DIALOG) "dialog" else "window", name = w.title.take(NAME_MAX),
                    frame = f.bounds, depth = 0, pkg = winPkg,
                )
                depth = 1
            }
            for (kid in source.children(w.root)) visit(kid, depth, false, emptyList(), winPkg, shade)
            if (!shown) source.drop(w.root)
        }
        return Walked(nodes, refs, snaps, focused, secureFocused, truncated)
    }

    /**
     * Which of the phone's windows are walked, and in what order: the app that is in front (the active window's, else
     * the focused one's, else the top one's), a dialog-sized window first (role dialog), any other window of that app
     * (a menu, a popup) as a dialog too, and the system window when the notification shade is open. The keyboard's
     * window is skipped but says `keyboardUp`. Buddy's own windows and accessibility overlays are skipped.
     */
    fun planWindows(wins: List<WinFacts>, buddyPkg: String, screenW: Int, screenH: Int): WindowPlan {
        val keyboardUp = wins.any { it.type == WinType.IME }
        val screenArea = screenW.toLong() * screenH
        val apps = wins.filter { it.type == WinType.APP && it.pkg != null && it.pkg != buddyPkg }
            .sortedByDescending { it.layer }
        val shades = wins.filter {
            it.type == WinType.SYSTEM && it.pkg != null && it.pkg != buddyPkg &&
                (it.active || it.focused || (screenArea > 0 && it.bounds.area * 100 >= screenArea * SHADE_PERCENT))
        }.sortedByDescending { it.layer }
        val front = apps.firstOrNull { it.active } ?: apps.firstOrNull { it.focused } ?: apps.firstOrNull()
        val picks = ArrayList<Picked>()
        shades.forEach { picks += Picked(it, WindowKind.SHADE) }
        // No app window at all (a full-screen shade): the shade is the look, and System UI its app, rather than a look with no app, which is thrown away.
        if (front == null) return WindowPlan(picks, keyboardUp, picks.firstOrNull()?.win?.pkg)
        val ofApp = apps.filter { it.pkg == front.pkg }
        val main = ofApp.maxWith(compareBy<WinFacts> { it.bounds.area }.thenBy { -it.layer })
        // A small window over something else is a dialog, even when it is the only window of its app.
        val smallOverOthers = screenArea > 0 && main.bounds.area * 100 < screenArea * DIALOG_PERCENT &&
            apps.any { it.layer < main.layer && it.pkg != main.pkg }
        val dialogs = ofApp.filter { it !== main }.map { Picked(it, WindowKind.DIALOG) }.toMutableList()
        if (smallOverOthers) dialogs += Picked(main, WindowKind.DIALOG)
        dialogs.sortByDescending { it.win.layer }
        picks += dialogs
        if (!smallOverOthers) picks += Picked(main, WindowKind.MAIN)
        return WindowPlan(picks, keyboardUp, front.pkg)
    }

    /**
     * What is on top at the pixel (x, y), when it is not part of what was read: the window with the highest layer there decides.
     * `read` are the packages of the windows of the last look (the app in front, its dialogs, the shade when it was open). The
     * keyboard and Buddy's own windows (the panel, the head, a bubble) are never part of it: a tap there is theirs. Null: the
     * point is on what was read, or the phone lists no window there (it cannot be checked).
     */
    fun coverAt(wins: List<WinFacts>, x: Int, y: Int, read: Set<String>, buddyPkg: String): Cover? {
        val top = wins.sortedByDescending { it.layer }.firstOrNull { it.bounds.contains(x, y) } ?: return null
        return when {
            top.pkg == buddyPkg -> Cover.BUDDY
            top.type == WinType.IME -> Cover.KEYBOARD
            top.pkg != null && top.pkg in read && (top.type == WinType.APP || top.type == WinType.SYSTEM) -> null
            else -> Cover.OTHER
        }
    }

    /**
     * `plan` without the windows of apps that must not be read (`isPrivate(package)`): they are not walked. The second answer is whether
     * the app in front is one (then nothing at all is walked, and the look only says whose app it is).
     */
    fun withoutPrivate(plan: WindowPlan, isPrivate: (String) -> Boolean): Pair<WindowPlan, Boolean> {
        val front = plan.activePkg?.let(isPrivate) == true
        if (front) return plan.copy(picks = emptyList()) to true
        val kept = plan.picks.filter { it.win.pkg?.let(isPrivate) != true }
        return (if (kept.size == plan.picks.size) plan else plan.copy(picks = kept)) to false
    }

    /**
     * Where a press goes: the index in `clickable` (the node first, then its parents, nearest first) of the first one
     * that can be clicked, looking at most CLICKABLE_PARENTS parents up. Null: none; a tap at the centre is used.
     */
    fun pressTarget(clickable: List<Boolean>): Int? =
        clickable.take(CLICKABLE_PARENTS + 1).indexOfFirst { it }.takeIf { it >= 0 }

    /** The same for a long press. */
    fun longPressTarget(longClickable: List<Boolean>): Int? = pressTarget(longClickable)

    /**
     * What a text box says after Buddy put `wanted` in it: `before` is what it held, `after` what it holds now (null
     * when it cannot be read). VERIFIED when it holds the words, CHANGED when it changed but does not hold them (the app
     * took them its own way), UNCHANGED when nothing happened, UNREADABLE when it cannot be told.
     */
    fun readBack(before: String?, wanted: String, after: String?): ReadBack = when {
        after == null -> ReadBack.UNREADABLE
        after == wanted -> ReadBack.VERIFIED
        before != null && after == before -> ReadBack.UNCHANGED
        else -> ReadBack.CHANGED
    }

    /** What `value` asks of a switch: true (on, yes, true), false (off, no, false), null when it does not say. */
    fun wantedState(value: String?): Boolean? = when (value?.trim()?.lowercase()) {
        "on", "true", "yes", "1", "checked" -> true
        "off", "false", "no", "0", "unchecked" -> false
        else -> null
    }

    /**
     * Which scroll action to ask a node for `dir` (up, down, left, right): the directional one when it takes it (API 23),
     * else forward (down, right) or backward (up, left). Null when it takes none.
     */
    fun scrollPlan(dir: String, takes: (ScrollKind) -> Boolean): ScrollKind? {
        val (directional, plain) = when (dir.trim().lowercase()) {
            "down" -> ScrollKind.DOWN to ScrollKind.FORWARD
            "up" -> ScrollKind.UP to ScrollKind.BACKWARD
            "right" -> ScrollKind.RIGHT to ScrollKind.FORWARD
            "left" -> ScrollKind.LEFT to ScrollKind.BACKWARD
            "forward" -> return ScrollKind.FORWARD.takeIf(takes)
            "backward" -> return ScrollKind.BACKWARD.takeIf(takes)
            else -> return null
        }
        return directional.takeIf(takes) ?: plain.takeIf(takes)
    }

    /**
     * The option a person named, among `names` (the texts of the choices on screen): the one that is exactly it, else
     * the first that starts with it, else the first that has it in it; case and spaces ignored. Null: no such choice.
     */
    fun matchOption(names: List<String>, wanted: String): Int? {
        val w = wanted.trim().lowercase()
        if (w.isEmpty()) return null
        val n = names.map { it.trim().lowercase() }
        n.indexOfFirst { it == w }.takeIf { it >= 0 }?.let { return it }
        n.indexOfFirst { it.startsWith(w) }.takeIf { it >= 0 }?.let { return it }
        return n.indexOfFirst { it.isNotEmpty() && it.contains(w) }.takeIf { it >= 0 }
    }

    /** Whether `grid` samples (ARGB pixels) of a picture are all black: a screen that does not let itself be taken. */
    fun isBlank(samples: IntArray, darkBelow: Int = 6): Boolean {
        if (samples.isEmpty()) return true
        return samples.all { px ->
            val r = (px shr 16) and 0xFF
            val g = (px shr 8) and 0xFF
            val b = px and 0xFF
            r < darkBelow && g < darkBelow && b < darkBelow
        }
    }

    /** The long edge a picture of `w` x `h` is scaled to (`maxEdge` at most), keeping its shape. */
    fun fitEdge(w: Int, h: Int, maxEdge: Int): Pair<Int, Int> {
        val long = maxOf(w, h)
        if (long <= maxEdge || long <= 0) return w to h
        val k = maxEdge.toDouble() / long
        return maxOf(1, Math.round(w * k).toInt()) to maxOf(1, Math.round(h * k).toInt())
    }
}
