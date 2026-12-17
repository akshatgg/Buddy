package com.akshatgg.buddy.agent

import kotlinx.coroutines.flow.Flow

/** A place on the screen, in pixels. */
data class ScreenPoint(val x: Float, val y: Float)

/** What an act on one element does. The loop's actions map onto these: click = PRESS, set_value = SET_VALUE, … */
enum class ElementOp { PRESS, LONG_PRESS, SET_VALUE, FOCUS, TOGGLE, PICK, SCROLL }

/**
 * What an act or an insert came to. `ok` false has a `code` (the Mac's: stale_id, secure_field, not_set, not_inserted,
 * no_option, press_failed, focus_failed, no_accessibility, bad_request, gesture_failed) and a `message` in plain words,
 * which the loop shows and gives the AI. `verified` is for a text put in: true when it was read back, false when the
 * box changed but does not hold the words, null when it cannot be read. `via` says how it was done ("click", "tap",
 * "set_text", …), for the person's log, never the text.
 */
data class ScreenActResult(
    val ok: Boolean,
    val code: String? = null,
    val message: String? = null,
    val via: String? = null,
    val verified: Boolean? = null,
) {
    companion object {
        fun done(via: String? = null, verified: Boolean? = null) = ScreenActResult(true, via = via, verified = verified)

        fun failed(code: String, message: String = NOTES[code] ?: "I couldn't do that.") = ScreenActResult(false, code, message)

        fun stale(reason: String) = ScreenActResult(false, "stale_id", AgentNodes.staleMessage(reason))

        /** The Mac's notes for its codes (mac-hands.js STEP_NOTES). */
        val NOTES = mapOf(
            "secure_field" to "I don't type into password fields.",
            "stale_id" to "That is not on the screen any more. Look again.",
            "not_inserted" to "The text didn't go in.",
            "not_set" to "I couldn't replace that text.",
            "focus_failed" to "I couldn't put the cursor there.",
            "press_failed" to "I couldn't use that control.",
            "no_option" to "I couldn't find that choice.",
            "gesture_failed" to "The phone did not take that touch.",
            "no_accessibility" to "Buddy needs to be on in Accessibility to use your phone. Turn it on in Settings.",
            "bad_request" to "I couldn't tell what to do there.",
            "no_focus" to "I can't tell where the cursor is, so I didn't type.",
        )
    }
}

/** What `insertText` came to: the same as an act (`verified` is the read-back). */
typealias ScreenInserted = ScreenActResult

/** A touch Buddy makes at a point (or from one to another). */
enum class GestureKind { TAP, DOUBLE_TAP, LONG_PRESS, SWIPE }

/** What the phone does for the system buttons. The words the loop's actions use are in `GlobalAction.of`. */
enum class GlobalAction {
    BACK, HOME, RECENTS, NOTIFICATIONS, QUICK_SETTINGS;

    companion object {
        /** The action a word names (back, home, recents, notifications / notifications_shade, quick_settings), or null. */
        fun of(word: String): GlobalAction? = when (word.trim().lowercase().replace(' ', '_')) {
            "back" -> BACK
            "home" -> HOME
            "recents", "overview", "app_switcher" -> RECENTS
            "notifications", "notifications_shade", "notification_shade", "shade" -> NOTIFICATIONS
            "quick_settings", "quicksettings" -> QUICK_SETTINGS
            else -> null
        }
    }
}

/**
 * A picture of the screen, ready to send: `image` is base64 JPEG, `width` x `height` its size. A point (x, y) in the
 * picture is at `origin + (x, y) * pointsPerPixel` on the screen, in pixels (the Mac's shot map, for the same
 * click_at / swipe maths); `pointsPerPixel` is screen pixels per picture pixel.
 */
data class Shot(
    val image: String,
    val width: Int,
    val height: Int,
    val origin: ScreenPoint = ScreenPoint(0f, 0f),
    val pointsPerPixel: Double = 1.0,
) {
    /** Where on the screen a point of this picture is. */
    fun toScreen(x: Double, y: Double) = ScreenPoint(
        (origin.x + x * pointsPerPixel).toFloat(),
        (origin.y + y * pointsPerPixel).toFloat(),
    )
}

/** Why there is no picture. */
enum class NoShot {
    /** The screen is protected (FLAG_SECURE: a bank, a password manager, a video app): Android gives none or black. */
    SECURE,

    /** The phone says a picture was taken a moment ago (one every ~333 ms): after a retry, still too soon. */
    TOO_SOON,

    /** Android older than 11 and no permission for MediaProjection yet. */
    UNAVAILABLE,

    /** Anything else: the phone could not take one. */
    FAILED,
}

/** A picture, or the reason there is none (`message` is for the person and the AI). */
sealed interface ShotResult {
    data class Picture(val shot: Shot) : ShotResult
    data class None(val why: NoShot, val message: String) : ShotResult
}

/** The screen calmed down (or did not): `changed` is whether anything changed, `ms` how long Buddy waited. */
data class Settled(val changed: Boolean, val ms: Long, val signals: List<String> = emptyList())

