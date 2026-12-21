package com.akshatgg.buddy.instinct

/** Where Settings' "Open chat" goes: the SMS app's chat, Telegram's, or Instinct's website. */
sealed interface InstinctOpen {
    data class Sms(val uri: String) : InstinctOpen
    data class Telegram(val uri: String, val username: String) : InstinctOpen
    data class Web(val uri: String) : InstinctOpen
}

object InstinctLinks {
    const val WEB = "https://instinct.com/"

    /**
     * The picked app's chat with nothing in its box: Messages (or none picked yet) by Instinct's number, Telegram by the saved
     * username. Signal and Instinct's own app have no link to a chat, and Telegram without a username has none to open: the website.
     */
    fun chat(app: InstinctApp?, telegram: String): InstinctOpen = when (app) {
        InstinctApp.MESSAGES, null -> InstinctOpen.Sms(PhoneInstinctApps.smsLink())
        InstinctApp.TELEGRAM -> telegramUsername(telegram)?.let { InstinctOpen.Telegram(PhoneInstinctApps.telegramChatLink(it), it) } ?: InstinctOpen.Web(WEB)
        InstinctApp.SIGNAL, InstinctApp.APP -> InstinctOpen.Web(WEB)
    }
}
