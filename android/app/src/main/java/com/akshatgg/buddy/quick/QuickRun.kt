package com.akshatgg.buddy.quick

import android.app.SearchManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import com.akshatgg.buddy.apps.AppOpening
import com.akshatgg.buddy.apps.Opened
import java.time.ZonedDateTime

/** What an instant command came to: a line for the chat's events (✅ …), something Buddy says, or "not mine: the AI takes it". */
sealed interface QuickResult {
    /** Done: one event line for each thing that was done. */
    data class Done(val lines: List<String>) : QuickResult
    /** Buddy says this in the chat (a question to answer, or why it could not): never goes to the AI. */
    data class Say(val line: String, val done: List<String> = emptyList()) : QuickResult
    data object Pass : QuickResult
}

/** The instant commands, run without the AI. The panel asks it first, with the words as they were said. */
interface QuickRunning {
    suspend fun run(text: String): QuickResult

    /** A message that was not tried as an instant command (it has a selection): "again" no longer means the last act. */
    fun forget() {}
}

/** What the phone's own hands do for an instant command (the real ones in [PhoneQuickDevice]; a test passes a fake). Each says whether it worked. */
interface QuickDevice {
    /** `url` in the app named by `pkg` when it is installed, else in whatever opens it (the browser). */
    fun view(url: String, pkg: String? = null): Boolean
    fun installed(pkg: String): Boolean
    /** Google search: the phone's own search, else the page in the browser. */
    fun webSearch(query: String, url: String): Boolean
    /** `change`: up, down, mute, unmute, or set with `level` (0 to 100), on the media stream, with the system's volume bar showing. */
    fun volume(change: String, level: Int?): Boolean
    /** `change`: play, pause, next or previous, as the headset's media keys do. */
    fun mediaKey(change: String): Boolean
}

private const val AGAIN_MS = QuickParse.AGAIN_MS // "again" within this long of the last volume or media act
private const val YOUTUBE_PKG = "com.google.android.youtube"
private const val SPOTIFY_PKG = "com.spotify.music"

/** The browsers the phone can open a site in by name (Safari, Arc and Vivaldi have no Android app here: the normal path). */
private val BROWSER_PKGS = mapOf(
    "Google Chrome" to "com.android.chrome", "Firefox" to "org.mozilla.firefox", "Brave Browser" to "com.brave.browser",
    "Microsoft Edge" to "com.microsoft.emmx", "Opera" to "com.opera.browser",
)

private val MEDIA_EVENTS = mapOf("pause" to "✅ Paused", "play" to "✅ Playing", "next" to "✅ Next song", "previous" to "✅ Previous song")

private fun volumeEvent(c: Quick.Volume) = when (c.change) {
    "up" -> "✅ Volume up"
    "down" -> "✅ Volume down"
    "mute" -> "✅ Muted"
    "unmute" -> "✅ Unmuted"
    else -> "✅ Volume set to ${c.level}"
}

/**
 * The phone's side of src/main/quick.js: the words go through the shared parser (QuickParse), and what it can do on a phone is
 * done at once: open an app (Apps.kt, which asks "which one" for two to four near matches) or a site, search YouTube,
 * Spotify or Google, volume, media keys and "again" for those, and the time, the date and the day from the phone's clock. Everything else (keys, scrolling, typing, clicking, quitting
 * an app, a named browser, calls and messages, and every sentence that is not a plain command) is [QuickResult.Pass]: the
 * AI takes it, as before. A chain of plain commands ("open instagram and open youtube") is run in order.
 */
