package com.akshatgg.buddy.ui.panel

import com.akshatgg.buddy.ai.Answer
import com.akshatgg.buddy.ai.AskInput
import com.akshatgg.buddy.ai.ChatReply
import com.akshatgg.buddy.agent.AgentChat
import com.akshatgg.buddy.agent.AgentResult
import com.akshatgg.buddy.agent.AgentRunning
import com.akshatgg.buddy.bubble.BubbleEvent
import com.akshatgg.buddy.bubble.Mood
import com.akshatgg.buddy.instinct.InstinctAsked
import com.akshatgg.buddy.instinct.InstinctLine
import com.akshatgg.buddy.instinct.InstinctWords
import com.akshatgg.buddy.quick.QuickResult
import com.akshatgg.buddy.quick.QuickRunning
import com.akshatgg.buddy.voice.Heard
import com.akshatgg.buddy.voice.TurnEnd
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Ask Instinct …" in the chat: what is sent, what comes back, what is said, and what never reaches the AI. */
@OptIn(ExperimentalCoroutinesApi::class)
class PanelInstinctTest {
    private val log = mutableListOf<String>()
    private val asked = mutableListOf<AskInput>()
    private val events = mutableListOf<BubbleEvent>()
    private val instinct = FakeInstinct(log)
    private val talkBack = FakeTalkBack(log)
    private var clock = 1_000_000L
    private val quickRan = mutableListOf<String>()
    private var quickSays: (String) -> QuickResult = { QuickResult.Pass }
    private val quick = object : QuickRunning {
        override suspend fun run(text: String): QuickResult { quickRan += text; return quickSays(text) }
        override fun forget() { log += "forget" }
    }

    /** A phone job under way: it takes the words said while it runs. */
    private class RunningJob : AgentRunning {
        override val unavailable = ""
        override val ready = true
        override val running = true
        val replies = mutableListOf<String>()
        override suspend fun start(goal: String, spoken: Boolean, chat: AgentChat): AgentResult = error("not started here")
        override fun reply(text: String, spoken: Boolean): Boolean { replies += text; return true }
        override fun button(name: String, token: String) = Unit
        override fun stop() = Unit
    }

    private var job: AgentRunning? = null

    private fun chat(scope: CoroutineScope, withInstinct: Boolean = true, showSpoken: Boolean = false) = PanelModel(
        ask = { _, input ->
            asked += input
            Answer("raw", "m", chat = ChatReply("answer", "", "From the AI.", emptyList(), false, false, emptyList(), false))
        },
        scope = scope, bubble = { events += it }, typeIn = FakeTypeIn(), facts = FakeFacts(), hands = PanelHands(stepAside = { log += "aside" }),
        messaging = FakeMessaging(log), talkBack = talkBack, lock = FakeLock(), now = { clock }, quick = quick, showSpoken = showSpoken,
        instinct = if (withInstinct) instinct else null, names = { listOf("Aarav") }, agent = job,
    ).apply { open() }

    private val PanelModel.items get() = state.value.items
    private fun PanelModel.type(text: String) { setDraft(text); send() }
    private val said get() = events.filterIsInstance<BubbleEvent.Say>().map { it.text }
    private val moods get() = events.filterIsInstance<BubbleEvent.SetMood>().map { it.mood }

    @Test fun askInstinctSendsAndTheMessageBecomesToInstinctWithTheSameId() = runTest {
        val m = chat(this)
        m.type("Ask Instinct to book a table")
        advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        assertEquals(emptyList<AskInput>(), asked)
        assertEquals(listOf(InstinctSaid(1, true, "Book a table"), ChatEvent(2, "✅ Sent to Instinct")), m.items)
        assertEquals(listOf(false), instinct.spokenAsks)
    }

