package com.akshatgg.buddy.instinct

import android.content.ActivityNotFoundException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Which app the person reaches Instinct in (Settings → Instinct): saved as its id; "" until they pick. */
enum class InstinctApp(val id: String, val label: String) {
    MESSAGES("messages", "Messages"), TELEGRAM("telegram", "Telegram"), SIGNAL("signal", "Signal"), APP("app", "Instinct");

    /**
     * Whether a held reply of app `pkg` is the picked app's, so that sending through it is sending where the person chose:
     * Messages' own apps and the default SMS app, or Telegram's. Signal has no sending. Instinct's own app has no package
     * Buddy knows ahead (the hub hands over only the reply of a post it matched by that app's label).
     */
    fun owns(pkg: String, defaultSms: String?): Boolean = when (this) {
        MESSAGES -> pkg == defaultSms || pkg in InstinctMatch.SMS_APPS
        TELEGRAM -> pkg in InstinctMatch.TELEGRAM_APPS
        SIGNAL -> false
        APP -> true
    }

    companion object {
        fun of(id: String?): InstinctApp? = entries.firstOrNull { it.id == id }
    }
}

/** What Settings says: the app (null: not picked yet, Messages is tried), and Instinct's Telegram username. */
data class InstinctChoice(val app: InstinctApp?, val telegram: String)

sealed interface InstinctSent {
    /** Sent. `quiet`: through Instinct's notification, nothing on screen moved. */
    data class Done(val quiet: Boolean) : InstinctSent

    /** Send was (maybe) pressed and Buddy cannot tell whether it went: never a second send. */
    data object Unsure : InstinctSent

    /** In Instinct's chat with the text in the box, for the person to send. */
    data class Ready(val line: String, val code: String?) : InstinctSent

    data class Failed(val line: String, val code: String?) : InstinctSent
}

/** The phone's apps Instinct is reached through. */
interface InstinctApps {
    fun defaultSms(): String?

    /** The Telegram app installed ("org.telegram.messenger", else ".web"), or null. */
    fun telegram(): String?

    /** Opens Instinct's chat in the SMS app `pkg` with `text` in the box. Throws ActivityNotFoundException. */
    fun openSms(pkg: String, text: String)

    /** Opens the chat of Telegram's `username` in `pkg` with `text` in the box. Throws ActivityNotFoundException. */
    fun openTelegram(pkg: String, username: String, text: String)
}

/** What Buddy's Accessibility service can do in the chat on screen. */
interface InstinctScreen {
    fun on(): Boolean
    suspend fun chat(app: String): InstinctChat?
    suspend fun pressSend(app: String, text: String): Boolean

    /** Home, so Instinct's answer comes as a notification (no app notifies about the chat on screen). */
    suspend fun leave()
}

fun interface InstinctSending {
    /**
     * Sends `text` to Instinct. `reply` is Instinct's notification's reply action while its notification is still in the
     * shade; `aside` steps Buddy's own panel out of the way before another app opens.
     */
    suspend fun send(text: String, reply: ReplyHandle?, aside: suspend () -> Unit): InstinctSent
}

private const val OPEN_WAIT_MS = 8_000L
private const val SENT_WAIT_MS = 1_500L
private const val STEP_MS = 250L
private const val SETUP = "instinct_setup"

/**
 * Sending to Instinct, three ways in order, each used only when the one before cannot be.
 *  1. Instinct's notification's reply action, while that notification is still in the shade: nothing on screen moves. Only when
 *     the person has picked an app in Settings and the reply is that app's (a reply of another app is never used).
 *  2. Its chat, opened with the text in the box (the SMS app, or Telegram). Only when the person has picked their app
 *     in Settings (so a paid SMS is never their surprise) and Accessibility is on, Buddy waits until the chat is
 *     Instinct's with exactly the text in its box, presses Send once, sees the box let go of the text, and goes Home.
 *     Else the text waits in the box for the person to press Send.
 *  3. A line saying what to do (Instinct's own app has no link to open a chat with text; Signal is never sent to: there is no
 *     way to open a given chat there, and a name can be copied).
 * Send is never pressed twice, and nothing is pressed when anything on screen is not as it should be.
 */