/** A guess that the person has taken the phone back: they touched or typed in `pkg` while Buddy was not acting. */
data class TookOver(val pkg: String, val kind: String, val atMs: Long)

/**
 * What the agent loop (PhoneHands) calls to read and use the phone: the Mac's hands, in pure Kotlin types. The real one
 * is LookService's (`ScreenHands.current()`); a test gives its own. Everything may be called from any coroutine: the
 * real one moves to the service's thread itself. Nothing here is logged with content.
 *
 * The usual turn is `tree()` (and `screenshot()`), one act, then `settle()`; `act`, `insertText`, `gesture`, `global`
 * and `scroll` record the screen's state first, so that a `settle()` straight after them sees what they changed.
 */
interface ScreenHands {
    /**
     * Whether Buddy is on in Accessibility still: false once the service these hands belong to is closed (the person turned it off, or
     * Android did). Hands that were made for a job are not made again, so this is how a job knows they are dead.
     */
    val on: Boolean get() = true

    /**
     * Apps that must not be read: `isPrivate(package, label)` says so. The hands ask it before they walk a window, so what a password
     * manager shows is never read at all (not read and thrown away): its window gets no elements, and the look says whose it is.
     */
    fun neverRead(isPrivate: (pkg: String, label: String) -> Boolean) {}

    /**
     * Reads the screen: the app in front, its dialogs and menus, and the notification shade when it is open, within
     * `maxNodes` and a time budget. Gives ids ("e1"…) for the next acts: good with this gen, for the last 8 looks. A
     * password field is there (`secure`) with no value, and what is under it is not read. Throws BuddyError
     * `no_accessibility` when Buddy is not on in Accessibility.
     */
    suspend fun tree(maxNodes: Int = AgentNodes.MAX_NODES): AgentTree

    /**
     * One act on the element `id` of look `gen`: stale-checked first (`stale_id` when it is gone, moved, or another
     * thing), and never repeated, so that text is never typed twice. `value` is the text for SET_VALUE, "on"/"off" for
     * TOGGLE (none: click once), the choice for PICK, the direction (up, down, left, right) for SCROLL.
     */
    suspend fun act(gen: Int, id: String, op: ElementOp, value: String? = null): ScreenActResult

    /**
     * Puts `text` in the box `id` of look `gen`, or, with no id, in the box that has the keyboard. At the cursor or over
     * the selection, as a paste does. A password box is `secure_field`. Never retried; the result says whether the box
     * was read back holding the words.
     */
    suspend fun insertText(gen: Int?, id: String?, text: String): ScreenInserted

    /** Scrolls: the element `id` of look `gen`, else the biggest scrollable thing on the screen, else a swipe. */
    suspend fun scroll(dir: String, gen: Int? = null, id: String? = null): ScreenActResult

    /**
     * A touch at a point: a tap (50 ms), a double tap, a long press (600 ms) or a swipe `from` to `to` (300 ms). Waits
     * for the phone to finish it; `gesture_failed` when it is cancelled.
     */
    suspend fun gesture(kind: GestureKind, from: ScreenPoint, to: ScreenPoint? = null): ScreenActResult

    /**
     * What is on top of the app that was read at this point of the screen, when it is not the app: the keyboard, Buddy's own window (the
     * panel, the head, a bubble) or another window. Null: the app is, or it cannot be told. Asked before a touch at a point.
     */
    suspend fun coverAt(point: ScreenPoint): Cover? = null

    /**
     * Starts watching for changes now: the next `settle` counts what happens after this, whatever came before. Called before an act that
     * these hands do not do themselves (opening an app or a link, a settings page) and before every other, so that a mark left over from an
     * act that was never settled cannot make the wait for a newly opened app end at once.
     */
    suspend fun watch() {}

    /** Back, Home, Recents, the notification shade or Quick Settings. False when the phone did not do it. */
    suspend fun global(action: GlobalAction): Boolean

    /**
     * A picture of the screen, the head and bubble hidden for it, scaled to `maxEdge` on its long edge. A protected screen
     * (FLAG_SECURE) gives `NoShot.SECURE`, never a black picture.
     */
    suspend fun screenshot(maxEdge: Int = 1280): ShotResult

    /**
     * Waits for the screen to calm down after the last act: until something changed (an accessibility event for `pkg`,
     * or a window or the focus that differs from before the act) and then stayed quiet for `quietMs`, or `timeoutMs`
     * passes. `pkg` null: any app but Buddy.
     */
    suspend fun settle(pkg: String?, timeoutMs: Long, quietMs: Long = 150): Settled

    /**
     * A guess that the person touched or typed in an app while Buddy was not acting (a click, a long click or typed
     * text from another app, more than 700 ms after the last act settled). Scrolling does not count. The loop
     * stops on it. It is a guess: the person can always say stop.
     */
    val tookOver: Flow<TookOver>

    companion object {
        /** The hands of the running LookService, or ones that say Buddy is off in Accessibility. */
        fun current(): ScreenHands = ScreenHandsHolder.current()
    }
}