    @Test fun theSentLineIsSpokenForASpokenRequest() = runTest {
        val m = chat(this)
        m.sendSpoken("hey aarav ask instinct to book a table")
        advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        assertEquals(listOf(true), instinct.spokenAsks)
        assertTrue(log.toString(), "say Sent to Instinct" in log)
        assertFalse("the person's own words are not read back", log.any { it.startsWith("say Book") })
    }

    @Test fun aBareAskAsksWhatAndTheNextTypedMessageIsSentWhateverItSays() = runTest {
        val m = chat(this)
        m.type("ask instinct")
        advanceUntilIdle()
        assertEquals(emptyList<String>(), instinct.asks)
        assertEquals(listOf(YouSaid(1, "ask instinct"), BuddySaid(2, "", InstinctWords.WHAT, emptyList(), emptyList())), m.items)
        clock += 60_000
        m.type("open youtube")
        advanceUntilIdle()
        assertEquals(listOf("Open youtube"), instinct.asks)
        assertEquals("the instant commands were not asked", emptyList<String>(), quickRan)
        assertEquals(emptyList<AskInput>(), asked)
    }

    @Test fun aBareTypedAskIsForgottenAfterTwoMinutes() = runTest {
        val m = chat(this)
        m.type("ask instinct"); advanceUntilIdle()
        clock += 121_000
        m.type("hello there"); advanceUntilIdle()
        assertEquals(emptyList<String>(), instinct.asks)
        assertEquals(listOf("hello there"), asked.map { it.message })
    }

    @Test fun aBareSpokenAskTakesOnlyItsSpokenFollowUp() = runTest {
        val m = chat(this)
        talkBack.requests += "book a table" // what is heard after "What should I ask Instinct?"
        m.sendSpoken("ask instinct")
        advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        assertTrue("it asked what, aloud", "say ${InstinctWords.WHAT}" in log)
        // a typed message after a spoken bare ask is not its answer
        val n = chat(this)
        n.sendSpoken("ask instinct")
        advanceUntilIdle()
        n.type("open youtube")
        advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        assertEquals(listOf("open youtube"), asked.map { it.message })
        n.sendSpoken("book a table") // the typed message cleared it: nothing waits for what to ask any more
        advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        assertEquals(listOf("open youtube", "book a table"), asked.map { it.message })
    }

    @Test fun heardWithoutTheWakeWordItAsksFirstAndANoSendsNothing() = runTest {
        val m = chat(this)
        talkBack.answers += Heard.NO
        m.converse("ask instinct to book a table", heardWithoutName = true)
        advanceUntilIdle()
        assertEquals(emptyList<String>(), instinct.asks)
        assertTrue(log.toString(), log.indexOf("say ${InstinctWords.CONFIRM}") in 0 until log.indexOf("say Okay."))
        talkBack.answers += Heard.YES
        m.converse("ask instinct to book a table", heardWithoutName = true)
        advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
    }

    @Test fun instinctsAnswerShowsWithCopyAndIsSaidOnlyForASpokenRequest() = runTest {
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        instinct.chat.instinctSaid("Booked for 8pm.", aloud = false)
        advanceUntilIdle()
        assertEquals(InstinctSaid(3, false, "Booked for 8pm.", listOf(ChatButton.COPY)), m.items.last())
        assertTrue(log.toString(), log.none { it.startsWith("say Instinct says") })
        assertEquals(Mood.HAPPY, moods.last())
        instinct.chat.instinctSaid("Booked: https://x.com/t.", aloud = true)
        advanceUntilIdle()
        assertTrue(log.toString(), "say Instinct says: Booked: a link." in log)
    }

    @Test fun copyOnInstinctsAnswerCopiesItsText() = runTest {
        val copied = mutableListOf<String>()
        val m = PanelModel(
            ask = { _, _ -> error("no AI") }, scope = this, bubble = { events += it }, typeIn = FakeTypeIn(), facts = FakeFacts(),
            hands = PanelHands(copy = { copied += it }), messaging = FakeMessaging(log), instinct = instinct,
        ).apply { open() }
        instinct.chat.instinctSaid("Booked for 8pm.", aloud = false)
        val id = m.items.last().id
        m.press(id, ChatButton.COPY)
        assertEquals(listOf("Booked for 8pm."), copied)
    }

