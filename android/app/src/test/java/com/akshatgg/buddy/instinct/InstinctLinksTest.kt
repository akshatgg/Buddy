package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Test

/** Settings' "Open chat": the picked app's chat with no text in it, and instinct.com when Buddy has no link to one. */
class InstinctLinksTest {
    @Test fun messagesAndNotPickedOpenTheChatWithTheNumberAndNoBody() {
        assertEquals(InstinctOpen.Sms("smsto:+16283048827"), InstinctLinks.chat(InstinctApp.MESSAGES, ""))
        assertEquals(InstinctOpen.Sms("smsto:+16283048827"), InstinctLinks.chat(null, "whoever"))
    }

    @Test fun telegramOpensItsChatByUsernameAndNeverFillsABox() {
        assertEquals(InstinctOpen.Telegram("tg://resolve?domain=Instinct_Bot", "Instinct_Bot"), InstinctLinks.chat(InstinctApp.TELEGRAM, "@Instinct_Bot"))
        assertEquals(InstinctOpen.Telegram("tg://resolve?domain=Instinct_Bot", "Instinct_Bot"), InstinctLinks.chat(InstinctApp.TELEGRAM, "https://t.me/Instinct_Bot"))
    }

    @Test fun anAppWithNoLinkOrNoUsernameOpensTheWebsite() {
        val web = InstinctOpen.Web("https://instinct.com/")
        assertEquals(web, InstinctLinks.chat(InstinctApp.TELEGRAM, ""))
        assertEquals(web, InstinctLinks.chat(InstinctApp.TELEGRAM, "no"))
        assertEquals(web, InstinctLinks.chat(InstinctApp.SIGNAL, "Instinct_Bot"))
        assertEquals(web, InstinctLinks.chat(InstinctApp.APP, ""))
    }
}
