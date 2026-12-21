package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.MemoryKeyValue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class InstinctHubTest {
    private val sms = "com.google.android.apps.messaging"
    private val t0 = 1_000_000L

    private class FakeSender(var next: InstinctSent = InstinctSent.Done(quiet = true)) : InstinctSending {
        val sent = mutableListOf<Pair<String, ReplyHandle?>>()
        var during: (() -> Unit)? = null
        override suspend fun send(text: String, reply: ReplyHandle?, aside: suspend () -> Unit): InstinctSent {
            sent += text to reply
            during?.invoke()
            return next
        }
    }

    private class FakeReply(override val key: String = "0|com.google.android.apps.messaging|1", override val app: String = "com.google.android.apps.messaging") : ReplyHandle {
        override fun send(text: String) = true
    }

    private class FakeChat(override var onScreen: Boolean = false) : InstinctListener {
        val said = mutableListOf<Pair<String, Boolean>>()
        val mine = mutableListOf<String>()
        override fun instinctSaid(text: String, aloud: Boolean) { said += text to aloud }
        override fun instinctMine(text: String) { mine += text }
    }

    private val settings = AppSettings(MemoryKeyValue()).also { it.buddyOn = true }
    private val sender = FakeSender()
    private val alone = mutableListOf<Pair<String, Boolean>>()
    private var notifs = true
    private var defaultSms: String? = sms

    private fun TestScope.hub() = InstinctHub(
        scope = backgroundScope, sender = sender, settings = settings, notifsOn = { notifs }, defaultSms = { defaultSms },
        alone = { line, aloud -> alone += line to aloud }, now = { t0 + testScheduler.currentTime },
    )

    private fun post(vararg m: PostMessage, title: String = "Instinct", pkg: String = sms, key: String = "0|$sms|1") =
        InstinctPost(key, pkg, "Messages", title, false, emptyList(), m.toList())

    private fun TestScope.said(text: String, after: Long = 0) = PostMessage(text, t0 + testScheduler.currentTime + after, mine = false)
    private fun TestScope.mine(text: String) = PostMessage(text, t0 + testScheduler.currentTime, mine = true)

    @Test fun askStartsWorkingAndAQuietSendSaysSent() = runTest {
        val hub = hub()
        val chat = FakeChat()
        assertFalse(hub.working.value)
        val r = hub.ask("Book a table", chat, spoken = false) {}
        assertEquals(InstinctAsked.Sent(quiet = true, reading = true), r)
        assertTrue(hub.working.value)
        assertEquals(listOf(InstinctLine(true, "Book a table", t0)), hub.recent())
    }

    @Test fun anOnItReplyKeepsWorkingTheAnswerEndsIt() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("On it.")), null)
        assertTrue("an acknowledgement is not the answer", hub.working.value)
        hub.posted(post(said("On it."), said("Booked for 8pm.", after = 1)), null)
        assertFalse(hub.working.value)
        assertEquals(listOf("On it." to false, "Booked for 8pm." to false), chat.said)
    }

    @Test fun answersGoToTheChatOnScreenElseTheAskerElseTheBubble() = runTest {
        val hub = hub()
        val panel = FakeChat(onScreen = true)
        val handsFree = FakeChat(onScreen = false)
        hub.attach(panel); hub.attach(handsFree)
        hub.ask("one", handsFree, spoken = false) {}
        hub.posted(post(said("first")), null)
        assertEquals(listOf("first" to false), panel.said)
        assertTrue(handsFree.said.isEmpty())

        panel.onScreen = false
        hub.posted(post(said("first"), said("second", after = 1)), null)
        assertEquals("the asker, when no chat is on screen", listOf("second" to false), handsFree.said)

        hub.detach(handsFree)
        hub.posted(post(said("first"), said("second", after = 1), said("third", after = 2)), null)
        assertEquals("nobody to take it: the bubble", listOf("Instinct: third" to false), alone)
        assertEquals(1, panel.said.size)
    }

    @Test fun anAnswerIsSaidAloudOnlyWhenTheRequestWasSpoken() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("typed", chat, spoken = false) {}
        hub.posted(post(said("typed answer")), null)
        hub.ask("said", chat, spoken = true) {}
        hub.posted(post(said("typed answer"), said("spoken answer", after = 1)), null)
        assertEquals(listOf("typed answer" to false, "spoken answer" to true), chat.said)
    }

    @Test fun buddysOwnSendEchoedInTheNotificationIsNotShownTwice() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(mine("Book a table ")), null) // the app's echo (a trailing space is not a difference)
        assertTrue(chat.mine.isEmpty())
        assertEquals(1, hub.recent().size)
    }

    @Test fun anEchoThatComesBeforeTheSendReturnsIsNotShownEither() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        sender.during = { hub.posted(post(mine("Book a table")), null) }
        hub.ask("Book a table", chat, spoken = false) {}
        assertTrue(chat.mine.isEmpty())
        assertEquals(1, hub.recent().size)
    }

    @Test fun aReplyFromTheShadeIsShownAsTheirsAndStartsWorking() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("Booked.")), null)
        assertFalse(hub.working.value)
        hub.posted(post(said("Booked."), mine("Make it 9pm")), null)
        assertEquals(listOf("Make it 9pm"), chat.mine)
        assertTrue(hub.working.value)
        assertEquals(listOf(true, false, true), hub.recent().map { it.fromYou })
    }

    @Test fun messagesOutsideTheWatchAreNeverShownNorShownLater() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.posted(post(said("hello from before")), null) // nothing asked: not watching
        assertTrue(chat.said.isEmpty() && alone.isEmpty())
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("hello from before"), said("Booked.", after = 1)), null)
        assertEquals("the old message is not given when the watch starts", listOf("Booked." to false), chat.said)
    }

    @Test fun historyOlderThanTheWatchIsNotGiven() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(PostMessage("an hour ago", t0 - 3_600_000, mine = false), said("now")), null)
        assertEquals(listOf("now" to false), chat.said)
    }

    @Test fun theWatchEndsTenMinutesAfterTheLastMessage() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        advanceTimeBy(9 * 60_000L); runCurrent()
        val note = said("On it.")
        hub.posted(post(note), null) // restarts the ten minutes
        advanceTimeBy(9 * 60_000L); runCurrent()
        val more = said("still here")
        hub.posted(post(note, more), null)
        assertEquals(listOf("On it." to false, "still here" to false), chat.said)
        advanceTimeBy(10 * 60_000L + 1); runCurrent()
        assertFalse(hub.working.value)
        hub.posted(post(note, more, said("late")), null)
        assertEquals(2, chat.said.size)
    }

    // ---- working never lingers ----

    @Test fun workingEndsByItselfThreeMinutesAfterTheSend() = runTest {
        val hub = hub()
        hub.ask("Book a table", FakeChat(), spoken = false) {}
        advanceTimeBy(InstinctHub.WORKING_MAX_MS - 1_000); runCurrent()
        assertTrue(hub.working.value)
        advanceTimeBy(1_001); runCurrent()
        assertFalse("no answer and no note for three minutes", hub.working.value)
        assertEquals("the watch is still on, as its own ten minutes", 1, hub.recent().size)
    }

    @Test fun anUnderWayNoteAndAPhoneMessageRestartTheThreeMinutes() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        advanceTimeBy(2 * 60_000L); runCurrent()
        hub.posted(post(said("On it. I'll pull the emails")), null)
        advanceTimeBy(2 * 60_000L); runCurrent()
        assertTrue("a progress note keeps it working and restarts the clock", hub.working.value)
        hub.posted(post(said("On it. I'll pull the emails"), mine("and the phone numbers too")), null)
        advanceTimeBy(2 * 60_000L); runCurrent()
        assertTrue("a message from the phone restarts it too", hub.working.value)
        advanceTimeBy(60_000L + 1); runCurrent()
        assertFalse(hub.working.value)
    }

    @Test fun aNoteWhileNotWorkingDoesNotStartTheClockOrWorking() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("Booked.")), null)
        assertFalse(hub.working.value)
        hub.posted(post(said("Booked."), said("Let me check one more thing", after = 1)), null)
        assertFalse("an under-way note does not turn working on by itself", hub.working.value)
    }

    @Test fun aShortClosingFromThePhoneDoesNotTurnWorkingOn() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("Booked.")), null)
        hub.posted(post(said("Booked."), mine("Thanks!")), null)
        assertFalse(hub.working.value)
        assertEquals("it is still shown", listOf("Thanks!"), chat.mine)
        hub.posted(post(said("Booked."), mine("Thanks!"), mine("make it 9pm")), null)
        assertTrue(hub.working.value)
    }

    @Test fun workingIsNeverTurnedOnWithNotificationAccessOff() = runTest {
        notifs = false
        val hub = hub()
        hub.ask("Book a table", FakeChat(), spoken = false) {}
        assertFalse(hub.working.value)
        sender.next = InstinctSent.Unsure
        hub.ask("again", FakeChat(), spoken = false) {}
        assertFalse(hub.working.value)
        notifs = true
        hub.ask("and again", FakeChat(), spoken = false) {}
        assertTrue(hub.working.value)
    }

    @Test fun stopDuringASendLeavesNothingOn() = runTest {
        val hub = hub()
        val chat = FakeChat()
        sender.during = { hub.stop() }
        hub.ask("Book a table", chat, spoken = false) {}
        assertFalse(hub.working.value)
        assertTrue(hub.recent().isEmpty())
        advanceTimeBy(60_000L); runCurrent()
        hub.posted(post(said("Booked.")), null)
        assertTrue("the watch is not left on", chat.said.isEmpty() && alone.isEmpty())
    }

    @Test fun aRemovedNotificationsReplyIsNoLongerUsed() = runTest {
        val hub = hub()
        val reply = FakeReply()
        hub.posted(post(said("hi")), reply)
        assertTrue(hub.ready.value)
        hub.ask("one", FakeChat(), spoken = false) {}
        assertSame(reply, sender.sent.last().second)
        hub.removed("some other key")
        assertTrue(hub.ready.value)
        hub.removed(reply.key)
        assertFalse(hub.ready.value)
        hub.ask("two", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun aCancelledReplyIsDropped() = runTest {
        val hub = hub()
        hub.posted(post(said("hi")), FakeReply())
        sender.next = InstinctSent.Done(quiet = false) // the reply was refused: the chat was opened instead
        hub.ask("one", FakeChat(), spoken = false) {}
        assertFalse(hub.ready.value)
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("two", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun anotherChatsNotificationIsIgnoredEntirely() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        val mine = FakeReply()
        hub.posted(post(said("hi")), mine)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(post(said("see you at 8", after = 1), title = "Mum", key = "0|$sms|2"), FakeReply("0|$sms|2"))
        hub.posted(post(said("Instinct Gym is open", after = 2), title = "Instinct Gym", key = "0|$sms|3"), FakeReply("0|$sms|3"))
        assertTrue(chat.said.isEmpty() && alone.isEmpty())
        assertEquals(1, hub.recent().size)
        hub.ask("two", chat, spoken = false) {}
        assertSame("the held reply is still Instinct's", mine, sender.sent.last().second)
    }

    @Test fun aFailedSendStopsWorkingAndEndsTheWatchItStarted() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        sender.next = InstinctSent.Failed("Telegram isn't on this phone.", "instinct_setup")
        val r = hub.ask("Book a table", chat, spoken = false) {}
        assertEquals(InstinctAsked.Failed("Telegram isn't on this phone.", "instinct_setup"), r)
        assertFalse(hub.working.value)
        assertTrue(hub.recent().isEmpty())
        hub.posted(post(said("stray")), null)
        assertTrue(chat.said.isEmpty())
    }

    @Test fun aFailedSendDuringAWatchLeavesTheWatchAlone() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("one", chat, spoken = false) {}
        sender.next = InstinctSent.Failed("no", null)
        hub.ask("two", chat, spoken = false) {}
        assertTrue(hub.working.value)
        assertEquals(1, hub.recent().size)
    }

    @Test fun readyKeepsTheWatchOnAndLeavesWorkingAlone() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        sender.next = InstinctSent.Ready("It's ready in Messages", "instinct_setup")
        assertEquals(InstinctAsked.Ready("It's ready in Messages", "instinct_setup"), hub.ask("Book a table", chat, spoken = false) {})
        assertFalse(hub.working.value)
        assertTrue(hub.recent().isEmpty())
        // the person presses Send in the chat: their message is found, and Instinct is at work
        hub.posted(post(mine("Book a table")), null)
        assertEquals(listOf("Book a table"), chat.mine)
        assertTrue(hub.working.value)
    }

    @Test fun anUnsureSendIsRecordedLikeASentOneAndSaysUnsure() = runTest {
        val hub = hub()
        sender.next = InstinctSent.Unsure
        assertEquals(InstinctAsked.Unsure, hub.ask("Book a table", FakeChat(), spoken = false) {})
        assertTrue(hub.working.value)
        assertEquals(1, hub.recent().size)
    }

    @Test fun notificationAccessOffSaysNotReading() = runTest {
        notifs = false
        val r = hub().ask("Book a table", FakeChat(), spoken = false) {}
        assertEquals(InstinctAsked.Sent(quiet = true, reading = false), r)
    }

    @Test fun buddyOffShowsNothing() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        settings.buddyOn = false
        hub.posted(post(said("Booked.")), null)
        assertTrue(chat.said.isEmpty() && alone.isEmpty())
        settings.buddyOn = true
        hub.posted(post(said("Booked."), said("later", after = 1)), null)
        assertEquals("what came while it was off is never shown later", listOf("later" to false), chat.said)
    }

    @Test fun stopEndsEverything() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.posted(post(said("hi")), FakeReply())
        hub.ask("Book a table", chat, spoken = true) {}
        hub.stop()
        assertFalse(hub.working.value)
        assertFalse(hub.ready.value)
        assertTrue(hub.recent().isEmpty())
        hub.posted(post(said("Booked.")), null)
        assertTrue(chat.said.isEmpty() && alone.isEmpty())
    }

    @Test fun recentHoldsTheQuestionAndItsAnswerWhileWatching() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("Booked.")), null)
        assertEquals(listOf(InstinctLine(true, "Book a table", t0), InstinctLine(false, "Booked.", t0)), hub.recent())
        advanceTimeBy(10 * 60_000L + 1); runCurrent()
        assertTrue(hub.recent().isEmpty())
    }

    @Test fun recentKeepsOnlyTheLastEight() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("q", chat, spoken = false) {}
        for (n in 1..12) hub.posted(post(*Array(n) { said("answer ${it + 1}", after = it.toLong()) }), null)
        assertEquals(InstinctHub.RECENT_MAX, hub.recent().size)
        assertEquals("answer 12", hub.recent().last().text)
    }

    @Test fun theShadeAtConnectIsHistoryButItsReplyIsUsable() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        val reply = FakeReply()
        hub.connected(listOf(post(said("old answer")) to reply))
        assertTrue(hub.ready.value)
        hub.ask("one", chat, spoken = false) {}
        assertSame(reply, sender.sent.last().second)
        hub.posted(post(said("old answer"), said("new", after = 1)), null)
        assertEquals("the shade's old message is not shown", listOf("new" to false), chat.said)
    }

    @Test fun disconnectedDropsTheReply() = runTest {
        val hub = hub()
        hub.posted(post(said("hi")), FakeReply())
        hub.disconnected()
        assertFalse(hub.ready.value)
    }

    @Test fun theReplyOfThePickedAppIsKept() = runTest {
        val hub = hub()
        settings.instinctApp = "telegram"
        val tg = FakeReply("0|org.telegram.messenger|1", "org.telegram.messenger")
        val other = FakeReply()
        hub.posted(post(said("hi"), pkg = "org.telegram.messenger", title = "Instinct", key = tg.key), tg)
        hub.posted(post(said("hello", after = 1)), other) // Messages' reply does not take the place of the picked app's
        hub.ask("one", FakeChat(), spoken = false) {}
        assertSame(tg, sender.sent.last().second)
    }

    @Test fun aReplyTakesThePlaceOfOneFromAnotherApp() = runTest {
        val hub = hub()
        val first = FakeReply()
        val next = FakeReply()
        hub.posted(post(said("hi")), first)
        hub.posted(post(said("hi"), said("again", after = 1)), next)
        hub.ask("one", FakeChat(), spoken = false) {}
        assertSame(next, sender.sent.last().second)
    }

    @Test fun theDefaultSmsAppsNotificationIsInstinctsToo() = runTest {
        val hub = hub()
        defaultSms = "com.android.messaging"
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(post(said("hello"), pkg = "com.android.messaging", title = "+1 628-304-8827"), null)
        assertEquals(listOf("hello" to false), chat.said)
    }

    @Test fun theTelegramNameFromSettingsIsInstinctsName() = runTest {
        val hub = hub()
        assertFalse(hub.isName("Instinct_Bot"))
        settings.instinctTelegram = "Instinct_Bot"
        assertTrue(hub.isName("Instinct_Bot"))
        assertTrue(hub.isName("Instinct"))
        assertFalse(hub.isName("Mum"))
    }

    @Test fun theModeIsKeptInSettingsAndTheButtonIsOfferedAfterAnAppIsPickedOrWhileOn() = runTest {
        val hub = hub()
        assertFalse(hub.offered)
        settings.instinctApp = "telegram"
        assertTrue(hub.offered)
        settings.instinctApp = ""
        hub.setMode(true)
        assertTrue(hub.modeOn && hub.offered && settings.instinctMode)
        hub.setMode(false)
        assertFalse(hub.modeOn || hub.offered)
    }

    @Test fun anAnswerFromTheShadeIsNeverSaidAloud() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("spoken ask", chat, spoken = true) {}
        hub.posted(post(mine("typed in the shade")), null)
        hub.posted(post(mine("typed in the shade"), said("answer", after = 1)), null)
        assertEquals(listOf("answer" to false), chat.said)
    }
}