    @Test fun anAnswerInANewChatShowsItsQuestionFirst() = runTest {
        val m = chat(this)
        instinct.lines = listOf(InstinctLine(true, "Book a table", 1), InstinctLine(false, "Booked.", 2))
        instinct.chat.instinctSaid("Booked.", aloud = false)
        assertEquals(listOf(InstinctSaid(1, true, "Book a table"), InstinctSaid(2, false, "Booked.", listOf(ChatButton.COPY))), m.items)
        instinct.chat.instinctSaid("Anything else?", aloud = false) // the question is shown once
        assertEquals(3, m.items.size)
    }

    @Test fun aChatOpenedWhileWatchingStartsWithTheQuestionAndItsAnswer() = runTest {
        instinct.lines = listOf(InstinctLine(true, "Book a table", 1), InstinctLine(false, "Booked.", 2))
        val m = chat(this)
        assertEquals(listOf(InstinctSaid(1, true, "Book a table"), InstinctSaid(2, false, "Booked.", listOf(ChatButton.COPY))), m.items)
    }

    @Test fun instinctItemsNeverReachTheAiHistory() = runTest {
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        instinct.chat.instinctSaid("Booked for 8pm.", aloud = false)
        m.type("ask instinct"); advanceUntilIdle() // a bare ask: its question line stays out too
        m.type("never mind"); advanceUntilIdle()
        m.type("who is the PM"); advanceUntilIdle()
        assertEquals(emptyList<Any>(), asked.last().history)
    }

    @Test fun anInstinctMessageThatFailedStillStaysOutOfTheAiHistory() = runTest {
        instinct.answer = InstinctAsked.Failed("Telegram isn't on this phone.", "instinct_setup")
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        m.type("hello"); advanceUntilIdle()
        assertEquals(emptyList<Any>(), asked.last().history)
    }

    @Test fun aHushDropsAnAnswerWaitingToBeSaid() = runTest {
        val m = chat(this)
        talkBack.gateText = "Sent to Instinct"
        talkBack.sayGate = CompletableDeferred()
        m.sendSpoken("ask instinct to book a table")
        runCurrent()
        assertTrue("Buddy is saying its own line", "say Sent to Instinct" in log)
        instinct.chat.instinctSaid("Booked for 8pm.", aloud = true)
        runCurrent()
        assertTrue("it waits for Buddy's own voice", log.none { it.startsWith("say Instinct says") })
        m.hushVoice()
        talkBack.sayGate!!.complete(Unit)
        advanceUntilIdle()
        assertTrue(log.toString(), log.none { it.startsWith("say Instinct says") })
        assertEquals("the answer is still in the chat", "Booked for 8pm.", (m.items.last() as InstinctSaid).text)
    }

    @Test fun twoAnswersAreSaidOneAfterTheOther() = runTest {
        val m = chat(this)
        instinct.chat.instinctSaid("One.", aloud = true)
        instinct.chat.instinctSaid("Two.", aloud = true)
        advanceUntilIdle()
        assertEquals(listOf("say Instinct says: One.", "say Instinct says: Two."), log.filter { it.startsWith("say Instinct") })
        assertEquals(2, m.items.size)
    }

    @Test fun notificationAccessOffAddsTheRedLineWithSettings() = runTest {
        instinct.answer = InstinctAsked.Sent(quiet = true, reading = false)
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        assertEquals(
            listOf(
                InstinctSaid(1, true, "Book a table"), ChatEvent(2, "✅ Sent to Instinct"),
                ChatError(3, InstinctWords.READING_OFF, "no_notifs", listOf(ChatButton.SETTINGS)),
            ),
            m.items,
        )
    }