class QuickRunner(
    private val device: QuickDevice,
    private val apps: AppOpening,
    private val names: () -> List<String> = { emptyList() },
    private val now: () -> Long = SystemClock::elapsedRealtime,
    /** The wall clock for "what time is it": the phone's own time zone (a test passes a fixed one). */
    private val wallClock: () -> ZonedDateTime = { ZonedDateTime.now() },
) : QuickRunning {
    private class Last(val cmd: Quick, val at: Long)

    private var last: Last? = null // the last volume or media act that worked, in memory only

    override fun forget() { last = null }

    override suspend fun run(text: String): QuickResult {
        val result = tryText(text)
        if (result == QuickResult.Pass) last = null // something that was not instant: "again" no longer means the last act
        return result
    }

    private suspend fun tryText(text: String): QuickResult {
        val cmds = QuickParse.parseCommands(text, names()) ?: return QuickResult.Pass
        if (cmds.size == 1) return runOne(cmds[0])
        // A chain of asks runs only when the phone can run every part; else the whole request is the AI's.
        if (!cmds.all { canChain(it) }) return QuickResult.Pass
        val lines = ArrayList<String>()
        for (cmd in cmds) {
            when (val r = runOne(cmd)) {
                is QuickResult.Done -> lines += r.lines
                is QuickResult.Say -> return QuickResult.Say(r.line, lines + r.done)
                QuickResult.Pass -> return if (lines.isEmpty()) QuickResult.Pass else QuickResult.Say("I couldn't do the rest of that.", lines)
            }
        }
        return QuickResult.Done(lines)
    }

    /** What the phone can do inside a chain: not a quit, and not a search in a named browser. */
    private fun canChain(cmd: Quick) = cmd !is Quick.Quit && !(cmd is Quick.Search && cmd.browser != null)

    private suspend fun runOne(cmd: Quick): QuickResult {
        val result = when (cmd) {
            is Quick.Again -> return again(cmd)
            // The time, the date or the day: said and shown as an answer (the same words as the Mac), not an act: nothing to repeat.
            is Quick.Now -> QuickResult.Say(QuickParse.nowAnswer(cmd.what, wallClock()))
            is Quick.Ui, is Quick.Quit -> QuickResult.Pass // the phone has no hands for the screen in front yet
            is Quick.Open -> open(cmd)
            is Quick.Search -> search(cmd)
            is Quick.Volume -> volume(cmd)
            is Quick.Media -> media(cmd)
        }
        last = if (result is QuickResult.Done && (cmd is Quick.Volume || cmd is Quick.Media)) Last(cmd, now()) else null
        return result
    }

    /** "again" within 15 s of the last volume or media act. Nothing to repeat, or "a little more": the AI takes it. */
    private fun again(cmd: Quick.Again): QuickResult {
        val prev = last
        if (cmd.half || prev == null || now() - prev.at > AGAIN_MS) return QuickResult.Pass
        val result = when (val c = prev.cmd) {
            is Quick.Volume -> volume(c)
            is Quick.Media -> media(c)
            else -> QuickResult.Pass
        }
        last = if (result is QuickResult.Done) Last(prev.cmd, now()) else null
        return result
    }

    private fun volume(c: Quick.Volume): QuickResult =
        if (device.volume(c.change, c.level)) QuickResult.Done(listOf(volumeEvent(c))) else QuickResult.Say("I couldn't do that.")

    private fun media(c: Quick.Media): QuickResult =
        if (device.mediaKey(c.change)) QuickResult.Done(listOf(MEDIA_EVENTS.getValue(c.change))) else QuickResult.Say("I couldn't do that.")

    private suspend fun open(c: Quick.Open): QuickResult {
        val site = QuickParse.siteFor(c.target)
        if (site != null) {
            val browserPkg = c.browser?.let { BROWSER_PKGS[it] }
            if (browserPkg != null && device.installed(browserPkg) && device.view(site.url, browserPkg)) return QuickResult.Done(listOf("✅ Opened ${site.name} in ${c.browser}"))
            // A site that is an app too (WhatsApp, Spotify, Notion ...) opens the installed app first; any other site is its address,
            // which the phone hands to an installed app that handles it (YouTube, Instagram ...) or else the browser.
            if (site.app != null) {
                val app = apps.open(site.app)
                if (app is Opened.Done) return QuickResult.Done(listOf("✅ Opened ${app.label}"))
            }
            return if (device.view(site.url)) QuickResult.Done(listOf("✅ Opened ${site.name}")) else QuickResult.Say("I couldn't open ${site.name}.")
        }
        return when (val opened = apps.open(c.target)) {
            is Opened.Done -> QuickResult.Done(listOf("✅ Opened ${opened.label}"))
            is Opened.Say -> when {
                // Not an app of that name at all: "kesariya chalao" is a song; any other open is for the AI to word.
                opened.none -> if (c.orPlay) search(Quick.Search("youtube", c.target, true)) else QuickResult.Pass
                else -> if (c.orPlay) QuickResult.Pass else QuickResult.Say(opened.line)
            }
        }
    }

    private fun search(c: Quick.Search): QuickResult {
        if (c.browser != null) return QuickResult.Pass // a named browser is not the phone's way (yet)
        val query = c.query
        return when (c.where) {
            "youtube" ->
                if (device.view(QuickParse.searchUrl("youtube", query), YOUTUBE_PKG)) QuickResult.Done(listOf("✅ Searched YouTube for $query"))
                else QuickResult.Say("I couldn't open YouTube.")
            "spotify" -> {
                val ok = if (device.installed(SPOTIFY_PKG)) device.view("spotify:search:${encode(query)}", SPOTIFY_PKG) else device.view(QuickParse.searchUrl("spotify", query))
                if (ok) QuickResult.Done(listOf("✅ Searched Spotify for $query")) else QuickResult.Say("I couldn't open Spotify.")
            }
            else ->
                if (device.webSearch(query, QuickParse.searchUrl("google", query))) QuickResult.Done(listOf("✅ Searched Google for $query"))
                else QuickResult.Say("I couldn't open Google.")
        }
    }

    private fun encode(query: String) = QuickParse.searchUrl("google", query).substringAfter("?q=")
}

