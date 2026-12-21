package com.akshatgg.buddy.instinct

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Telephony
import com.akshatgg.buddy.bubble.LookService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The phone's side of InstinctApps: opens Instinct's chat in the SMS app, or in Telegram, with the text in the box. It
 * only opens a chat: sending is InstinctSender's, through the notification's reply or the chat's own Send.
 */
class PhoneInstinctApps(private val context: Context) : InstinctApps {
    override fun defaultSms(): String? = Telephony.Sms.getDefaultSmsPackage(context)

    override fun telegram(): String? = TELEGRAM_APPS.firstOrNull(::installed)

    override fun openSms(pkg: String, text: String) {
        context.startActivity(
            Intent(Intent.ACTION_SENDTO, Uri.parse(smsLink()))
                .putExtra("sms_body", text)
                .setPackage(pkg)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    override fun openTelegram(pkg: String, username: String, text: String) {
        context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(telegramLink(username, text)))
                .setPackage(pkg)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    /**
     * Settings' "Open chat": the picked app's chat with nothing in its box (InstinctLinks), in the SMS app or in Telegram, else
     * Instinct's website. It only opens a chat and never sends. An app the phone does not have falls back to the website.
     */
    fun openChat(app: InstinctApp?, telegram: String) {
        val open = InstinctLinks.chat(app, telegram)
        val web = Intent(Intent.ACTION_VIEW, Uri.parse(InstinctLinks.WEB)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val intent = when (open) {
            is InstinctOpen.Sms -> Intent(Intent.ACTION_SENDTO, Uri.parse(open.uri)).also { i -> defaultSms()?.let { i.setPackage(it) } }
            is InstinctOpen.Telegram -> Intent(Intent.ACTION_VIEW, Uri.parse(open.uri)).also { i -> telegram()?.let { i.setPackage(it) } }
            is InstinctOpen.Web -> web
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            if (open !is InstinctOpen.Web) context.startActivity(web)
        }
    }

    /** Whether the app is on the phone (the manifest's <queries> let Buddy see these packages). */
    private fun installed(pkg: String): Boolean = try {
        if (Build.VERSION.SDK_INT >= 33) {
            context.packageManager.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION") context.packageManager.getApplicationInfo(pkg, 0)
        }
        true
    } catch (e: PackageManager.NameNotFoundException) {
        false
    }

    companion object {
        /** Telegram from Google Play, then the one downloaded from telegram.org. */
        val TELEGRAM_APPS = listOf("org.telegram.messenger", "org.telegram.messenger.web")

        /** Instinct's chat in an SMS app: smsto:+16283048827 (the text goes in the intent's sms_body). */
        fun smsLink(): String = "smsto:$INSTINCT_NUMBER"

        /**
         * Telegram's link to a chat with a draft in its box (core.telegram.org/api/links): tg://resolve?domain=<username>&text=<draft>,
         * the draft as UTF-8 with every character that is not a letter, a number or - . _ ~ as %XX (a space is %20, never +).
         */
        fun telegramChatLink(username: String): String = "tg://resolve?domain=${percent(username)}"

        fun telegramLink(username: String, text: String): String = "tg://resolve?domain=${percent(username)}&text=${percent(text)}"

        internal fun percent(text: String): String {
            val out = StringBuilder()
            for (b in text.toByteArray(Charsets.UTF_8)) {
                val c = b.toInt() and 0xFF
                val plain = c in 'A'.code..'Z'.code || c in 'a'.code..'z'.code || c in '0'.code..'9'.code || c == '-'.code || c == '.'.code || c == '_'.code || c == '~'.code
                if (plain) out.append(c.toChar()) else out.append('%').append("0123456789ABCDEF"[c shr 4]).append("0123456789ABCDEF"[c and 15])
            }
            return out.toString()
        }
    }
}

/**
 * The chat on screen through Buddy's Accessibility service (LookService), read off the main thread. `isName` is how a
 * chat's title is known as Instinct's (the hub's, which also knows the Telegram name the person saved); LookService
 * uses it from the moment this is made.
 */
class ServiceInstinctScreen(
    private val context: Context,
    isName: (String, String) -> Boolean = { title, app -> InstinctMatch.isNameIn(title, app, null) },
) : InstinctScreen {
    init {
        LookService.instinctNames = isName
    }

    override fun on() = LookService.isEnabled(context) && LookService.running != null
    override suspend fun chat(app: String) = withContext(Dispatchers.Default) { LookService.running?.instinctChat(app) }
    override suspend fun pressSend(app: String, text: String) =
        withContext(Dispatchers.Default) { LookService.running?.pressInstinctSend(app, text) == true }
    override suspend fun leave() {
        withContext(Dispatchers.Default) { LookService.running?.leaveApp() }
    }
}