    @Test fun readyInTheChatShowsTheLineAndTheSettingsButton() = runTest {
        instinct.answer = InstinctAsked.Ready(InstinctWords.NOT_PICKED, "instinct_setup")
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        assertEquals(
            listOf(
                InstinctSaid(1, true, "Book a table"), ChatEvent(2, InstinctWords.READY_THERE),
                ChatError(3, InstinctWords.NOT_PICKED, "instinct_setup", listOf(ChatButton.SETTINGS)),
            ),
            m.items,
        )
        instinct.answer = InstinctAsked.Ready("Press Send yourself.", null)
        m.type("ask instinct to book another"); advanceUntilIdle()
        assertEquals(ChatError(6, "Press Send yourself.", "instinct_ready", emptyList()), m.items.last())
        assertEquals(Mood.IDLE, moods.last())
    }

    @Test fun anUnsureSendSaysToCheckTheApp() = runTest {
        instinct.answer = InstinctAsked.Unsure
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        assertEquals(listOf(InstinctSaid(1, true, "Book a table"), ChatEvent(2, "I'm not sure it went. Check Messages.")), m.items)
    }

    @Test fun aFailedSendKeepsTheMessageAsTyped() = runTest {
        instinct.answer = InstinctAsked.Failed("Telegram isn't on this phone.", "instinct_setup")
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        assertEquals(
            listOf(YouSaid(1, "ask instinct to book a table"), ChatError(2, "Telegram isn't on this phone.", "instinct_setup", listOf(ChatButton.SETTINGS))),
            m.items,
        )
        instinct.answer = InstinctAsked.Failed("Something odd.", null)
        m.type("ask instinct again"); advanceUntilIdle()
        assertEquals(ChatError(4, "Something odd.", "instinct_failed", emptyList()), m.items.last())
    }

    @Test fun withNoInstinctTheWordsGoToTheAi() = runTest {
        val m = chat(this, withInstinct = false)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        assertEquals(listOf("ask instinct to book a table"), asked.map { it.message })
        assertEquals(emptyList<String>(), instinct.asks)
    }

    @Test fun theSelectionIsQuotedOnlyWhenThePanelShows() = runTest {
        val m = chat(this)
        m.open(selection = "the table at Nobu")
        m.type("ask instinct to book this"); advanceUntilIdle()
        assertEquals(listOf("Book this\n\n\"the table at Nobu\""), instinct.asks)
        assertEquals("the selection went with it", "", m.state.value.selection)

        val h = chat(this)
        h.open(selection = "the table at Nobu")
        h.hidden()
        h.sendSpoken("ask instinct to book this"); advanceUntilIdle()
        assertEquals("Book this", instinct.asks.last())
        assertEquals("a selection that did not go stays", "the table at Nobu", h.state.value.selection)
    }

    @Test fun aClosedPanelsAnswerGoesToTheBubble() = runTest {
        val m = chat(this)
        val listener = instinct.chat
        m.hidden()
        listener.instinctSaid("Booked.", aloud = false)
        assertEquals(listOf("Instinct: Booked."), said)
        m.close()
        assertTrue("a closed chat is no longer the hub's", instinct.listeners.isEmpty())
        m.open()
        assertEquals("opened again, it is attached again", 1, instinct.listeners.size)
    }

    @Test fun theHandsFreeChatOffScreenShowsAnswersInTheSpeechBubble() = runTest {
        val m = chat(this, showSpoken = true)
        m.hidden()
        instinct.chat.instinctSaid("Booked.", aloud = false)
        assertEquals(listOf(BubbleEvent.Speech("Instinct: Booked."), BubbleEvent.SpeechDone), events.filter { it is BubbleEvent.Speech || it is BubbleEvent.SpeechDone })
        events.clear()
        instinct.chat.instinctSaid("Booked again.", aloud = true)
        advanceUntilIdle()
        assertEquals(BubbleEvent.Speech("Instinct: Booked again."), events.first { it is BubbleEvent.Speech })
        assertTrue(log.toString(), "say Instinct says: Booked again." in log)
    }