/** The phone's own hands: intents, AudioManager and the media keys. Nothing here asks for a permission. */
class PhoneQuickDevice(private val context: Context) : QuickDevice {
    private val audio get() = context.getSystemService(AudioManager::class.java)

    private fun start(intent: Intent): Boolean = try {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (e: ActivityNotFoundException) {
        false
    } catch (e: SecurityException) {
        false
    }

    override fun installed(pkg: String): Boolean = try {
        if (Build.VERSION.SDK_INT >= 33) context.packageManager.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
        else @Suppress("DEPRECATION") context.packageManager.getPackageInfo(pkg, 0)
        true
    } catch (e: PackageManager.NameNotFoundException) {
        false
    }

    override fun view(url: String, pkg: String?): Boolean {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        if (pkg != null && installed(pkg) && start(Intent(intent).setPackage(pkg))) return true
        return start(intent)
    }

    override fun webSearch(query: String, url: String): Boolean =
        start(Intent(Intent.ACTION_WEB_SEARCH).putExtra(SearchManager.QUERY, query)) || start(Intent(Intent.ACTION_VIEW, Uri.parse(url)))

    override fun volume(change: String, level: Int?): Boolean = try {
        val stream = AudioManager.STREAM_MUSIC
        val flag = AudioManager.FLAG_SHOW_UI
        when (change) {
            "up" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_RAISE, flag)
            "down" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_LOWER, flag)
            "mute" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_MUTE, flag)
            "unmute" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, flag)
            else -> audio.setStreamVolume(stream, volumeIndex(level ?: 0, audio.getStreamMaxVolume(stream)), flag)
        }
        true
    } catch (e: SecurityException) {
        false // Do Not Disturb can refuse a volume change
    }

    override fun mediaKey(change: String): Boolean {
        val code = when (change) {
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            else -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
        }
        return try {
            audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
            audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
            true
        } catch (e: Exception) {
            false
        }
    }
}

/** A volume said as a percent, as the stream's own step (0 to `max`). */
internal fun volumeIndex(percent: Int, max: Int): Int = Math.round(percent.coerceIn(0, 100) / 100.0 * max).toInt().coerceIn(0, max)
