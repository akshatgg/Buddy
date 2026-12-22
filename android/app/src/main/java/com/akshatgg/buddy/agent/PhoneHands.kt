package com.akshatgg.buddy.agent

import com.akshatgg.buddy.apps.AppOpening
import com.akshatgg.buddy.apps.Opened
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

/** A part of a picture, cut out and scaled: base64 JPEG and its size. */
data class CroppedImage(val image: String, val width: Int, val height: Int)

/** What PhoneHands needs of the phone besides the screen (ScreenHands): links, Android's settings pages and cutting a picture. The real one is AndroidPhoneDevice. */
interface PhoneDevice {
    /** Starts ACTION_VIEW for `url`. False when no app takes it. */
    fun openUrl(url: String): Boolean

    /** Opens the Settings page named `page` (one of `AgentData.settingsPages`). False when the phone has none. */
    fun openSettings(page: String): Boolean

    /** The part (x, y, w, h) of a picture, made `maxEdge` on its long edge (bigger too, up to 4 times), or null when it cannot be cut. */
    fun crop(image: String, x: Int, y: Int, w: Int, h: Int, maxEdge: Int): CroppedImage?
}

/** The Android settings screens the AI may name (`AgentData.settingsPages`): the action each opens (spec 6.5). */
object SettingsPages {
    val actions: Map<String, String> = mapOf(
        "wifi" to "android.settings.WIFI_SETTINGS",
        "bluetooth" to "android.settings.BLUETOOTH_SETTINGS",
        "sound" to "android.settings.SOUND_SETTINGS",
        "display" to "android.settings.DISPLAY_SETTINGS",
        "appearance" to "android.settings.DISPLAY_SETTINGS",
        "notifications" to "android.settings.APP_NOTIFICATION_SETTINGS",
        "privacy" to "android.settings.PRIVACY_SETTINGS",
        "battery" to "android.settings.BATTERY_SAVER_SETTINGS",
        "network" to "android.settings.WIRELESS_SETTINGS",
        "location" to "android.settings.LOCATION_SOURCE_SETTINGS",
        "apps" to "android.settings.APPLICATION_SETTINGS",
        "airplane" to "android.settings.AIRPLANE_MODE_SETTINGS",
        "date" to "android.settings.DATE_SETTINGS",
        "language" to "android.settings.LOCALE_SETTINGS",
        "storage" to "android.settings.INTERNAL_STORAGE_SETTINGS",
        "general" to "android.settings.SETTINGS",
    )
}

private const val SHOT_EDGE = 1280
private const val ZOOM_EDGE = 1024
private const val ZOOM_KEEP_MS = 30_000L // a zoomed picture nobody asked for yet is dropped after this
private const val SETTLE_QUIET_MS = 150L
private const val CLICK_SETTLE_MS = 1500L
private const val SCROLL_SETTLE_MS = 400L
private const val OPEN_SETTLE_MS = 4000L // after open_app and open_url, as the Mac
private const val WAIT_MAX_MS = 3000L
private val URL_SCHEMES = setOf("http", "https", "mailto", "geo", "tel", "sms")
private val SCHEME = Regex("^([A-Za-z][A-Za-z0-9+.-]*):")
private val TOGGLES = setOf("checkbox", "switch", "radio")

/**
 * The agent's hands on the phone, the Mac's `mac-hands.js` on top of [ScreenHands]: `observe` reads the screen (tree and picture)
 * as the Mac observation, `act` does one action (after its own risk check, as the Mac's hands do) and says whether the screen changed.
 * It never decides what is risky itself ([Safety] does, before every act); it still never looks at or acts in a password app or
 * a password box. Nothing it reads is logged.
 *
 * Pictures: a point the loop gives (click_at, swipe, zoom) is in the pixels of the last picture; `map` turns it into a screen
 * point. A screen that does not allow pictures (`NoShot.SECURE`) is said in `Observation.pictureNote`, never a crash, and the job
 * goes on with the tree alone.
 */