    @Test fun aSendUnderWayIsNotCancelledByTheChatClosing() = runTest {
        val m = chat(this)
        instinct.gate = CompletableDeferred()
        m.type("ask instinct to book a table")
        runCurrent()
        m.close() // a Fix sheet steps out of the way
        instinct.gate!!.complete(Unit)
        advanceUntilIdle()
        assertEquals("the send ran to its end", 1, instinct.finished)
    }

    @Test fun aMessageFromThePhoneIsShownAsTheirsAndNeverSaid() = runTest {
        val m = chat(this)
        m.type("ask instinct to book a table"); advanceUntilIdle()
        assertEquals(2, m.items.size) // Buddy's own send's copy never reaches the chat: the hub keeps it out (InstinctHubTest)
        instinct.chat.instinctMine("Make it 9pm")
        assertEquals(InstinctSaid(3, true, "Make it 9pm"), m.items.last())
        assertTrue(log.none { it.startsWith("say Make") })
    }

    @Test fun instinctTakesAMessageBeforeTheInstantCommands() = runTest {
        val m = chat(this)
        m.type("ask instinct to open youtube"); advanceUntilIdle()
        assertEquals(listOf("Open youtube"), instinct.asks)
        assertEquals(emptyList<String>(), quickRan)
        assertTrue("it is forgotten, as when Instinct takes a message", "forget" in log)
    }

    @Test fun theBodyOfTheSendRunsOnlyOnceForOneMessage() = runTest {
        val m = chat(this)
        m.type("ask instinct to book a table")
        m.type("ask instinct to book a table") // the first is still on its way: one at a time
        advanceUntilIdle()
        assertEquals(1, instinct.asks.size)
    }

    @Test fun theSetupErrorOpensSettingsAtTheInstinctSection() {
        assertEquals("instinct", sectionFor("instinct_setup"))
        assertTrue("instinct_setup" in PanelModel.SETTINGS_ERRORS)
        assertEquals("the others are where they were", "ai", sectionFor("no_key"))
    }

    @Test fun theHeaderButtonTellsAScreenReaderIfItIsOnOrOff() {
        assertEquals("On", instinctButtonState(true))
        assertEquals("Off", instinctButtonState(false))
        val source = java.io.File("src/main/java/com/akshatgg/buddy/ui/panel/PanelScreen.kt").readText()
        assertTrue("it is a switch with a state", source.contains("stateDescription = instinctButtonState(on)") && source.contains("role = Role.Switch"))
    }

    @Test fun theBoxAndHeaderSayInstinctWhileTheModeIsOn() {
        val off = PanelState(appName = "WhatsApp", instinctOffered = true)
        val on = off.copy(instinctOn = true)
        assertEquals(PLACEHOLDER, placeholderFor(off)); assertEquals("Message Instinct…", placeholderFor(on))
        assertEquals("WhatsApp", headerApp(off)); assertEquals("Instinct", headerApp(on))
        val toggle = PanelCallbacks(setInstinct = {})
        assertTrue(instinctButtonShown(off, toggle))
        assertFalse("not offered: no button", instinctButtonShown(off.copy(instinctOffered = false), toggle))
        assertFalse("no way to turn it (the Fix sheet): no button", instinctButtonShown(off, PanelCallbacks()))
    }

    @Test fun theStateCarriesWhatTheHeaderNeeds() = runTest {
        val m = chat(this)
        assertEquals(false to false, m.state.value.instinctOffered to m.state.value.instinctOn)
        instinct.picked = true
        m.setInstinctMode(true)
        assertEquals(true to true, m.state.value.instinctOffered to m.state.value.instinctOn)
        m.setInstinctMode(false)
        assertEquals(true to false, m.state.value.instinctOffered to m.state.value.instinctOn)
        assertEquals(listOf("mode true", "mode false"), log.filter { it.startsWith("mode") })
    }

