package com.akshatgg.buddy.agent

import android.view.accessibility.AccessibilityEvent

/** The accessibility events Buddy listens to for settling and for guessing that the person took over. */
enum class ScreenEvent {
    CONTENT_CHANGED, STATE_CHANGED, WINDOWS_CHANGED, SCROLLED, FOCUSED, CLICKED, LONG_CLICKED, TEXT_CHANGED, OTHER;

    companion object {
        /** From an AccessibilityEvent's type (a compile-time constant, so that tests need no Android). */
        fun of(type: Int): ScreenEvent = when (type) {
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> CONTENT_CHANGED
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> STATE_CHANGED
            AccessibilityEvent.TYPE_WINDOWS_CHANGED -> WINDOWS_CHANGED
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> SCROLLED
            AccessibilityEvent.TYPE_VIEW_FOCUSED -> FOCUSED
            AccessibilityEvent.TYPE_VIEW_CLICKED -> CLICKED
            AccessibilityEvent.TYPE_VIEW_LONG_CLICKED -> LONG_CLICKED
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> TEXT_CHANGED
            else -> OTHER
        }
    }
}

/** What the screen looked like at a glance, kept when an act starts and compared at settle (the Mac's before-state). */
data class ScreenState(val activePkg: String?, val windows: Int, val title: String, val focus: String?)

/** What `settle` does next. */
sealed interface SettleStep {
    data object Wait : SettleStep
    data class Done(val changed: Boolean, val ms: Long) : SettleStep
}

/**
 * The rules of settling, the Mac's (BuddyHelper `settle`): wait until something changed and then stayed quiet for
 * `quietMs`, or until `timeoutMs`. Pure: the service feeds it the clock and the time of the latest change.
 */
object Settle {
    const val TIMEOUT_MIN = 50L
    const val TIMEOUT_MAX = 10_000L
    const val QUIET_MIN = 10L
    const val QUIET_MAX = 3000L
    const val POLL_MS = 20L

    fun timeout(ms: Long) = ms.coerceIn(TIMEOUT_MIN, TIMEOUT_MAX)

    fun quiet(ms: Long) = ms.coerceIn(QUIET_MIN, QUIET_MAX)

    /**
     * Whether an event is a change worth waiting for: the five kinds of window and content events for the app being
     * watched (`want`, or any app when null), and a window opening, closing or changing from any app (a permission
     * dialog, the chooser). Never Buddy's own, and never the keyboard's content.
     */
    fun counts(event: ScreenEvent, from: String?, want: String?, buddy: String, keyboard: String?): Boolean {
        if (from == buddy) return false
        val windowEvent = event == ScreenEvent.STATE_CHANGED || event == ScreenEvent.WINDOWS_CHANGED
        if (from != null && from == keyboard) return windowEvent
        val kind = when (event) {
            ScreenEvent.CONTENT_CHANGED, ScreenEvent.STATE_CHANGED, ScreenEvent.WINDOWS_CHANGED,
            ScreenEvent.SCROLLED, ScreenEvent.FOCUSED,
            -> true
            else -> false
        }
        if (!kind) return false
        if (want == null || from == null || from == want) return true
        return windowEvent
    }

    /**
     * The next step at `now`. `lastChangeMs` is when the latest change was seen (null: none yet); `startMs` when the
     * wait began. Done once something changed and has been quiet `quietMs`, or at the timeout (changed when something
     * did). `ms` is how long Buddy waited.
     */
    fun step(now: Long, startMs: Long, timeoutMs: Long, quietMs: Long, lastChangeMs: Long?): SettleStep {
        val deadline = startMs + timeout(timeoutMs)
        if (lastChangeMs != null && now - lastChangeMs >= quiet(quietMs)) return SettleStep.Done(true, now - startMs)
        if (now >= deadline) return SettleStep.Done(lastChangeMs != null, now - startMs)
        return SettleStep.Wait
    }
}

/** A ring of the latest events that count, to ask "what changed since the act began". Thread-safe. */
class ChangeLog(private val keep: Int = 128) {
    private class Entry(val seq: Long, val atMs: Long, val event: ScreenEvent, val pkg: String?)

    private val entries = ArrayDeque<Entry>()
    private var counter = 0L

    /** A mark of now: events after it are "since". */
    @Synchronized
    fun mark(): Long = counter

