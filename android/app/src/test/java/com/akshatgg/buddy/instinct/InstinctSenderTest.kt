package com.akshatgg.buddy.instinct

import android.content.ActivityNotFoundException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InstinctSenderTest {
    private class FakeApps(var sms: String? = "com.google.android.apps.messaging", var tg: String? = "org.telegram.messenger") : InstinctApps {
        val opened = mutableListOf<String>()
        var noApp = false // the open finds no app to open the link
        override fun defaultSms() = sms
        override fun telegram() = tg
        override fun openSms(pkg: String, text: String) {
            if (noApp) throw ActivityNotFoundException("none")
            opened += "sms $pkg: $text"
        }
        override fun openTelegram(pkg: String, username: String, text: String) {
            if (noApp) throw ActivityNotFoundException("none")
            opened += "tg $pkg @$username: $text"
        }
    }

    /**
     * The chat on screen as Buddy reads it, one read after another (the last one stays). A press that works empties the
     * box, unless `takes` is false (the app kept the text); `fails` is thrown at the press.
     */
    private class FakeScreen(
        var on: Boolean = true,
        var chats: MutableList<InstinctChat?> = mutableListOf(InstinctChat(true, "Book a table")),
        var press: Boolean = true,
        var takes: Boolean = true,
        var fails: Exception? = null,
    ) : InstinctScreen {
        val pressed = mutableListOf<String>()
        val log = mutableListOf<String>()
        var leaves = 0
        override fun on() = on
        override suspend fun chat(app: String): InstinctChat? {
            log += "read"
            return if (chats.size > 1) chats.removeAt(0) else chats.firstOrNull()
        }
        override suspend fun pressSend(app: String, text: String): Boolean {
            pressed += "$app: $text"
            fails?.let { throw it }
            if (press && takes) chats = mutableListOf(InstinctChat(true, ""))
            return press
        }
        override suspend fun leave() { leaves++; log += "home" }
    }

    private class FakeReply(
        val result: Boolean = true, val throws: RuntimeException? = null, override val app: String = "com.google.android.apps.messaging",
    ) : ReplyHandle {
        override val key = "0|com.google.android.apps.messaging|1"
        val sent = mutableListOf<String>()
        override fun send(text: String): Boolean {
            throws?.let { throw it }
            sent += text
            return result
        }
    }

    private val text = "Book a table"
    private val aside = mutableListOf<String>()
    private var choice = InstinctChoice(InstinctApp.MESSAGES, "")

    private fun sender(apps: InstinctApps, screen: FakeScreen = FakeScreen()) =
        InstinctSender(apps, screen, { choice }, wait = { screen.log += "wait" })

    private suspend fun InstinctSender.go(reply: ReplyHandle? = null) = send(text, reply) { aside += "aside" }

    @Test fun aHeldReplySendsQuietlyAndOpensNothing() = runTest {
        val apps = FakeApps()
        val reply = FakeReply()
        val screen = FakeScreen()
        assertEquals(InstinctSent.Done(quiet = true), sender(apps, screen).go(reply))
        assertEquals(listOf(text), reply.sent)
        assertTrue(apps.opened.isEmpty() && aside.isEmpty() && screen.pressed.isEmpty() && screen.leaves == 0)
    }

    @Test fun aCancelledReplyFallsBackToOpeningTheChat() = runTest {
        for (reply in listOf(FakeReply(result = false), FakeReply(throws = SecurityException("refused")))) {
            val apps = FakeApps()
            val screen = FakeScreen()
            assertEquals(InstinctSent.Done(quiet = false), sender(apps, screen).go(reply))
            assertEquals(listOf("sms com.google.android.apps.messaging: $text"), apps.opened)
            assertEquals(1, screen.pressed.size)
        }
    }

    @Test fun messagesOpensTheDefaultSmsAppWithTheTextThenPressesSendAndGoesHome() = runTest {
        val apps = FakeApps(sms = "com.samsung.android.messaging")
        val screen = FakeScreen()
        assertEquals(InstinctSent.Done(quiet = false), sender(apps, screen).go())
        assertEquals(listOf("sms com.samsung.android.messaging: $text"), apps.opened)
        assertEquals(listOf("aside"), aside)
        assertEquals(listOf("com.samsung.android.messaging: $text"), screen.pressed)
        assertEquals("never looks before the first wait, and goes home last", listOf("wait", "read", "wait", "read", "home"), screen.log)
        assertEquals(1, screen.leaves)
    }

    @Test fun telegramOpensTheUsernamesChat() = runTest {
        choice = InstinctChoice(InstinctApp.TELEGRAM, "@Instinct_Bot")
        val apps = FakeApps(tg = "org.telegram.messenger.web")
        val screen = FakeScreen()
        assertEquals(InstinctSent.Done(quiet = false), sender(apps, screen).go())
        assertEquals(listOf("tg org.telegram.messenger.web @Instinct_Bot: $text"), apps.opened)
        assertEquals(listOf("org.telegram.messenger.web: $text"), screen.pressed)
    }

    @Test fun notPickedYetLeavesItReadyAndPressesNothing() = runTest {
        choice = InstinctChoice(null, "")
        val apps = FakeApps()
        val screen = FakeScreen()
        assertEquals(InstinctSent.Ready(InstinctWords.NOT_PICKED, "instinct_setup"), sender(apps, screen).go())
        assertEquals(listOf("sms com.google.android.apps.messaging: $text"), apps.opened)
        assertEquals(listOf("aside"), aside)
        assertTrue(screen.pressed.isEmpty() && screen.log.isEmpty())
    }

    @Test fun accessibilityOffLeavesItReady() = runTest {
        val screen = FakeScreen(on = false)
        assertEquals(
            InstinctSent.Ready("It's ready in Messages. Turn on Buddy in Accessibility so I can press Send for you.", "no_accessibility"),
            sender(FakeApps(), screen).go(),
        )
        assertTrue(screen.pressed.isEmpty() && screen.log.isEmpty())
    }

    @Test fun aChatThatIsNotInstinctsIsNeverPressed() = runTest {
        // another chat opened, with the text in its box
        val other = FakeScreen(chats = mutableListOf(InstinctChat(false, text)))
        assertEquals(InstinctSent.Failed("That opened another chat, so I didn't send it.", null), sender(FakeApps(), other).go())
        assertTrue(other.pressed.isEmpty() && other.leaves == 0)
        // Instinct's chat, but the text did not get in
        val empty = FakeScreen(chats = mutableListOf(InstinctChat(true, "")))
        assertEquals(InstinctSent.Failed("Messages didn't put the message in, so I didn't send it.", null), sender(FakeApps(), empty).go())
        assertTrue(empty.pressed.isEmpty())
        // a different text is not the text
        val different = FakeScreen(chats = mutableListOf(InstinctChat(true, "Book a table for 4")))
        assertEquals(InstinctSent.Failed("Messages didn't put the message in, so I didn't send it.", null), sender(FakeApps(), different).go())
        assertTrue(different.pressed.isEmpty())
        // nothing readable at all
        val nothing = FakeScreen(chats = mutableListOf(null))
        assertEquals(InstinctSent.Failed("Messages didn't open Instinct's chat, so I didn't send it.", null), sender(FakeApps(), nothing).go())
        assertEquals("it waited 8 s in steps of 250 ms", 32, nothing.log.count { it == "wait" })
        // another chat, without the text
        val unrelated = FakeScreen(chats = mutableListOf(InstinctChat(false, "hi")))
        assertEquals(InstinctSent.Failed("Messages didn't open Instinct's chat, so I didn't send it.", null), sender(FakeApps(), unrelated).go())
    }

    @Test fun theChatSwitchingInAfterAWhileIsWaitedFor() = runTest {
        val screen = FakeScreen(chats = mutableListOf(InstinctChat(false, "old draft"), InstinctChat(true, ""), InstinctChat(true, text)))
        assertEquals(InstinctSent.Done(quiet = false), sender(FakeApps(), screen).go())
        assertEquals(1, screen.pressed.size)
    }

    @Test fun sendIsPressedOnlyOnceEvenIfThePressThrows() = runTest {
        val screen = FakeScreen(fails = IllegalStateException("window gone"))
        assertEquals(InstinctSent.Unsure, sender(FakeApps(), screen).go())
        assertEquals(1, screen.pressed.size)
        assertEquals(1, screen.leaves)
    }

    @Test fun aSendButtonThatCouldNotBePressedLeavesItReady() = runTest {
        val screen = FakeScreen(press = false)
        assertEquals(InstinctSent.Ready("I couldn't press Send. It's ready in Messages: press Send yourself.", null), sender(FakeApps(), screen).go())
        assertEquals(1, screen.pressed.size)
        assertEquals(0, screen.leaves)
    }

    @Test fun aBoxStillHoldingTheTextAfterThePressIsNotSent() = runTest {
        val screen = FakeScreen(takes = false)
        assertEquals(InstinctSent.Ready("I pressed Send, but it didn't go. Check Messages.", null), sender(FakeApps(), screen).go())
        assertEquals(1, screen.pressed.size)
        assertEquals("not at home: the text waits in the chat", 0, screen.leaves)
    }

    @Test fun noReadAfterThePressIsUnsureAndStillGoesHome() = runTest {
        val screen = FakeScreen(takes = false, chats = mutableListOf(InstinctChat(true, text), null))
        assertEquals(InstinctSent.Unsure, sender(FakeApps(), screen).go())
        assertEquals(1, screen.pressed.size)
        assertEquals(1, screen.leaves)
    }

    @Test fun instinctsAppSaysHowWithTheSettingsCode() = runTest {
        choice = InstinctChoice(InstinctApp.APP, "")
        val apps = FakeApps()
        assertEquals(
            InstinctSent.Failed("Open your Instinct chat in Instinct and send it one message. Once it answers, I can send through its notification.", "instinct_setup"),
            sender(apps).go(),
        )
        assertTrue(apps.opened.isEmpty() && aside.isEmpty())
    }

    @Test fun signalIsNeverSentToNotEvenThroughAHeldReply() = runTest {
        choice = InstinctChoice(InstinctApp.SIGNAL, "")
        val apps = FakeApps()
        val reply = FakeReply(app = "org.thoughtcrime.securesms")
        assertEquals(InstinctSent.Failed("I can't send to Signal. Pick Messages or Telegram in Settings → Instinct.", "instinct_setup"), sender(apps).go(reply))
        assertTrue(reply.sent.isEmpty() && apps.opened.isEmpty() && aside.isEmpty())
    }

    @Test fun instinctsAppSendsThroughItsHeldReply() = runTest {
        choice = InstinctChoice(InstinctApp.APP, "")
        assertEquals(InstinctSent.Done(quiet = true), sender(FakeApps()).go(FakeReply(app = "com.instinct.app")))
    }

    @Test fun aHeldReplyIsUsedOnlyWhenAnAppIsPickedAndTheReplyIsThatApps() = runTest {
        val reply = FakeReply() // Google Messages'
        // no app picked: a held reply is not used (the chat opens, with the text in the box for the person to send)
        choice = InstinctChoice(null, "")
        val apps = FakeApps()
        assertEquals(InstinctSent.Ready(InstinctWords.NOT_PICKED, "instinct_setup"), sender(apps).go(reply))
        assertTrue(reply.sent.isEmpty())
        assertEquals(listOf("sms com.google.android.apps.messaging: $text"), apps.opened)
        // Telegram picked, Messages' reply held: not used
        choice = InstinctChoice(InstinctApp.TELEGRAM, "instinct_bot")
        val tgApps = FakeApps()
        sender(tgApps).go(reply)
        assertTrue(reply.sent.isEmpty())
        assertEquals(listOf("tg org.telegram.messenger @instinct_bot: $text"), tgApps.opened)
        // Messages picked, Telegram's reply held: not used
        choice = InstinctChoice(InstinctApp.MESSAGES, "")
        val tgReply = FakeReply(app = "org.telegram.messenger")
        sender(FakeApps()).go(tgReply)
        assertTrue(tgReply.sent.isEmpty())
        // the picked app's own reply is used; so is the default SMS app's, whatever its package
        assertEquals(InstinctSent.Done(quiet = true), sender(FakeApps()).go(reply))
        val oem = FakeReply(app = "com.oem.sms")
        assertEquals(InstinctSent.Done(quiet = true), sender(FakeApps(sms = "com.oem.sms")).go(oem))
        val other = FakeReply(app = "com.oem.sms")
        sender(FakeApps(sms = "com.google.android.apps.messaging")).go(other)
        assertTrue("an app that is not the SMS app is not Messages", other.sent.isEmpty())
    }

    @Test fun noMessagesAppFails() = runTest {
        assertEquals(InstinctSent.Failed("I can't find your messages app.", "instinct_setup"), sender(FakeApps(sms = null)).go())
        val gone = FakeApps().apply { noApp = true }
        assertEquals(InstinctSent.Failed("I can't find your messages app.", "instinct_setup"), sender(gone).go())
        choice = InstinctChoice(InstinctApp.TELEGRAM, "instinct_bot")
        assertEquals(InstinctSent.Failed("Telegram isn't on this phone.", "instinct_setup"), sender(FakeApps(tg = null)).go())
        assertEquals(InstinctSent.Failed("Telegram isn't on this phone.", "instinct_setup"), sender(gone).go())
    }

    @Test fun telegramWithoutAUsernameSaysWhereToAddIt() = runTest {
        for (bad in listOf("", "  ", "abc", "has space", "ünicode_bot", "x".repeat(33))) {
            choice = InstinctChoice(InstinctApp.TELEGRAM, bad)
            val apps = FakeApps()
            assertEquals(InstinctSent.Failed("Add Instinct's Telegram username in Settings → Instinct.", "instinct_setup"), sender(apps).go())
            assertTrue(apps.opened.isEmpty())
        }
    }

    @Test fun telegramUsernameTakesAtAndLinksAndRefusesBadOnes() {
        assertEquals("instinct", telegramUsername("@instinct"))
        assertEquals("instinct", telegramUsername("t.me/instinct"))
        assertEquals("instinct", telegramUsername("https://t.me/instinct"))
        assertEquals("instinct", telegramUsername("http://www.t.me/instinct/"))
        assertEquals("instinct", telegramUsername("https://telegram.me/instinct?start=1"))
        assertEquals("Instinct_Bot", telegramUsername(" Instinct_Bot "))
        assertEquals("Instinct_Bot", telegramUsername("@Instinct_Bot"))
        assertEquals("a".repeat(32), telegramUsername("a".repeat(32)))
        assertNull(telegramUsername("a".repeat(33)))
        assertNull(telegramUsername("abcd"))
        assertNull(telegramUsername(""))
        assertNull(telegramUsername("@"))
        assertNull(telegramUsername("t.me/"))
        assertNull(telegramUsername("my instinct"))
        assertNull(telegramUsername("instinct.com"))
        assertNull(telegramUsername("@@instinct"))
        assertNull(telegramUsername("instinct-bot"))
    }

    @Test fun theChatLinksAreMadeTheWayTheAppsReadThem() {
        assertEquals("smsto:+16283048827", PhoneInstinctApps.smsLink())
        assertEquals("tg://resolve?domain=Instinct_Bot&text=Book%20a%20table", PhoneInstinctApps.telegramLink("Instinct_Bot", "Book a table"))
        assertEquals("%E0%A4%A8%E0%A4%AE%E0%A4%B8%E0%A5%8D%E0%A4%A4%E0%A5%87%20%26%20%2B%3D%23", PhoneInstinctApps.percent("नमस्ते & +=#"))
        assertEquals("a-b.c_d~e", PhoneInstinctApps.percent("a-b.c_d~e"))
        assertEquals("%0A", PhoneInstinctApps.percent("\n"))
        assertEquals("%F0%9F%98%80", PhoneInstinctApps.percent("😀"))
    }

    @Test fun anAppPickedByIdIsFoundAndAnUnknownOneIsNot() {
        assertEquals(InstinctApp.TELEGRAM, InstinctApp.of("telegram"))
        assertEquals(InstinctApp.APP, InstinctApp.of("app"))
        assertNull(InstinctApp.of(""))
        assertNull(InstinctApp.of(null))
        assertNull(InstinctApp.of("whatsapp"))
    }
}