    // ---- Instinct mode ----

    @Test fun instinctModeOnSendsWhatIsTypedAndNeverAsksTheAi() = runTest {
        instinct.modeIsOn = true
        val m = chat(this)
        m.type("what is the capital of France"); advanceUntilIdle()
        assertEquals("as typed: no capital letter is added", listOf("what is the capital of France"), instinct.asks)
        assertEquals(emptyList<AskInput>(), asked)
        assertEquals(listOf(InstinctSaid(1, true, "what is the capital of France"), ChatEvent(2, "✅ Sent to Instinct")), m.items)
    }

    @Test fun instinctModeOnAQuickCommandStaysBuddys() = runTest {
        instinct.modeIsOn = true
        quickSays = { QuickResult.Done(listOf("✅ Opened YouTube")) }
        val m = chat(this)
        m.type("open youtube"); advanceUntilIdle()
        assertEquals(emptyList<String>(), instinct.asks)
        assertEquals(listOf(YouSaid(1, "open youtube"), ChatEvent(2, "✅ Opened YouTube")), m.items)
        quickSays = { QuickResult.Pass }
        m.type("tell me a joke"); advanceUntilIdle()
        assertEquals(listOf("tell me a joke"), instinct.asks)
    }

    @Test fun theModeWordsTurnItOnAndBackToBuddyTurnsItOff() = runTest {
        val m = chat(this)
        m.type("instinct mode"); advanceUntilIdle()
        assertTrue(instinct.modeIsOn)
        assertEquals(ChatEvent(2, InstinctWords.MODE_ON), m.items.last())
        assertTrue(m.state.value.instinctOn)
        m.type("back to buddy"); advanceUntilIdle()
        assertFalse(instinct.modeIsOn)
        assertEquals(ChatEvent(4, InstinctWords.MODE_OFF), m.items.last())
        assertEquals(emptyList<AskInput>(), asked)
    }

    @Test fun backToBuddyWithTheModeOffGoesToTheAi() = runTest {
        val m = chat(this)
        m.type("back to buddy"); advanceUntilIdle()
        assertEquals(listOf("back to buddy"), asked.map { it.message })
        assertFalse(instinct.modeIsOn)
    }

    @Test fun withTheModeOffEverythingElseGoesToTheAiAsBefore() = runTest {
        val m = chat(this)
        m.type("what is the capital of France"); advanceUntilIdle()
        assertEquals(listOf("what is the capital of France"), asked.map { it.message })
        assertEquals(emptyList<String>(), instinct.asks)
    }

    @Test fun theModeWordsLinesAreSpokenForASpokenRequest() = runTest {
        val m = chat(this)
        m.sendSpoken("hey aarav instinct mode"); advanceUntilIdle()
        assertTrue(log.toString(), "say Instinct mode is on. What you type goes to Instinct." in log)
        m.sendSpoken("back to buddy"); advanceUntilIdle()
        assertTrue(log.toString(), "say Instinct mode is off." in log)
    }

    @Test fun inTheModeTypedWordsWithASelectionGoToInstinctWithTheSelectionQuoted() = runTest {
        instinct.modeIsOn = true
        val m = chat(this)
        m.open(selection = "see you at 8")
        m.type("make this polite"); advanceUntilIdle()
        assertEquals(listOf("make this polite\n\n\"see you at 8\""), instinct.asks)
        assertEquals(emptyList<AskInput>(), asked)
        m.open(selection = "see you at 8")
        m.type("ask instinct to reply to this"); advanceUntilIdle()
        assertEquals("reply to this", instinct.asks.last().substringBefore("\n").lowercase())
        assertTrue(instinct.asks.last().endsWith("\n\n\"see you at 8\""))
    }

