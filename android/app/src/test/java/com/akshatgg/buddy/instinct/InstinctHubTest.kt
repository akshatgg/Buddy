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

    private class FakeReply(
        override val key: String = "0|com.google.android.apps.messaging|1",
        override val app: String = "com.google.android.apps.messaging",
        override val conversation: String = "",
        override val intent: Any? = null,
    ) : ReplyHandle {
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

    private fun post(
        vararg m: PostMessage, title: String = "Instinct", pkg: String = sms, key: String = "0|$sms|1", conversation: String = "", styled: Boolean = true,
        label: String = "Messages",
    ) = InstinctPost(key, pkg, label, title, false, emptyList(), m.toList(), conversation, styled)

    private fun TestScope.said(text: String, after: Long = 0) = PostMessage(text, t0 + testScheduler.currentTime + after, mine = false)
    private fun TestScope.mine(text: String, after: Long = 0) = PostMessage(text, t0 + testScheduler.currentTime + after, mine = true)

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
        settings.instinctApp = "messages"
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
        settings.instinctApp = "messages"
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
        settings.instinctApp = "messages"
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
        // the chat shows the text already; the person presses Send in the chat: it is found, and Instinct is at work
        hub.posted(post(mine("Book a table")), null)
        assertTrue("it is Buddy's own text, shown already: not shown again", chat.mine.isEmpty())
        assertTrue(hub.working.value)
        assertEquals(listOf(InstinctLine(true, "Book a table", t0)), hub.recent())
    }

    // ---- Buddy's own sends are not shown twice ----

    @Test fun twoQuickSendsAreNeitherShownTwiceAndTheSpokenAnswerIsStillSpoken() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("First one", chat, spoken = false) {}
        hub.ask("Second  one ", chat, spoken = true) {}
        val a = mine("First one")
        val b = mine("Second one") // the app's copy: whitespace collapsed
        hub.posted(post(a, b), null)
        assertTrue("both are Buddy's own", chat.mine.isEmpty())
        hub.posted(post(a, b, said("Done both.", after = 1)), null)
        assertEquals("the spoken answer is still spoken", listOf("Done both." to true), chat.said)
        assertEquals(listOf(true, true, false), hub.recent().map { it.fromYou })
    }

    @Test fun aCopyThatMatchesNothingIsAPhoneMessageAndEachSendIsOneCopy() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = true) {}
        val own = mine("Book a table")
        hub.posted(post(own), null)
        val again = mine("Book a table", after = 1)
        hub.posted(post(own, again), null) // the same words again, from the phone: a new message, not a second copy of the send
        assertEquals(listOf("Book a table"), chat.mine)
        hub.posted(post(own, again, said("Booked.", after = 2)), null)
        assertEquals("a phone message turns the spoken ask off", listOf("Booked." to false), chat.said)
    }

    @Test fun aSendThatFailsRemovesItsEntry() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {} // sent
        sender.next = InstinctSent.Failed("no", null)
        hub.ask("Book a table", chat, spoken = false) {} // the same words, did not go
        val first = mine("Book a table")
        hub.posted(post(first), null) // one copy comes back: it is the first send's
        assertTrue(chat.mine.isEmpty())
        hub.posted(post(first, mine("Book a table", after = 1)), null) // a second one is from the phone, as the failed one left no entry
        assertEquals(listOf("Book a table"), chat.mine)
    }

    @Test fun ownSendsAreAtMostTwentyAndNothingIsKeptWhenNothingCanBeRead() {
        val own = OwnSends()
        for (n in 1..25) own.add("text $n")
        assertEquals(20, own.size())
        assertFalse("the oldest were let go of", own.take("text 1"))
        assertTrue(own.take("  text 25 "))
        assertFalse("each send is one copy", own.take("text 25"))
        own.add("a\n b")
        assertTrue(own.take("a  b"))
    }

    @Test fun nothingIsKeptWhenNotificationAccessIsOff() = runTest {
        notifs = false
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        notifs = true
        hub.posted(post(mine("Book a table")), null)
        assertEquals("its copy would never have been read back: a copy now is the person's", listOf("Book a table"), chat.mine)
    }

    // ---- the listener connecting during a watch ----

    @Test fun connectedDuringAWatchGivesWhatCameMeanwhileAndNotWhatWasBefore() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = true) {}
        val old = PostMessage("an hour ago", t0 - 3_600_000, mine = false)
        val answer = said("Booked for 8pm.", after = 5)
        hub.connected(listOf(post(old, answer) to null))
        assertEquals(listOf("Booked for 8pm." to true), chat.said)
        assertFalse(hub.working.value)
        // a later post of the same conversation does not give it twice
        hub.posted(post(old, answer, said("Anything else?", after = 6)), null)
        assertEquals(listOf("Booked for 8pm." to true, "Anything else?" to true), chat.said)
    }

    @Test fun connectedWithNoWatchOrBuddyOffTakesTheShadeAsHistory() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        val m = said("before any ask")
        hub.connected(listOf(post(m) to null))
        assertTrue(chat.said.isEmpty() && alone.isEmpty())
        hub.ask("Book a table", chat, spoken = false) {}
        settings.buddyOn = false
        val n = said("while off", after = 1)
        hub.connected(listOf(post(m, n) to null))
        settings.buddyOn = true
        hub.posted(post(m, n), null)
        assertTrue("taken as history, never shown later", chat.said.isEmpty())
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

    @Test fun theLinesKeptAreDroppedWhenTheWatchEnds() = runTest {
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        hub.ask("Book a table", chat, spoken = false) {}
        hub.posted(post(said("Booked.")), null)
        assertEquals(2, hub.keptLines())
        advanceTimeBy(10 * 60_000L + 1); runCurrent()
        assertEquals("nothing of the conversation is held after the watch", 0, hub.keptLines())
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
        settings.instinctApp = "messages"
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

    // ---- a held reply is only for the picked app, and in Telegram only for the conversation learned ----

    private val tg = "org.telegram.messenger"
    private fun telegramPost(vararg m: PostMessage, title: String = "Instinct", conversation: String = "shortcut:chat1", key: String = "0|$tg|1") =
        post(*m, title = title, pkg = tg, key = key, conversation = conversation, label = "Telegram")
    private fun telegramReply(conversation: String = "shortcut:chat1", key: String = "0|$tg|1") = FakeReply(key, tg, conversation)

    @Test fun withNoAppPickedAHeldReplyIsNotUsed() = runTest {
        val hub = hub()
        hub.posted(post(said("hi")), FakeReply())
        assertFalse("not connected until the person picks an app", hub.ready.value)
        hub.ask("one", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun telegramPickedAMessagesReplyIsNotUsed() = runTest {
        settings.instinctApp = "telegram"
        val hub = hub()
        hub.posted(post(said("hi")), FakeReply())
        hub.ask("one", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun messagesPickedATelegramReplyIsNotUsed() = runTest {
        settings.instinctApp = "messages"
        settings.instinctTelegram = "Instinct_Bot"
        val hub = hub()
        hub.ask("one", FakeChat(), spoken = false) {}
        hub.posted(telegramPost(said("hi")), telegramReply())
        hub.ask("two", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun theDefaultSmsAppsReplyIsUsedWhenMessagesIsPicked() = runTest {
        settings.instinctApp = "messages"
        defaultSms = "com.oem.sms"
        val hub = hub()
        val reply = FakeReply("0|com.oem.sms|1", "com.oem.sms")
        hub.posted(post(said("hi"), pkg = "com.oem.sms", key = reply.key), reply)
        assertTrue(hub.ready.value)
        hub.ask("one", FakeChat(), spoken = false) {}
        assertSame(reply, sender.sent.last().second)
    }

    @Test fun aStrangerNamedInstinctOnTelegramIsReadOnlyDuringAWatchAndNeverRepliedToQuietly() = runTest {
        settings.instinctApp = "telegram"
        settings.instinctTelegram = "Instinct_Bot"
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        val stranger = telegramReply("shortcut:stranger", "0|$tg|9")
        // no watch: nothing of it is read, shown or held
        hub.posted(telegramPost(said("hello, I am not Instinct"), conversation = "shortcut:stranger", key = stranger.key), stranger)
        assertTrue(chat.said.isEmpty() && alone.isEmpty() && hub.recent().isEmpty())
        assertFalse(hub.ready.value)
        // during a watch (a send went quietly, so no conversation was learned) it is read, and still never replied to
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("hello again", after = 1), conversation = "shortcut:stranger", key = stranger.key), stranger)
        assertEquals(listOf("hello again" to false), chat.said)
        assertFalse(hub.ready.value)
        hub.ask("two", chat, spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun telegramQuietRepliesAreUsedOnlyForTheConversationLearnedAfterALinkSend() = runTest {
        settings.instinctApp = "telegram"
        settings.instinctTelegram = "Instinct_Bot"
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        val real = telegramReply("shortcut:chat1")
        val stranger = telegramReply("shortcut:stranger", "0|$tg|9")
        // nothing learned yet: the first send opens the chat (the sender), whatever is held
        sender.next = InstinctSent.Done(quiet = false) // the link was opened, the screen checked, Send pressed
        hub.ask("one", chat, spoken = false) {}
        assertNull(sender.sent.last().second)
        // the first matching Telegram notification of that watch gives the conversation's identity
        hub.posted(telegramPost(said("On it."), conversation = "shortcut:chat1"), real)
        assertTrue(hub.ready.value)
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("two", chat, spoken = false) {}
        assertSame(real, sender.sent.last().second)
        // another conversation named Instinct posting during the watch makes the learned one doubtful: it is forgotten
        hub.posted(telegramPost(said("hi"), conversation = "shortcut:stranger", key = stranger.key), stranger)
        assertFalse("a second conversation of that name: nothing is sure any more", hub.ready.value)
        hub.ask("three", chat, spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    private fun TestScope.telegramHub(): Pair<InstinctHub, FakeChat> {
        settings.instinctApp = "telegram"
        settings.instinctTelegram = "Instinct_Bot"
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        return hub to chat
    }

    @Test fun aTelegramChatWithOlderUnreadMessagesIsNotLearned() = runTest {
        val (hub, chat) = telegramHub()
        val stranger = telegramReply("shortcut:stranger", "0|$tg|9")
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        // a stranger named Instinct with a message that was waiting before the chat was opened
        hub.posted(telegramPost(said("old hello", after = -60_000), said("new", after = 1), conversation = "shortcut:stranger", key = stranger.key), stranger)
        assertFalse(hub.ready.value)
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("two", chat, spoken = false) {}
        assertNull("nothing was learned, so the chat is opened again", sender.sent.last().second)
    }

    @Test fun aMessageJustBeforeTheSendIsWithinTheSlack() = runTest {
        val (hub, chat) = telegramHub()
        val real = telegramReply()
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("On it.", after = -4_000), conversation = "shortcut:chat1"), real)
        assertTrue(hub.ready.value)
    }

    @Test fun aStrangerFirstAndThenTheRealChatLeavesNothingLearnedAndNoReplyHeld() = runTest {
        val (hub, chat) = telegramHub()
        val stranger = telegramReply("shortcut:stranger", "0|$tg|9")
        val real = telegramReply("shortcut:chat1")
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("old hello", after = -60_000), conversation = "shortcut:stranger", key = stranger.key), stranger)
        hub.posted(telegramPost(said("On it.", after = 1), conversation = "shortcut:chat1"), real)
        assertFalse(hub.ready.value)
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("two", chat, spoken = false) {}
        assertNull(sender.sent.last().second)
        hub.posted(telegramPost(said("On it.", after = 2), conversation = "shortcut:chat1"), real)
        assertFalse("still not learned: no new opening", hub.ready.value)
    }

    @Test fun theRealChatAloneWithOnlyNewMessagesIsLearnedAndItsReplyUsed() = runTest {
        val (hub, chat) = telegramHub()
        val real = telegramReply()
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(mine("one", after = 1), said("On it.", after = 2), conversation = "shortcut:chat1"), real)
        assertTrue(hub.ready.value)
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("two", chat, spoken = false) {}
        assertSame(real, sender.sent.last().second)
    }

    @Test fun onceLearnedTelegramIsReadOnlyFromThatConversation() = runTest {
        val (hub, chat) = telegramHub()
        val real = telegramReply()
        val stranger = telegramReply("shortcut:stranger", "0|$tg|9")
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("On it.", after = 1), conversation = "shortcut:chat1"), real)
        chat.said.clear()
        assertFalse("the stranger is not read while one is learned", hub.isInstinct(telegramPost(conversation = "shortcut:stranger", key = stranger.key)))
        assertFalse("and the learned conversation was forgotten", hub.ready.value)
        hub.posted(telegramPost(said("I am not Instinct", after = 2), conversation = "shortcut:stranger", key = stranger.key), stranger)
        assertFalse("nothing is learned from a stranger", hub.ready.value)
    }

    @Test fun telegramLearnsNothingWithoutALinkSend() = runTest {
        settings.instinctApp = "telegram"
        settings.instinctTelegram = "Instinct_Bot"
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        sender.next = InstinctSent.Done(quiet = true) // a quiet send: nothing was opened
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("hello")), telegramReply())
        hub.ask("two", chat, spoken = false) {}
        assertNull(sender.sent.last().second)
        // a Ready that was never checked on screen learns nothing either
        sender.next = InstinctSent.Ready("turn on accessibility", "no_accessibility")
        hub.ask("three", chat, spoken = false) {}
        hub.posted(telegramPost(said("hello"), said("again", after = 1)), telegramReply())
        sender.next = InstinctSent.Done(quiet = true)
        hub.ask("four", chat, spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun telegramWithNoSavedNameIsNeverRead() = runTest {
        settings.instinctApp = "telegram"
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("hello")), telegramReply())
        assertTrue(chat.said.isEmpty() && alone.isEmpty())
    }

    @Test fun signalIsNeverReadWhateverTheWatchOrTheSavedApp() = runTest {
        val signal = "org.thoughtcrime.securesms"
        for (saved in listOf("signal", "")) {
            settings.instinctApp = saved
            val hub = hub()
            val chat = FakeChat(onScreen = true)
            hub.attach(chat)
            val reply = FakeReply("0|$signal|1", signal, "shortcut:s")
            hub.ask("one", chat, spoken = false) {}
            hub.posted(post(said("answer", after = 1), pkg = signal, key = reply.key, label = "Signal"), reply)
            assertTrue(chat.said.isEmpty() && alone.isEmpty())
            assertFalse(hub.isInstinct(post(said("answer"), pkg = signal, key = reply.key, label = "Signal")))
            assertFalse(hub.ready.value)
            hub.stop()
        }
    }

    @Test fun aPostThatIsNotAMessagingStyleOneIsNotTelegramsAndIsAnSmsAppsOne() = runTest {
        settings.instinctApp = "telegram"
        settings.instinctTelegram = "Instinct_Bot"
        val hub = hub()
        val chat = FakeChat(onScreen = true)
        hub.attach(chat)
        sender.next = InstinctSent.Done(quiet = false)
        hub.ask("one", chat, spoken = false) {}
        hub.posted(telegramPost(said("maybe a group"), conversation = "x").copy(styled = false), telegramReply())
        assertTrue(chat.said.isEmpty())
        hub.posted(post(said("a plain sms notification", after = 1), styled = false), null)
        assertEquals(listOf("a plain sms notification" to false), chat.said)
    }

    // ---- a reply intent that other chats share ----

    @Test fun aReplyIntentSharedWithAnotherChatOfTheSameAppDropsTheHeldReply() = runTest {
        settings.instinctApp = "messages"
        val hub = hub()
        val shared = Any()
        val reply = FakeReply(intent = shared)
        hub.posted(post(said("hi")), reply)
        assertTrue(hub.ready.value)
        hub.passed(sms, "0|$sms|2") { listOf(Any()) } // another chat, another intent
        assertTrue(hub.ready.value)
        hub.passed("com.other.app", "0|x|2") { error("an app that is not the held reply's is not even looked at") }
        hub.passed(sms, reply.key) { error("the same notification is not looked at") }
        assertTrue(hub.ready.value)
        hub.passed(sms, "0|$sms|3") { listOf(Any(), shared) } // the very same PendingIntent
        assertFalse(hub.ready.value)
        hub.ask("one", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun aReplyIntentSharedWithAnotherActiveChatIsAlsoCheckedOnReconnect() = runTest {
        settings.instinctApp = "messages"
        val hub = hub()
        val shared = Any()
        val reply = FakeReply(intent = shared)
        hub.connected(listOf(post(said("hi")) to reply), listOf(OtherPost(sms, "0|$sms|2") { listOf(Any()) }))
        assertTrue("another chat, another intent", hub.ready.value)
        hub.connected(
            listOf(post(said("hi")) to reply),
            listOf(
                OtherPost("com.other.app", "0|x|2") { error("an app that is not the held reply's is not even looked at") },
                OtherPost(sms, reply.key) { error("the same notification is not looked at") },
                OtherPost(sms, "0|$sms|3") { listOf(Any(), shared) },
            ),
        )
        assertFalse("the very same PendingIntent", hub.ready.value)
        hub.ask("one", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun nothingIsHeldWhileBuddyIsOff() = runTest {
        settings.instinctApp = "messages"
        val hub = hub()
        settings.buddyOn = false
        hub.posted(post(said("hi")), FakeReply())
        assertFalse(hub.ready.value)
        hub.connected(listOf(post(said("hi")) to FakeReply()))
        assertFalse(hub.ready.value)
        settings.buddyOn = true
        hub.ask("one", FakeChat(), spoken = false) {}
        assertNull(sender.sent.last().second)
    }

    @Test fun aReplyTakesThePlaceOfAnotherOneOfTheSameApp() = runTest {
        settings.instinctApp = "messages"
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
        val tg = "org.telegram.messenger"
        assertFalse(hub.isName("Instinct_Bot", tg))
        settings.instinctTelegram = "Instinct_Bot"
        assertTrue(hub.isName("Instinct_Bot", tg))
        assertFalse("the saved Telegram name is compared only in Telegram's app", hub.isName("Instinct_Bot", sms))
        assertTrue(hub.isName("Instinct", tg))
        assertTrue(hub.isName("Instinct", sms))
        assertFalse(hub.isName("Mum", tg))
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