    @Synchronized
    fun add(atMs: Long, event: ScreenEvent, pkg: String?) {
        entries.addLast(Entry(++counter, atMs, event, pkg))
        while (entries.size > keep) entries.removeFirst()
    }

    /** When the latest event after `mark` that `counts` was, or null. */
    @Synchronized
    fun lastSince(mark: Long, counts: (ScreenEvent, String?) -> Boolean): Long? =
        entries.lastOrNull { it.seq > mark && counts(it.event, it.pkg) }?.atMs
}

/** What the service knows of one accessibility event for the guess, with no call into the app that sent it. */
data class EventFacts(
    val kind: ScreenEvent,
    val pkg: String?,
    val windowId: Int = -1,
    val className: String = "",
    /** The words the event carries (its description, else its text). */
    val text: String = "",
    val added: Int = 0,
    val removed: Int = 0,
    val keyboardUp: Boolean = false,
)

/**
 * What one of Buddy's own acts touched: one thing (`className`, `text`) in one window (`windowId`), or, for a tap at a point, whichever
 * thing of the windows of `pkgs` is under the finger (not known beforehand).
 */
data class OwnTouch(
    val windowId: Int? = null,
    val className: String = "",
    val text: String = "",
    val pkgs: Set<String> = emptySet(),
)

/**
 * The guess that the person took over: a click, a long click or a letter typed that Buddy did not make itself. A phone has no Esc, so
 * this is a guess from events; the person can always say stop. Scrolling does not count (Buddy's own scrolls and feeds scroll by
 * themselves).
 *
 * Only what Buddy's own act caused is ignored: the event of the same kind of thing, in the same window, while the act runs and
 * `guardMs` after it ended (or, for a tap at a point, any thing of the windows it may have touched). Everything else counts, also
 * while Buddy acts or waits for the screen: a tap of the person's own in another window, or on another control, during a wait is
 * theirs. Text an app sets itself (a one-time code filled in, a prefilled name) is not a person typing: a typed letter is one or two
 * characters at a time, with the keyboard up.
 */
class TookOverGuess(private val guardMs: Long = GUARD_MS) {
    private class Own(val touch: OwnTouch, val startMs: Long, var endMs: Long? = null)

    private val touches = ArrayDeque<Own>()

    /** Buddy touches this now: events of it are Buddy's own, until the act ends and `guardMs` more. */
    @Synchronized
    fun touch(own: OwnTouch, now: Long) {
        touches.addLast(Own(own, now))
        while (touches.size > MAX_KEPT) touches.removeFirst()
    }

    /** The act (the touches since it began) finished at `now`. */
    @Synchronized
    fun actEnded(now: Long) {
        for (t in touches) if (t.endMs == null) t.endMs = now
    }

    /** True when this event, at `now`, looks like the person. */
    @Synchronized
    fun check(event: EventFacts, now: Long, buddy: String, keyboard: String?): Boolean {
        val counts = when (event.kind) {
            ScreenEvent.CLICKED, ScreenEvent.LONG_CLICKED -> true
            ScreenEvent.TEXT_CHANGED -> typedByAPerson(event)
            else -> false
        }
        if (!counts) return false
        val from = event.pkg
        if (from == null || from == buddy || from == keyboard) return false
        return touches.none { own(it, event, now) }
    }

    private fun own(t: Own, e: EventFacts, now: Long): Boolean {
        val end = t.endMs
        if (now < t.startMs - GUARD_BEFORE_MS || (end != null && now - end > guardMs)) return false
        val o = t.touch
        if (o.pkgs.isNotEmpty()) return e.pkg in o.pkgs
        if (o.windowId != null && e.windowId != o.windowId) return false
        if (o.className.isEmpty() || o.className != e.className) return false
        val a = o.text.trim().lowercase()
        val b = e.text.trim().lowercase()
        return a.isEmpty() || b.isEmpty() || a.contains(b) || b.contains(a)
    }

    /** A letter or two at a time with the keyboard up is a person typing; a whole code or name at once, or with no keyboard, is an app. */
    private fun typedByAPerson(e: EventFacts) = e.keyboardUp && e.added <= TYPED_MAX && e.removed <= TYPED_MAX && e.added + e.removed > 0

    companion object {
        const val GUARD_MS = 700L
        private const val GUARD_BEFORE_MS = 50L
        private const val TYPED_MAX = 2
        private const val MAX_KEPT = 32
    }
}