    @Test fun inTheModeAnEmptySendOverASelectionIsBuddysOwnFix() = runTest {
        instinct.modeIsOn = true
        val m = chat(this)
        m.open(selection = "see you at 8")
        m.send(); advanceUntilIdle() // nothing typed: "Fix this."
        assertEquals(emptyList<String>(), instinct.asks)
        assertEquals(listOf("Fix this."), asked.map { it.message })
        // typed words after it go to Instinct again
        m.open(selection = "see you at 8")
        m.type("Fix this."); advanceUntilIdle()
        assertEquals("the words Fix this. typed are Instinct's: only the empty send is Buddy's own", listOf("Fix this.\n\n\"see you at 8\""), instinct.asks)
    }

    @Test fun inTheModeAnInstantCommandRunsEvenWithASelection() = runTest {
        instinct.modeIsOn = true
        quickSays = { QuickResult.Done(listOf("✅ Opened YouTube")) }
        val m = chat(this)
        m.open(selection = "see you at 8")
        m.type("open youtube"); advanceUntilIdle()
        assertEquals(listOf("open youtube"), quickRan)
        assertEquals(emptyList<String>(), instinct.asks)
        assertEquals(ChatEvent(2, "✅ Opened YouTube"), m.items.last())
        // with the mode off a selection still means the AI, and the instant commands are not tried
        instinct.modeIsOn = false
        quickRan.clear()
        m.open(selection = "see you at 8")
        m.type("open youtube"); advanceUntilIdle()
        assertEquals(emptyList<String>(), quickRan)
        assertEquals(listOf("open youtube"), asked.map { it.message })
    }

    /** Instinct has just answered in the chat on screen (the hub gives it). */
    private fun PanelModel.instinctAnswered() = instinct.chat.instinctSaid("Booked for 8pm.", false)

    @Test fun inTheModeOverheardWordsAreIgnoredSilentlyUnlessSoonAfterInstinctsAnswer() = runTest {
        instinct.modeIsOn = true
        val m = chat(this)
        val before = log.size
        assertEquals(TurnEnd.IGNORED, m.converse("what is the weather", heardWithoutName = true)); advanceUntilIdle()
        assertEquals("nothing said, nothing shown, nothing sent", emptyList<String>(), instinct.asks)
        assertEquals(emptyList<ChatItem>(), m.items)
        assertEquals(emptyList<String>(), log.drop(before).filter { it.startsWith("say") || it.startsWith("hear") })
        assertEquals(emptyList<AskInput>(), asked)
        // Instinct answers: for 30 seconds, overheard words are offered to it
        m.instinctAnswered()
        clock += 29_000
        talkBack.answers += Heard.YES
        assertEquals(TurnEnd.ANSWERED, m.converse("make it 9pm", heardWithoutName = true)); advanceUntilIdle()
        assertTrue(log.toString(), "say ${InstinctWords.CONFIRM}" in log)
        assertEquals(listOf("make it 9pm"), instinct.asks)
        // later than that: ignored again
        m.instinctAnswered()
        clock += 31_000
        log.clear()
        assertEquals(TurnEnd.IGNORED, m.converse("and one more thing", heardWithoutName = true)); advanceUntilIdle()
        assertEquals(1, instinct.asks.size)
        assertTrue(log.toString(), log.none { it.startsWith("say") })
    }

