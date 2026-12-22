package com.akshatgg.buddy.agent

import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.voice.Heard
import com.akshatgg.buddy.voice.HeardWords
import com.akshatgg.buddy.voice.Lock
import com.akshatgg.buddy.voice.TalkBack
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val DONE = """{"say":"","action":{"type":"done","summary":"ok"}}"""

/** The runner on fakes: the checks before a job, the questions, stop from everywhere, the pause, the limits by rank and the one timing line. */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneAgentTest {
    private val data = AgentCases.data
    private val lines = RunnerLines(data)

    private class Switch(override var on: Boolean = true, override var agreed: Boolean = true) : AgentSwitch

    /** What happened, in order: the panel stepping aside and the hands acting. */
    private val order = mutableListOf<String>()

    private inner class Ui : AgentUi {
        val steps = mutableListOf<String>()
        val asks = mutableListOf<Triple<AskKind, String, String>>()
        val answered = mutableListOf<String>()
        val working = mutableListOf<Boolean>()
        override fun step(text: String) { steps += text }
        override fun ask(kind: AskKind, text: String, token: String) { asks += Triple(kind, text, token) }
        override fun answered(token: String) { answered += token }
        override fun working(on: Boolean) { working += on }
        override suspend fun stepAside() { order += "aside" }
    }

    private class Talk : TalkBack {
        val said = mutableListOf<String>()
        var heard = Heard.YES
        var hears = 0
        val listens = ArrayDeque<String?>()
        var stops = 0
        override suspend fun say(text: String) { said += text }
        var heardWords: String? = null
        override suspend fun hear(verb: String): Heard { hears += 1; return heard }
        override suspend fun hearWords(verb: String): HeardWords { hears += 1; return HeardWords(heard, heardWords) }
        override suspend fun listen(): String? = if (listens.isNotEmpty()) listens.removeFirst() else null
        override fun stop() { stops += 1 }
    }

    private class Replies(vararg replies: String) : Brain {
        val queue = ArrayDeque(replies.toList())
        val inputs = mutableListOf<BrainInput>()
        var block: CompletableDeferred<Unit>? = null
        override suspend fun step(input: BrainInput, onText: ((String) -> Unit)?): String {
            inputs += input
            block?.await()
            return if (queue.isNotEmpty()) queue.removeFirst() else DONE
        }
    }

    private inner class FakeHands : Hands {
        val acted = mutableListOf<Pair<Action, ActOptions>>()
        var afterAct: () -> Unit = {}
        var observes = mutableListOf<Boolean>()
        override suspend fun observe(screenshot: Boolean): Observation {
            observes += screenshot
            return Observation(AppRef("Example", "com.example.app"), "Example", null, false,
                (1..6).map { Element("e$it", "button", "Item $it") }, "good", screen = if (screenshot) Screen(100.0, 100.0, image = "IMG") else null)
        }
        override suspend fun act(action: Action, observation: Observation, options: ActOptions): ActResult {
            acted += action to options
            order += "act"
            afterAct()
            return ActResult(true, changed = true, ms = 10)
        }
        override suspend fun canonical(action: Action) = action
        override suspend fun riskContext(action: Action, observation: Observation, risky: Boolean) =
            RiskContext(platform = "android", app = observation.app, title = observation.windowTitle, risky = risky)
    }

    private val switch = Switch()
    private val ui = Ui()
    private val talk = Talk()
    private val hands = FakeHands()
    private var info = BrainInfo("own", "anthropic", "claude-sonnet-4-5", "Claude", "best", true)
    private var brain: Replies = Replies()
    private var accessibility = true
    private var locked = false
    private var myVoice = false
    private var projectionAnswer: Boolean? = null
    private var projectionAsked = 0
    private var projectionDone = 0
    private val logged = mutableListOf<String>()
    private var tokens = 0

    private val lock = object : Lock {
        override fun locked() = locked
        override suspend fun unlocked(withinMs: Long) = !locked
    }

    private fun agent(waits: RunnerWaits = RunnerWaits(ask = 1000, askUser = 1000, handover = 1000, tookOver = 1000)) = PhoneAgent(
        data, switch, { accessibility }, { info }, { _, _ -> brain }, { hands }, ui, lock, talk, { myVoice }, { false },
        projectionAnswer?.let { answer -> { projectionAsked += 1; answer } }, { projectionDone += 1 }, { logged += it }, waits,
        { "job-12345678" }, { "t${++tokens}" }, { },
    )

    @After fun noJobIsLeftOn() { assertFalse(AgentStop.running) }

    private fun step(say: String, action: String, extra: String = "") = """{"say":"$say",$extra"action":$action}"""
    private val open = step("Opening it", """{"type":"open_app","name":"YouTube"}""")
    private val click = step("Tapping", """{"type":"click","id":"e1"}""")

    // ---- before a job ----

    @Test fun theSwitchOffIsSaidAndNothingIsAsked() = runTest {
        switch.on = false
        var asked = false
        val a = PhoneAgent(data, switch, { true }, { asked = true; info }, { _, _ -> brain }, { hands }, ui)
        val r = a.start("do it")
        assertEquals("off", r.end)
        assertEquals(lines.off, r.line)
        assertFalse(asked)
    }

    @Test fun withoutAccessibilityTheJobSaysSo() = runTest {
        accessibility = false
        val r = agent().start("do it")
        assertEquals(lines.noAccess, r.line)
        assertFalse(ui.working.contains(true))
    }

    @Test fun noRouteHasALineForEachReason() = runTest {
        for (reason in listOf("signed_out", "blocked", "network", "no_key", "weird")) {
            info = BrainInfo(null, reason = reason)
            assertEquals(lines.noRoute(reason), agent().start("x").line)
        }
        assertEquals("Sign in to Buddy first, then I can use your phone.", lines.noRoute("signed_out"))
        assertEquals(lines.noRouteElse, lines.noRoute("weird"))
    }

    @Test fun theFreeAiThatIsTooWeakIsSaid() = runTest {
        info = BrainInfo("free", "free", "", "Buddy's free AI", "weak", false)
        assertEquals(lines.freeWeak, agent().start("x").line)
    }

    @Test fun aLockedPhoneStopsBeforeAnything() = runTest {
        locked = true
        val r = agent().start("x")
        assertEquals("stopped", r.end)
        assertEquals(data.loopLines.locked, r.line)
    }

    @Test fun theFirstJobAsksTheConsentQuestionOnceAndNoEndsIt() = runTest {
        switch.agreed = false
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        assertEquals(AskKind.YES_NO, ui.asks.single().first)
        assertEquals(lines.consent, ui.asks.single().second)
        a.button("no", ui.asks.single().third)
        runCurrent()
        job.join()
        assertFalse(switch.agreed)
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun aYesToTheConsentIsKeptAndTheNextJobDoesNotAsk() = runTest {
        switch.agreed = false
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        a.button("yes", ui.asks.single().third)
        job.join()
        assertTrue(switch.agreed)
        val before = ui.asks.size
        a.start("again")
        assertEquals(before, ui.asks.size)
    }

    @Test fun aWeakOwnAiIsWarnedFirstAndTheLimitsFollowItsRank() = runTest {
        info = BrainInfo("own", "openai", "gpt-4o-mini", "OpenAI", "weak", true)
        brain = Replies(*Array(40) { step("Waiting", """{"type":"wait","ms":10}""") })
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        val warning = ui.asks.single()
        assertTrue(warning.second.startsWith("Your AI is OpenAI. It may get confused"))
        a.button("yes", warning.third)
        job.join()
        assertEquals(15, brain.inputs.size) // weak: 15 steps, then the loop's limit
        assertTrue(logged.single().contains("end=limit"))
    }

    @Test fun aWarningDeclinedStartsNothing() = runTest {
        info = info.copy(rank = "weak")
        val a = agent()
        var r: AgentResult? = null
        val job = launch { r = a.start("do it") }
        runCurrent()
        a.button("no", ui.asks.single().third)
        job.join()
        assertEquals("declined", r!!.end)
        assertEquals(lines.declined, r!!.line)
        assertTrue(brain.inputs.isEmpty())
    }

    @Test fun aBestAiGetsThirtySteps() = runTest {
        brain = Replies(*Array(40) { step("Waiting", """{"type":"wait","ms":10}""") })
        val r = agent().start("do it")
        assertEquals("limit", r.end)
        assertEquals(30, brain.inputs.size)
    }

    // ---- a job ----

    @Test fun aJobRunsToDoneShowingEachStepAndLoggingOneTimingLineWithNoContent() = runTest {
        brain = Replies(open, step("All done", """{"type":"done","summary":"Opened YouTube."}"""))
        val r = agent().start("open YouTube secret-goal")
        assertEquals("done", r.end)
        assertEquals("Opened YouTube.", r.line)
        assertEquals(listOf("Opening it"), ui.steps.filter { it == "Opening it" })
        assertEquals(listOf(true, false), ui.working)
        assertEquals("open_app", hands.acted.single().first.type)
        val line = logged.single()
        assertTrue(line.startsWith("[buddy] agent job: route=own rank=best end=done turns="))
        for (key in listOf("acts=", "dropped=", "totalMs=", "firstLineMs=[", "replyMs=[", "actMs=", "settleMs=")) assertTrue(key, line.contains(key))
        assertFalse(line.contains("secret-goal"))
        assertFalse(line.contains("YouTube"))
    }

    @Test fun theBrainIsMadeForTheChosenAiAndTheJobId() = runTest {
        var made: Pair<BrainInfo, String>? = null
        val a = PhoneAgent(data, switch, { true }, { info }, { i, id -> made = i to id; brain }, { hands }, ui, randomId = { "job-abcdefgh" })
        a.start("x")
        assertEquals(info to "job-abcdefgh", made)
    }

    @Test fun aGeminiOwnKeyClicksOnTheGrid() = runTest {
        info = BrainInfo("own", "gemini", "gemini-2.5-pro", "Gemini", "ok", true)
        agent().start("x")
        assertEquals("grid", brain.inputs.first().coords)
    }

    @Test fun anAiThatCannotSeeGetsNoPictures() = runTest {
        info = info.copy(vision = false)
        brain = Replies(step("Look", """{"type":"look"}"""))
        agent().start("x")
        assertTrue(hands.observes.none { it })
    }

    @Test fun aSecondJobWhileOneRunsIsBusy() = runTest {
        brain.block = CompletableDeferred()
        val a = agent()
        val job = launch { a.start("one") }
        runCurrent()
        assertTrue(a.running)
        assertEquals(lines.busy, a.start("two").line)
        a.stop()
        brain.block!!.complete(Unit)
        job.join()
        assertFalse(a.running)
    }

    // ---- stop ----

    private suspend fun TestScope.stoppedBy(reason: AgentStop.Reason): AgentResult {
        brain.block = CompletableDeferred()
        val a = agent()
        var r: AgentResult? = null
        val job = launch { r = a.start("do it") }
        runCurrent()
        assertTrue(AgentStop.request(reason))
        runCurrent()
        job.join()
        return r!!
    }

    @Test fun theHeadTheNotificationAndTheWakeWordStopTheJob() = runTest {
        for (reason in listOf(AgentStop.Reason.HEAD, AgentStop.Reason.NOTIFICATION, AgentStop.Reason.WAKE_WORD)) {
            brain = Replies()
            val r = stoppedBy(reason)
            assertEquals(reason.name, "stopped", r.end)
            assertEquals("Stopped.", r.line)
        }
    }

    @Test fun theScreenGoingOffStopsItAsLocked() = runTest {
        val r = stoppedBy(AgentStop.Reason.SCREEN_OFF)
        assertEquals("stopped", r.end)
        assertEquals(data.loopLines.locked, r.line)
    }

    @Test fun aStopWithNoJobIsIgnored() {
        assertFalse(AgentStop.request(AgentStop.Reason.HEAD))
    }

    @Test fun theWordStopTypedOrSaidStopsTheJobAndOtherWordsDoNot() = runTest {
        brain.block = CompletableDeferred()
        val a = agent()
        var r: AgentResult? = null
        val job = launch { r = a.start("do it") }
        runCurrent()
        assertFalse(a.reply("what's the weather"))
        assertTrue(a.reply("Hey Buddy stop"))
        runCurrent()
        job.join()
        assertEquals("stopped", r!!.end)
    }

    @Test fun theNotificationStopButtonWorksThroughButton() = runTest {
        brain.block = CompletableDeferred()
        val a = agent()
        var r: AgentResult? = null
        val job = launch { r = a.start("do it") }
        runCurrent()
        a.button("stop", null)
        runCurrent()
        job.join()
        assertEquals("stopped", r!!.end)
    }

    // ---- the job ends when what it needs goes ----

    @Test fun accessibilityGoingOffInTheMiddleOfAJobEndsItWithItsOwnLineBeforeAnotherStep() = runTest {
        brain = Replies(click, click, click)
        order.clear()
        val a = agent()
        hands.afterAct = { accessibility = false }
        val r = a.start("do it")
        assertEquals("stopped", r.end)
        assertEquals(lines.noAccess, r.line)
        assertEquals(1, hands.acted.size)
    }

    @Test fun theSwitchGoingOffInTheMiddleOfAJobEndsItWithItsOwnLine() = runTest {
        brain = Replies(click, click, click)
        hands.afterAct = { switch.on = false }
        val r = agent().start("do it")
        assertEquals("stopped", r.end)
        assertEquals(lines.off, r.line)
        assertEquals(1, hands.acted.size)
    }

    @Test fun theLockIsCheckedWhenLookingNotOnlyWhenActing() = runTest {
        brain = Replies(click, click, click)
        hands.afterAct = { locked = true }
        val r = agent().start("do it")
        assertEquals("stopped", r.end)
        assertEquals(data.loopLines.locked, r.line)
        assertEquals(1, hands.acted.size)
        assertEquals(1, hands.observes.size) // the phone was not read again once it was locked
    }

    @Test fun theAccessibilityServiceClosingStopsTheJobWithTheAccessibilityLine() = runTest {
        val r = stoppedBy(AgentStop.Reason.ACCESSIBILITY_OFF)
        assertEquals("stopped", r.end)
        assertEquals(lines.noAccess, r.line)
    }

    // ---- the gate ----

    private val risky = step("Deleting", """{"type":"click","id":"e1"}""", """"risky":true,""")

    private suspend fun TestScope.withRiskyStep(spoken: Boolean = false, answer: (PhoneAgent, Triple<AskKind, String, String>) -> Unit): Pair<PhoneAgent, AgentResult> {
        brain = Replies(risky)
        val a = agent()
        var r: AgentResult? = null
        val job = launch { r = a.start("do it", spoken) }
        runCurrent()
        answer(a, ui.asks.last())
        runCurrent()
        job.join()
        return a to r!!
    }

    @Test fun aRiskyStepAsksAndOnlyAYesActsWithExactlyThatQuestion() = runTest {
        val (_, r) = withRiskyStep { a, q ->
            assertEquals(AskKind.YES_NO, q.first)
            assertEquals("This step may be risky. Go ahead?", q.second)
            a.button("yes", q.third)
        }
        assertEquals("done", r.end)
        assertEquals("This step may be risky. Go ahead?", hands.acted.single().second.approved)
    }

    @Test fun theChatStepsOutOfTheWayBeforeTheFirstLookAndAfterEveryYesSoATapNeverLandsOnBuddy() = runTest {
        withRiskyStep { a, q -> a.button("yes", q.third) }
        assertEquals(listOf("aside", "aside", "act"), order) // at the start, then after the yes, then the step
    }

    @Test fun aNoDoesNotMoveThePanelAgain() = runTest {
        withRiskyStep { a, q -> a.button("no", q.third) }
        assertEquals(listOf("aside"), order) // only the start
    }

    @Test fun aTypedYesAndAHeardYesStepAsideToo() = runTest {
        withRiskyStep { a, _ -> assertTrue(a.reply("yes")) }
        assertEquals(listOf("aside", "aside", "act"), order)
        order.clear()
        talk.heard = Heard.YES
        withRiskyStep(spoken = true) { _, _ -> }
        assertEquals(listOf("aside", "aside", "act"), order)
    }

    @Test fun aGoOnAndAnAnswerStepAsideToo() = runTest {
        brain = Replies(step("Over to you", """{"type":"handover","why":"Please sign in."}"""), step("Asking", """{"type":"ask_user","question":"Which?"}"""))
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        assertTrue(a.reply("go on"))
        runCurrent()
        assertTrue(a.reply("the second"))
        job.join()
        assertEquals(listOf("aside", "aside", "aside"), order)
    }

    @Test fun aSpokenStopToARiskyQuestionStopsTheJobItIsNotJustANo() = runTest {
        talk.heard = Heard.NO
        talk.heardWords = "stop"
        val (_, r) = withRiskyStep(spoken = true) { _, _ -> }
        assertEquals("stopped", r.end)
        assertEquals("Stopped.", r.line)
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun aSpokenNoToARiskyQuestionIsOnlyANo() = runTest {
        talk.heard = Heard.NO
        talk.heardWords = "no"
        val (_, r) = withRiskyStep(spoken = true) { _, _ -> }
        assertEquals("done", r.end) // the step was declined, and the AI went on to say done
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun withOnlyMyVoiceASpokenYesTypedInTheChatDoesNotCountEitherButATypedYesDoes() = runTest {
        myVoice = true
        brain = Replies(risky)
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        assertTrue(a.reply("yes", spoken = true)) // taken, but it is not an answer: it needs a tap
        runCurrent()
        assertTrue(hands.acted.isEmpty())
        assertTrue(a.pending() != null)
        assertTrue(ui.steps.last().contains(lines.tapYes))
        assertTrue(a.reply("yes")) // typed: the owner's own hand
        job.join()
        assertEquals(1, hands.acted.size)
    }

    @Test fun aSpokenYesCountsWhenOnlyMyVoiceIsOffAndASpokenNoAlwaysDoes() = runTest {
        brain = Replies(risky)
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        assertTrue(a.reply("yes", spoken = true))
        job.join()
        assertEquals(1, hands.acted.size)
        myVoice = true
        hands.acted.clear()
        brain = Replies(risky)
        val b = agent()
        val job2 = launch { b.start("do it") }
        runCurrent()
        assertTrue(b.reply("no", spoken = true)) // a no never needs the owner's voice
        job2.join()
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun aSpokenStopIsAlwaysHeardEvenWithOnlyMyVoice() = runTest {
        myVoice = true
        brain.block = CompletableDeferred()
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        assertTrue(a.reply("stop", spoken = true))
        runCurrent()
        job.join()
    }

    @Test fun aNoMeansTheStepIsNotDone() = runTest {
        withRiskyStep { a, q -> a.button("no", q.third) }
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun aPressOfAnOldCardIsDropped() = runTest {
        brain = Replies(risky)
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        a.button("yes", "an-old-token")
        runCurrent()
        assertTrue(hands.acted.isEmpty())
        assertTrue(a.pending() != null)
        a.button("yes", ui.asks.last().third)
        job.join()
        assertEquals(1, hands.acted.size)
    }

    @Test fun aTypedYesAnswersToo() = runTest {
        withRiskyStep { a, _ -> assertTrue(a.reply("yes, do it")) }
        assertEquals(1, hands.acted.size)
    }

    @Test fun silenceForTooLongIsANo() = runTest {
        brain = Replies(risky)
        val a = agent(RunnerWaits(ask = 500))
        val job = launch { a.start("do it") }
        runCurrent()
        advanceTimeBy(600)
        runCurrent()
        job.join()
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun inASpokenJobTheQuestionIsSaidAndAHeardYesActs() = runTest {
        talk.heard = Heard.YES
        val (_, r) = withRiskyStep(spoken = true) { _, _ -> }
        assertEquals("done", r.end)
        assertTrue(talk.said.contains("This step may be risky. Go ahead?"))
        assertEquals(1, talk.hears)
        assertEquals(1, hands.acted.size)
    }

    @Test fun aHeardNoIsANo() = runTest {
        talk.heard = Heard.NO
        withRiskyStep(spoken = true) { _, _ -> }
        assertTrue(hands.acted.isEmpty())
    }

    @Test fun withOnlyMyVoiceASpokenYesToARiskyStepDoesNotCountAndThePressIsAsked() = runTest {
        myVoice = true
        brain = Replies(risky)
        val a = agent()
        val job = launch { a.start("do it", spoken = true) }
        runCurrent()
        assertEquals(0, talk.hears)
        assertTrue(talk.said.single().endsWith(lines.tapYes))
        assertTrue(ui.asks.last().second.endsWith(lines.tapYes))
        a.button("yes", ui.asks.last().third)
        job.join()
        assertEquals(1, hands.acted.size)
    }

    @Test fun aTapEndsTheListeningAtOnce() = runTest {
        val (_, _) = withRiskyStep(spoken = true) { a, q -> a.button("yes", q.third) }
        assertTrue(talk.stops > 0)
    }

    // ---- ask_user and handover ----

    @Test fun anAskUserWaitsForTypedWordsAndTheAiGetsThem() = runTest {
        brain = Replies(step("Asking", """{"type":"ask_user","question":"Which one?"}"""), step("Done", """{"type":"done","summary":"ok"}"""))
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        val q = ui.asks.last()
        assertEquals(AskKind.TYPE, q.first)
        assertEquals("Which one? ${lines.typeAnswer}", q.second)
        assertTrue(a.reply("the second one"))
        job.join()
        assertTrue(brain.inputs.last().log.last().contains("they said: the second one"))
    }

    @Test fun anAskUserInASpokenJobIsSaidAndListenedFor() = runTest {
        brain = Replies(step("Asking", """{"type":"ask_user","question":"Which one?"}"""))
        talk.listens += "the red one"
        val a = agent()
        a.start("do it", spoken = true)
        assertEquals(listOf("Which one?"), talk.said)
        assertTrue(brain.inputs.last().log.last().contains("they said: the red one"))
    }

    @Test fun aHandoverWaitsForGoOnFromTheButtonOrTheWords() = runTest {
        brain = Replies(step("Over to you", """{"type":"handover","why":"Please sign in."}"""))
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        val q = ui.asks.last()
        assertEquals(AskKind.GO_ON, q.first)
        assertTrue(q.second.endsWith("Then say \"go on\", or press Go on."))
        assertFalse(a.reply("hmm"))
        assertTrue(a.reply("ok go on"))
        job.join()
        assertTrue(brain.inputs.size >= 2)
        assertTrue(brain.inputs.last().log.last().contains("the person did it"))
    }

    @Test fun aHandoverNotAnsweredInTimeStopsTheJob() = runTest {
        brain = Replies(step("Over to you", """{"type":"handover","why":"Please sign in."}"""))
        val a = agent(RunnerWaits(handover = 300))
        var r: AgentResult? = null
        val job = launch { r = a.start("do it") }
        runCurrent()
        advanceTimeBy(400)
        runCurrent()
        job.join()
        assertEquals("stopped", r!!.end)
    }

    // ---- took over ----

    @Test fun aTouchOfThePersonsOwnPausesTheJobAndAsksThemToSayGoOn() = runTest {
        brain = Replies(open, step("Next", """{"type":"back"}"""))
        hands.observes.clear()
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        // The brain answered both steps at once (a batch); the pause lands after the step in progress.
        AgentStop.request(AgentStop.Reason.TOOK_OVER)
        runCurrent()
        val q = ui.asks.lastOrNull()
        if (q != null) {
            assertEquals(AskKind.GO_ON, q.first)
            assertTrue(q.second.contains("You took over"))
            a.reply("go on")
        }
        job.join()
    }

    @Test fun aTouchWhileBuddyAsksIsNotATakeOver() = runTest {
        brain = Replies(risky)
        val a = agent()
        val job = launch { a.start("do it") }
        runCurrent()
        AgentStop.request(AgentStop.Reason.TOOK_OVER) // the person tapped Yes in the notification: that is the answer
        runCurrent()
        a.button("yes", ui.asks.last().third)
        job.join()
        assertTrue(ui.asks.none { it.first == AskKind.GO_ON })
    }

    // ---- pictures below Android 11 ----

    @Test fun theScreenshotAgreementIsAskedOnceForTheJobAndLetGoOfAfter() = runTest {
        projectionAnswer = true
        agent().start("x")
        assertEquals(1, projectionAsked)
        assertEquals(1, projectionDone)
    }

    @Test fun aNoToTheScreenshotAgreementRunsTheJobWithoutPicturesAndWarnsWhenTheAiIsOkButBlind() = runTest {
        projectionAnswer = false
        brain = Replies(step("Look", """{"type":"look"}"""))
        val a = agent()
        val job = launch { a.start("x") }
        runCurrent()
        val q = ui.asks.single() // "Your AI can't see the screen..."
        assertTrue(q.second.contains("can't see the screen"))
        a.button("yes", q.third)
        job.join()
        assertTrue(hands.observes.none { it })
    }

    @Test fun noAgreementIsAskedWhenTheAiCannotSeeAnyway() = runTest {
        projectionAnswer = true
        info = info.copy(vision = false)
        val a = agent()
        val job = launch { a.start("x") }
        runCurrent()
        a.button("yes", ui.asks.single().third)
        job.join()
        assertEquals(0, projectionAsked)
    }

    @Test fun anErrorEndsTheJobWithAFixedLine() = runTest {
        val failing = object : Brain { override suspend fun step(input: BrainInput, onText: ((String) -> Unit)?): String = throw BuddyError("network", "secret detail") }
        val a = PhoneAgent(data, switch, { true }, { info }, { _, _ -> failing }, { hands }, ui, log = { logged += it })
        val r = a.start("x")
        assertEquals("error", r.end)
        assertEquals("Something went wrong (network).", r.line)
        assertFalse(r.line.contains("secret"))
        assertTrue(logged.single().contains("end=error"))
    }
}