class InstinctSender(
    private val apps: InstinctApps,
    private val screen: InstinctScreen,
    private val choice: () -> InstinctChoice,
    private val wait: suspend (Long) -> Unit = { delay(it) },
) : InstinctSending {
    override suspend fun send(text: String, reply: ReplyHandle?, aside: suspend () -> Unit): InstinctSent {
        val picked = choice()
        if (picked.app == InstinctApp.SIGNAL) return InstinctSent.Failed(InstinctWords.NO_SIGNAL, SETUP)
        if (reply != null && picked.app?.owns(reply.app, apps.defaultSms()) == true && quietly(reply, text)) return InstinctSent.Done(quiet = true)
        val label = (picked.app ?: InstinctApp.MESSAGES).label
        val pkg: String
        val open: () -> Unit
        when (picked.app) {
            InstinctApp.TELEGRAM -> {
                pkg = apps.telegram() ?: return InstinctSent.Failed(InstinctWords.NO_TELEGRAM, SETUP)
                val name = telegramUsername(picked.telegram) ?: return InstinctSent.Failed(InstinctWords.NO_TELEGRAM_NAME, SETUP)
                open = { apps.openTelegram(pkg, name, text) }
            }
            InstinctApp.SIGNAL, InstinctApp.APP -> return InstinctSent.Failed(InstinctWords.sayHow(label), SETUP)
            InstinctApp.MESSAGES, null -> {
                pkg = apps.defaultSms() ?: return InstinctSent.Failed(InstinctWords.NO_MESSAGES, SETUP)
                open = { apps.openSms(pkg, text) }
            }
        }
        aside()
        try {
            open()
        } catch (e: ActivityNotFoundException) {
            return InstinctSent.Failed(if (picked.app == InstinctApp.TELEGRAM) InstinctWords.NO_TELEGRAM else InstinctWords.NO_MESSAGES, SETUP)
        }
        // Not picked yet: nothing is pressed, so no SMS the person did not choose is sent.
        if (picked.app == null) return InstinctSent.Ready(InstinctWords.NOT_PICKED, SETUP)
        if (!screen.on()) return InstinctSent.Ready(InstinctWords.turnOnAccessibility(label), "no_accessibility")
        return press(pkg, label, text)
    }

    /** The reply action. False when its app took it back (or Android refused it): the next way is tried. */
    private suspend fun quietly(reply: ReplyHandle, text: String): Boolean = try {
        withContext(Dispatchers.IO) { reply.send(text) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: RuntimeException) {
        false
    }

    /**
     * Waits until the chat is Instinct's with exactly `text` in its box (looking for the first time only after a step,
     * never at once, while the app may not have switched yet), presses Send, and sees the box let go of the text. Home
     * after it was sent, or may have been.
     */
    private suspend fun press(pkg: String, label: String, text: String): InstinctSent {
        var seen: InstinctChat? = null
        var waited = 0L
        while (waited < OPEN_WAIT_MS) {
            wait(STEP_MS)
            waited += STEP_MS
            val now = screen.chat(pkg) ?: continue
            seen = now
            if (!now.readyFor(text)) continue
            // Checked once more at the press, on the screen Send is found on.
            val pressed = try {
                screen.pressSend(pkg, text)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                return thenHome(InstinctSent.Unsure) // it may have been pressed: never a second send
            }
            if (!pressed) return InstinctSent.Ready(InstinctWords.couldntPress(label), null)
            return when (wentAfterPress(pkg, text)) {
                true -> thenHome(InstinctSent.Done(quiet = false))
                false -> InstinctSent.Ready(InstinctWords.didntGo(label), null)
                null -> thenHome(InstinctSent.Unsure)
            }
        }
        return InstinctSent.Failed(
            when {
                seen == null -> InstinctWords.didntOpen(label)
                !seen.isInstinct && InstinctChat(true, seen.box).readyFor(text) -> InstinctWords.OTHER_CHAT
                seen.isInstinct -> InstinctWords.didntPutIn(label)
                else -> InstinctWords.didntOpen(label)
            },
            null,
        )
    }

    /**
     * After the press: true once a read shows the box no longer holding the text (the app emptied it as the message went).
     * Still holding it after a moment and a half: false, the app did not send it and it waits there for the person. No
     * read at all in that time: null, Buddy cannot tell.
     */
    private suspend fun wentAfterPress(pkg: String, text: String): Boolean? {
        var held = false
        var waited = 0L
        while (waited < SENT_WAIT_MS) {
            wait(STEP_MS)
            waited += STEP_MS
            val now = screen.chat(pkg) ?: continue
            if (!now.readyFor(text)) return true
            held = true
        }
        return if (held) false else null
    }

    /** Home after a send that went, or may have: Instinct's answer then comes as a notification. */
    private suspend fun thenHome(result: InstinctSent): InstinctSent {
        try {
            screen.leave()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Home is only so that the answer is notified: the send's own result stands
        }
        return result
    }
}

private val USERNAME = Regex("[A-Za-z0-9_]{5,32}")

/** "@instinct", "t.me/instinct", " Instinct_Bot " → "Instinct_Bot"; null when it is not a Telegram username (5-32 of A-Z, a-z, 0-9, _). */
fun telegramUsername(input: String): String? {
    var s = input.trim()
    s = s.replace(Regex("^(?:https?://)?(?:www\\.)?(?:t\\.me|telegram\\.me|telegram\\.dog)/", RegexOption.IGNORE_CASE), "")
    s = s.substringBefore('?').substringBefore('/').substringBefore('#')
    s = s.removePrefix("@").trim()
    return s.takeIf { USERNAME.matches(it) }
}