    @Test fun aDeclineStopsTheOffersUntilAMessageWithTheWakeWordOrTyped() = runTest {
        instinct.modeIsOn = true
        val m = chat(this)
        m.instinctAnswered()
        talkBack.answers += Heard.NO
        assertEquals("the wake loop stays as it was", TurnEnd.IGNORED, m.converse("what is the weather", heardWithoutName = true)); advanceUntilIdle()
        assertTrue(log.toString(), "say ${InstinctWords.CONFIRM}" in log && "say Okay." in log)
        assertEquals(emptyList<String>(), instinct.asks)
        // not offered again, though Instinct answered a moment ago
        log.clear()
        talkBack.answers += Heard.YES
        assertEquals(TurnEnd.IGNORED, m.converse("and tomorrow", heardWithoutName = true)); advanceUntilIdle()
        assertTrue(log.toString(), log.none { it.startsWith("say") || it.startsWith("hear") })
        assertEquals(emptyList<String>(), instinct.asks)
        // a typed message is Instinct's, and lets overheard words be offered again after its next answer
        m.type("book a table"); advanceUntilIdle()
        assertEquals(listOf("book a table"), instinct.asks)
        m.instinctAnswered()
        log.clear()
        assertEquals(TurnEnd.ANSWERED, m.converse("make it 9pm", heardWithoutName = true)); advanceUntilIdle() // asks, hears NO as nothing is queued
    }

    @Test fun theYesQuestionForInstinctListensForSendAndSendItIsAYes() = runTest {
        val m = chat(this)
        talkBack.answers += Heard.YES
        m.converse("ask instinct to book a table", heardWithoutName = true); advanceUntilIdle()
        assertTrue(log.toString(), "hear send" in log && "hear do" !in log)
        assertEquals(listOf("Book a table"), instinct.asks)
        // a screen look keeps its own verb
        assertTrue(log.indexOf("say ${InstinctWords.CONFIRM}") < log.indexOf("hear send"))
    }

    @Test fun aBareAskHeardWithNoWakeWordHasItsFollowUpAskedAboutToo() = runTest {
        val m = chat(this)
        talkBack.requests += "book a table" // what is heard after "What should I ask Instinct?"
        talkBack.answers += Heard.NO
        m.converse("ask instinct", heardWithoutName = true); advanceUntilIdle()
        assertTrue("it asked what, aloud", "say ${InstinctWords.WHAT}" in log)
        assertTrue("the follow-up needs a yes: ${log}", "say ${InstinctWords.CONFIRM}" in log && "hear send" in log)
        assertEquals("a no sends nothing", emptyList<String>(), instinct.asks)
        // a yes sends it
        val n = chat(this)
        talkBack.requests += "book a table"
        talkBack.answers += Heard.YES
        n.converse("ask instinct", heardWithoutName = true); advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        // a bare ask that was not heard so (the wake word was said) does not ask about its follow-up
        val k = chat(this)
        instinct.asks.clear()
        log.clear()
        talkBack.requests += "book a table"
        k.sendSpoken("hey aarav ask instinct"); advanceUntilIdle()
        assertEquals(listOf("Book a table"), instinct.asks)
        assertTrue(log.toString(), "say ${InstinctWords.CONFIRM}" !in log)
    }

    @Test fun aJobsWordsStillGoToTheJobInTheMode() = runTest {
        instinct.modeIsOn = true
        val running = RunningJob()
        job = running
        val m = chat(this)
        m.type("yes"); advanceUntilIdle()
        assertEquals(listOf("yes"), running.replies)
        assertEquals(emptyList<String>(), instinct.asks)
    }

    @Test fun withNoInstinctTheModeWordsGoToTheAi() = runTest {
        val m = chat(this, withInstinct = false)
        m.type("instinct mode"); advanceUntilIdle()
        m.type("back to buddy"); advanceUntilIdle()
        assertEquals(listOf("instinct mode", "back to buddy"), asked.map { it.message })
        assertEquals(emptyList<String>(), instinct.asks)
        assertFalse(m.state.value.instinctOn)
    }

    @Test fun aChangeMadeInSettingsShowsWhenThePanelComesBack() = runTest {
        val m = chat(this)
        m.hidden()
        instinct.modeIsOn = true // turned on in Settings meanwhile
        assertFalse(m.state.value.instinctOn)
        m.shown()
        assertTrue(m.state.value.instinctOn)
    }
}