class PhoneHands(
    private val screen: ScreenHands,
    private val data: AgentData,
    private val apps: AppOpening,
    private val device: PhoneDevice,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
    private val now: () -> Long = System::currentTimeMillis,
) : Hands {
    private val safety = Safety(data.safety)

    init {
        // A password manager's screen is never read: the hands are told before their first look, and skip its windows before walking them.
        screen.neverRead { pkg, label -> safety.isPasswordApp(AppRef(label, pkg)) }
    }

    /** The last picture: its map to the screen decides what a point of it is, and `zoom` cuts from it. */
    private var last: Shot? = null
    private var zoomed: Pair<Shot, Long>? = null

    // ---- eyes ----

    override suspend fun observe(screenshot: Boolean): Observation {
        val tree = screen.tree() // throws BuddyError no_accessibility: the job ends with its line
        val app = AppRef(tree.label, tree.pkg)
        if (tree.pkg.isEmpty() || safety.isPasswordApp(app)) return Observation(app = app, gen = tree.gen) // never read
        val elements = tree.nodes.map { toElement(it, tree.focused) }
        val named = elements.count { it.name.isNotEmpty() }
        val dialogAt = elements.indexOfFirst { it.role == "sheet" || it.role == "dialog" }
        var o = Observation(
            app = app,
            windowTitle = tree.title,
            focused = tree.focused,
            secureFocused = tree.secureFocused,
            elements = elements,
            treeQuality = if (named >= 5) "good" else if (named > 0) "poor" else "none",
            dialog = if (dialogAt >= 0) elements.subList(dialogAt, minOf(elements.size, dialogAt + 12)).map { it.name }.filter { it.isNotEmpty() }.joinToString(" ").take(300) else "",
            gen = tree.gen,
            displayW = tree.screenW, displayH = tree.screenH,
        )
        if (!screenshot) return o
        if (tree.secureFocused) { zoomed = null; return o.copy(pictureNote = SECURE_BOX) }
        val zoom = zoomed
        zoomed = null
        if (zoom != null && now() - zoom.second < ZOOM_KEEP_MS) { // the look after a zoom is the zoomed picture, once
            last = zoom.first
            return o.copy(screen = screenOf(zoom.first))
        }
        when (val r = screen.screenshot(SHOT_EDGE)) {
            is ShotResult.Picture -> { last = r.shot; o = o.copy(screen = screenOf(r.shot)) }
            is ShotResult.None -> o = o.copy(pictureNote = r.message)
        }
        return o
    }

    private fun screenOf(shot: Shot) = Screen(shot.width.toDouble(), shot.height.toDouble(), shot.origin.x.toDouble(), shot.origin.y.toDouble(), shot.pointsPerPixel, shot.image)

    private fun toElement(n: AgentNode, focused: String?): Element {
        val toggle = n.role in TOGGLES && n.checked != null
        val state = listOfNotNull(
            if (toggle) (if (n.checked == true) "on" else "off") else null,
            if (n.selected) "selected" else null,
            if (n.id == focused) "focused" else null,
            if (n.disabled) "disabled" else null,
        ).joinToString(" ")
        val f = n.frame
        return Element(
            id = n.id, role = n.role, name = n.name, depth = n.depth,
            value = if (n.secure || n.role == "password-field") null else n.value,
            state = state,
            frame = Frame(f.left.toDouble(), f.top.toDouble(), f.width.toDouble(), f.height.toDouble()),
            clickable = n.clickable, via = n.via, pkg = n.pkg,
        )
    }

    // ---- risk ----

    /** The action as `act` will judge it: nothing on the phone changes it (no paths), so it is the action itself. */
    override suspend fun canonical(action: Action): Action = action

    /**
     * Where the action lands, for [Safety.riskOf]: the app, the window title, the target element, a dialog's text. The target is the
     * element that really gets the tap: for a press, the clickable parent the hands climb to (a text inside a pressable card is
     * the card); for a point, the smallest pressable element under it. The app is the target's own when it is another one's
     * (the notification shade is System UI, a permission box is the permission controller's), so its rules are the ones used.
     */
    override suspend fun riskContext(action: Action, observation: Observation, risky: Boolean): RiskContext {
        // Typing with no id acts on the focused element, so that is the target the risk is judged on.
        val focusedId = if ((action.type == "type" || action.type == "set_value") && action.id == null) observation.focused else null
        val named = when {
            action.id != null -> observation.elements.firstOrNull { it.id == action.id }
            action.type == "click_at" -> elementAt(action.x, action.y, observation)
            focusedId != null -> observation.elements.firstOrNull { it.id == focusedId }
            else -> null
        }
        val el = named?.let { if (action.type in PRESSES) receiver(it, observation) else it }
        return RiskContext(
            platform = "android", app = appOf(el, observation), title = observation.windowTitle,
            target = el?.let { RiskTarget(it.role, it.name) }, dialog = observation.dialog,
            exists = false, secure = observation.secureFocused, risky = risky,
        )
    }

    /** The element a press on `el` lands on: the one `via` names, with the name of `el` when it has none of its own. */
    private fun receiver(el: Element, o: Observation): Element {
        val hit = el.via?.takeIf { it != el.id }?.let { via -> o.elements.firstOrNull { it.id == via } } ?: return el
        return if (hit.name.isEmpty()) hit.copy(name = el.name) else hit
    }

    /** The app an element belongs to: the front app's, unless the element says it is another one's. */
    private fun appOf(el: Element?, o: Observation): AppRef? {
        val pkg = el?.pkg?.takeIf { it.isNotEmpty() } ?: return o.app
        if (pkg == o.app?.id) return o.app
        return AppRef(if (pkg == AgentNodes.SYSTEM_UI) "System UI" else pkg, pkg)
    }

    /** The smallest pressable element under a point of the last picture, else the smallest element there, or null. */
    private fun elementAt(x: Int?, y: Int?, o: Observation): Element? {
        val shot = last ?: return null
        if (x == null || y == null) return null
        val p = shot.toScreen(x.toDouble(), y.toDouble())
        val under = o.elements.filter { e -> e.frame?.let { f -> p.x >= f.x && p.x < f.x + f.width && p.y >= f.y && p.y < f.y + f.height } == true }
        fun area(e: Element) = e.frame!!.width * e.frame!!.height
        return under.filter { it.clickable }.minByOrNull(::area) ?: under.minByOrNull(::area)
    }

    // ---- acting ----

    override suspend fun act(action: Action, observation: Observation, options: ActOptions): ActResult {
        // Even opening an app or a link needs Buddy to be on in Accessibility: it is how the person's stop and the checks are kept.
        if (!screen.on) throw BuddyError("no_accessibility", ScreenActResult.NOTES.getValue("no_accessibility"))
        if (safety.isPasswordApp(observation.app)) return failed("password_app", "I don't touch password apps.")
        // What is on top at the point decides before anything is asked: a yes must never be spent on a tap that lands on the keyboard or on Buddy.
        covered(action)?.let { return failed("covered", "I didn't tap: ${it.words} is on top there. Look again, or do it another way.") }
        val risk = safety.riskOf(canonical(action), riskContext(action, observation, options.risky))
        if (risk.level == RiskLevel.NEVER) return failed("refused", "I won't do that: ${risk.reason}.")
        if (risk.level == RiskLevel.ASK && options.approved != risk.question) {
            return ActResult(false, "needs_approval", "I need a yes first: ${risk.question}", question = risk.question)
        }
        screen.watch() // from here on, what changes counts for this act's settle
        val done = try {
            doAct(action, observation)
        } catch (e: BuddyError) {
            if (e.code == "no_accessibility") throw e // the job ends, with its line
            return failed(e.code, e.message.orEmpty().ifEmpty { "It did not work." })
        }
        if (!done.ok) return done
        val wait = settleFor(action.type) ?: return done
        val pkg = if (action.type in OPENS) null else observation.app?.id?.takeIf { it.isNotEmpty() }
        val s = try { screen.settle(pkg, wait, SETTLE_QUIET_MS) } catch (e: BuddyError) { return done }
        // `changed` only when there was something to watch.
        return done.copy(changed = if (s.signals.isNotEmpty()) s.changed else null, ms = s.ms)
    }

    /** What is on top of the app at the points a click_at or a swipe touches (the first one that is covered), or null. */
    private suspend fun covered(a: Action): Cover? {
        val shot = last ?: return null
        val points = when (a.type) {
            "click_at" -> listOfNotNull(if (a.x != null && a.y != null) shot.toScreen(a.x.toDouble(), a.y.toDouble()) else null)
            "swipe" -> listOfNotNull(
                if (a.from != null) shot.toScreen(a.from.x.toDouble(), a.from.y.toDouble()) else null,
                if (a.to != null) shot.toScreen(a.to.x.toDouble(), a.to.y.toDouble()) else null,
            )
            else -> return null
        }
        for (p in points) screen.coverAt(p)?.let { return it }
        return null
    }

    private fun settleFor(type: String): Long? = when (type) {
        "open_app", "open_url", "open_settings" -> OPEN_SETTLE_MS
        "click", "long_press", "click_at", "pick", "toggle", "swipe", "back", "home", "recents", "notifications_shade", "quick_settings" -> CLICK_SETTLE_MS
        "scroll" -> SCROLL_SETTLE_MS
        else -> null // typing, focus and the like do not wait for the screen
    }

    private fun failed(code: String, note: String) = ActResult(false, code, note)

    /** One hands answer as the loop reads it: its words, and `typed, not confirmed` for a text that was not read back. */
    private fun answer(r: ScreenActResult, typed: Boolean = false): ActResult = when {
        r.ok -> if (typed && r.verified != true) ActResult(true, note = "typed, not confirmed") else ActResult(true)
        r.code == "no_accessibility" -> throw BuddyError("no_accessibility", r.message ?: ScreenActResult.NOTES.getValue("no_accessibility"))
        else -> ActResult(false, r.code ?: "failed", r.message ?: "It did not work.")
    }

    private fun noShot() = failed("no_screenshot", "Needs a screenshot first.")

    private suspend fun doAct(a: Action, o: Observation): ActResult {
        val gen = o.gen
        fun id() = a.id.orEmpty()
        return when (a.type) {
            "open_app" -> if (safety.isPasswordApp(AppRef(a.name, null))) failed("password_app", "I don't open password apps.") else when (val r = apps.open(a.name.orEmpty())) {
                is Opened.Done -> ActResult(true, note = "opened ${r.label}")
                is Opened.Say -> failed("no_app", r.line)
            }
            "open_url" -> {
                val url = a.url.orEmpty().trim()
                val scheme = SCHEME.find(url)?.groupValues?.get(1)?.lowercase()
                    ?: return failed("bad_url", "That is not a link.")
                if (scheme !in URL_SCHEMES) return failed("bad_url", "I only open web, mail, map, call and text links.")
                if (device.openUrl(url)) ActResult(true) else failed("open_failed", "I couldn't open that link.")
            }
            "open_settings" -> {
                val page = a.page.orEmpty()
                if (page !in data.settingsPages) return failed("no_page", "Pages: ${data.settingsPages.joinToString(", ")}.")
                if (device.openSettings(page)) ActResult(true) else failed("open_failed", "I couldn't open that settings page.")
            }
            "type" -> answer(screen.insertText(if (a.id != null) gen else null, a.id, a.text.orEmpty()), typed = true)
            "click" -> answer(screen.act(gen, id(), ElementOp.PRESS))
            "long_press" -> answer(screen.act(gen, id(), ElementOp.LONG_PRESS))
            "set_value" -> answer(screen.act(gen, id(), ElementOp.SET_VALUE, a.text), typed = true)
            "focus" -> answer(screen.act(gen, id(), ElementOp.FOCUS))
            "toggle" -> {
                val r = screen.act(gen, id(), ElementOp.TOGGLE, if (a.on == true) "on" else "off")
                val answered = answer(r)
                // Pressed once and not seen to change: said so, and never pressed again (a second press would turn it back).
                if (answered.ok && r.verified == false) ActResult(true, note = "pressed, not confirmed") else answered
            }
            "pick" -> answer(screen.act(gen, id(), ElementOp.PICK, a.option))
            "scroll" -> answer(screen.scroll(a.dir.orEmpty(), if (a.id != null) gen else null, a.id))
            "click_at" -> {
                val shot = last ?: return noShot()
                val kind = when { a.right == true -> GestureKind.LONG_PRESS; a.double == true -> GestureKind.DOUBLE_TAP; else -> GestureKind.TAP }
                answer(screen.gesture(kind, shot.toScreen(a.x!!.toDouble(), a.y!!.toDouble())))
            }
            "swipe" -> {
                val shot = last ?: return noShot()
                answer(screen.gesture(GestureKind.SWIPE, shot.toScreen(a.from!!.x.toDouble(), a.from.y.toDouble()), shot.toScreen(a.to!!.x.toDouble(), a.to.y.toDouble())))
            }
            "zoom" -> {
                val shot = last ?: return noShot()
                // A zoom is cut from a picture taken now, at the screen's own size (the one the AI saw was shrunk to 1280 px and may be old),
                // and made bigger to ZOOM_EDGE, so that small print can be read.
                val fresh = when (val r = screen.screenshot(Int.MAX_VALUE)) {
                    is ShotResult.Picture -> r.shot
                    is ShotResult.None -> return failed("zoom_failed", r.message)
                }
                val corner = shot.toScreen(a.x!!.toDouble(), a.y!!.toDouble())
                val wide = a.w!! * shot.pointsPerPixel // the part's size in screen pixels
                val high = a.h!! * shot.pointsPerPixel
                val k = fresh.pointsPerPixel
                val cut = withContext(Dispatchers.Default) {
                    device.crop(
                        fresh.image, ((corner.x - fresh.origin.x) / k).roundToInt(), ((corner.y - fresh.origin.y) / k).roundToInt(),
                        (wide / k).roundToInt(), (high / k).roundToInt(), ZOOM_EDGE,
                    )
                } ?: return failed("zoom_failed", "I couldn't zoom there.")
                // The zoomed picture's own map: where its corner is on the screen, and screen pixels per its pixel.
                zoomed = Shot(cut.image, cut.width, cut.height, corner, wide / cut.width) to now()
                ActResult(true)
            }
            "back", "home", "recents", "notifications_shade", "quick_settings" -> {
                val g = GlobalAction.of(a.type) ?: return failed("bad_action", "The phone cannot do ${a.type}.")
                if (screen.global(g)) ActResult(true) else failed("global_failed", "The phone did not do that.")
            }
            "wait" -> { sleep((a.ms ?: 0).toLong().coerceIn(0L, WAIT_MAX_MS)); ActResult(true) }
            else -> failed("bad_action", "The phone cannot do ${a.type}.")
        }
    }

    private companion object {
        val OPENS = setOf("open_app", "open_url", "open_settings")
        val PRESSES = setOf("click", "long_press", "toggle", "pick", "click_at")
        const val SECURE_BOX = "A password box is in use, so I did not take a picture. I can still read the rest of the screen."
    }
}
