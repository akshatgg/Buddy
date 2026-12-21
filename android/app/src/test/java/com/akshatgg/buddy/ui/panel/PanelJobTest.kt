package com.akshatgg.buddy.ui.panel

import com.akshatgg.buddy.agent.AgentChat
import com.akshatgg.buddy.agent.AgentResult
import com.akshatgg.buddy.agent.AgentRunning
import com.akshatgg.buddy.agent.AskKind
import com.akshatgg.buddy.agent.Timings
import com.akshatgg.buddy.ai.Action
import com.akshatgg.buddy.ai.Answer
import com.akshatgg.buddy.ai.AskInput
import com.akshatgg.buddy.ai.ChatReply
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The chat's "do" kind: a phone job starts, shows its lines and cards, takes words and presses, and ends; and what is said when it cannot start. */
@OptIn(ExperimentalCoroutinesApi::class)
class PanelJobTest {
    private class FakeJobs : AgentRunning {
        var on = true
        var why = "Turn on \"Use my phone for me\" in Settings."
        override val unavailable get() = why
        override val ready get() = on
        override var running = false
        val started = mutableListOf<Pair<String, Boolean>>()
        val replies = mutableListOf<String>()
        val spokenFlags = mutableListOf<Boolean>()
        val pressed = mutableListOf<String>()
        var stopped = 0
        var chat: AgentChat? = null
        var finish = CompletableDeferred<AgentResult>()
        var takesReply = true
        override suspend fun start(goal: String, spoken: Boolean, chat: AgentChat): AgentResult {
            started += goal to spoken
            this.chat = chat
            running = true
            try { return finish.await() } finally { running = false }
        }
        override fun reply(text: String, spoken: Boolean): Boolean { replies += text; spokenFlags += spoken; return takesReply }
        override fun button(name: String, token: String) { pressed += "$name $token" }
        override fun stop() { stopped += 1 }
    }

    private val all = mutableListOf<FakeJobs>()
    private fun jobs(): FakeJobs = FakeJobs().also { all += it }

    /** A test whose jobs end with it (a job still waiting would keep runTest waiting for ever). */
    private fun jobTest(block: suspend TestScope.() -> Unit) = runTest {
        try {
            block()
        } finally {
            all.forEach { it.finish.complete(result("stopped", "Stopped.")) }
            advanceUntilIdle()
        }
    }

    private val asked = mutableListOf<AskInput>()
    private val aside = mutableListOf<String>()
    private val reply = ChatReply("do", "On it.", "Turn on Bluetooth in Settings.", emptyList(), false, false, emptyList(), false)

    private fun result(end: String, line: String) = AgentResult(end, line, emptyList(), Timings(0, 0, 0, 0, emptyList(), emptyList(), 0, 0, end))

    private fun model(scope: CoroutineScope, jobs: AgentRunning?) = PanelModel(
        ask = { _, input -> asked += input; Answer("raw", "m", chat = reply) },
        scope = scope,
        bubble = {},
        typeIn = FakeTypeIn(),
        facts = FakeFacts(),
        hands = PanelHands(stepAside = { aside += "aside" }),
        messaging = FakeMessaging(mutableListOf()),
        firstName = { "Akshat" },
        now = { 1_000_000L },
        agent = jobs,
    ).apply { open() }

    private fun PanelModel.texts() = state.value.items.map {
        when (it) {
            is YouSaid -> "you: ${it.text}"
            is BuddySaid -> "buddy: ${it.say}${it.text}"
            is ChatEvent -> "event: ${it.text}"
            is ChatError -> "error: ${it.text}"
            is InstinctSaid -> "instinct: ${it.text}"
        }
    }

    private fun PanelModel.buttonsOf(id: Int) = when (val i = state.value.items.first { it.id == id }) {
        is BuddySaid -> i.buttons
        is ChatEvent -> i.buttons
        else -> emptyList()
    }

    @Test fun theChatOffersDoToTheAiOnlyWhenItHasJobs() = jobTest {
        val m = model(this, jobs())
        m.setDraft("turn on bluetooth"); m.send(); advanceUntilIdle()
        assertEquals(true, asked.last().canDo)
        val none = model(this, null)
        none.setDraft("turn on bluetooth"); none.send(); advanceUntilIdle()
        assertNull(asked.last().canDo)
    }

    @Test fun aDoStartsAJobWithTheAisGoalAndShowsItsSayAndProgress() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("turn on bluetooth"); m.send(); advanceUntilIdle()
        assertEquals(listOf("Turn on Bluetooth in Settings." to false), jobs.started)
        assertTrue(m.texts().contains("buddy: On it."))
        assertTrue(m.texts().contains("event: On it…")) // the progress line, with Stop
        jobs.chat!!.step("Opening Settings…")
        advanceUntilIdle()
        assertTrue(m.texts().contains("event: 🤖 Opening Settings…"))
        assertEquals(listOf("aside"), aside) // out of the way at the first step, once
        jobs.chat!!.step("Tapping Bluetooth…")
        advanceUntilIdle()
        assertEquals(1, aside.size)
    }

    @Test fun theJobCanAskTheChatToStepAsideAndItIsWaitedFor() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        aside.clear()
        jobs.chat!!.stepAside() // after a yes pressed in the panel: the panel must be out of the way before the step acts
        assertEquals(listOf("aside"), aside)
    }

    @Test fun theMessageIsNotBusyWhileTheJobRunsAndTheJobEndsWithItsLine() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("turn on bluetooth"); m.send(); advanceUntilIdle()
        assertFalse(m.state.value.busy)
        jobs.finish.complete(result("done", "Bluetooth is on."))
        advanceUntilIdle()
        assertTrue(m.texts().contains("event: ✅ Done"))
        assertTrue(m.texts().last() == "buddy: Bluetooth is on.")
    }

    @Test fun aStoppedJobSaysSo() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        jobs.finish.complete(result("stopped", "Stopped."))
        advanceUntilIdle()
        assertTrue(m.texts().contains("event: ⏹ Stopped"))
        assertEquals("buddy: Stopped.", m.texts().last())
    }

    @Test fun aQuestionIsACardWithItsButtonsAndTheirPressesCarryTheToken() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        jobs.chat!!.ask(AskKind.YES_NO, "Delete it?", "tok1")
        advanceUntilIdle()
        val card = m.state.value.items.last()
        assertEquals(listOf(ChatButton.YES, ChatButton.NO, ChatButton.STOP_JOB), m.buttonsOf(card.id))
        m.press(card.id, ChatButton.YES)
        assertEquals(listOf("yes tok1"), jobs.pressed)
        jobs.chat!!.answered("tok1")
        advanceUntilIdle()
        assertTrue(m.buttonsOf(card.id).isEmpty())
        // the card no longer takes a press
        m.press(card.id, ChatButton.NO)
        assertEquals(1, jobs.pressed.size)
    }

    @Test fun aHandoverCardHasGoOnAndAnAnswerCardOnlyStop() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        jobs.chat!!.ask(AskKind.GO_ON, "Sign in, then say go on.", "t2")
        jobs.chat!!.ask(AskKind.TYPE, "Which one? Tap here to type your answer.", "t3")
        advanceUntilIdle()
        val items = m.state.value.items
        assertEquals(listOf(ChatButton.GO_ON, ChatButton.STOP_JOB), m.buttonsOf(items[items.size - 2].id))
        assertEquals(listOf(ChatButton.STOP_JOB), m.buttonsOf(items.last().id))
    }

    @Test fun stopOnTheProgressLineStopsTheJob() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        val progress = m.state.value.items.first { it is ChatEvent }
        m.press(progress.id, ChatButton.STOP_JOB)
        assertEquals(1, jobs.stopped)
    }

    @Test fun wordsDuringAJobGoToTheJobFirstAndAreNeverSentToTheAi() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        val calls = asked.size
        m.setDraft("stop"); m.send(); advanceUntilIdle()
        assertEquals(listOf("stop"), jobs.replies)
        assertEquals(calls, asked.size)
        assertEquals("", m.state.value.draft)
        assertTrue(m.texts().contains("you: stop"))
        jobs.takesReply = false
        m.sendSpoken("what's the weather"); advanceUntilIdle()
        assertEquals(calls, asked.size)
        assertEquals("buddy: I'm busy with a job. Say stop first.", m.texts().last())
    }

    @Test fun theJobIsToldWhetherTheWordsWereSaidOrTyped() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.setDraft("go"); m.send(); advanceUntilIdle()
        m.setDraft("yes"); m.send(); advanceUntilIdle()
        m.sendSpoken("yes"); advanceUntilIdle()
        assertEquals(listOf(false, true), jobs.spokenFlags)
    }

    @Test fun aSpokenJobIsStartedSpoken() = jobTest {
        val jobs = jobs()
        val m = model(this, jobs)
        m.sendSpoken("turn on bluetooth"); advanceUntilIdle()
        assertEquals(true, jobs.started.single().second)
    }

    @Test fun withTheSwitchOffTheChatSaysWhatToTurnOnAndDoesNothing() = jobTest {
        val jobs = jobs().apply { on = false }
        val m = model(this, jobs)
        m.setDraft("turn on bluetooth"); m.send(); advanceUntilIdle()
        assertTrue(jobs.started.isEmpty())
        assertEquals("error: Turn on \"Use my phone for me\" in Settings.", m.texts().last())
        val error = m.state.value.items.last() as ChatError
        assertEquals("no_agent", error.code)
        assertEquals(listOf(ChatButton.SETTINGS), error.buttons)
    }

    @Test fun aSecondDoWhileOneRunsIsBusy() = jobTest {
        val jobs = jobs().apply { running = true }
        val m = model(this, jobs)
        // a job already running takes the words first, so a new "do" cannot even be asked
        m.setDraft("another"); m.send(); advanceUntilIdle()
        assertTrue(jobs.started.isEmpty())
    }

    @Test fun aDoOnASecondStepIsNeverRun() = jobTest {
        val jobs = jobs()
        val m = PanelModel(
            ask = { _, input ->
                asked += input
                Answer("raw", "m", chat = if (input.step == 1) ChatReply("screen", "", "", emptyList(), false, false, emptyList(), false) else reply)
            },
            scope = this, bubble = {}, typeIn = FakeTypeIn(), facts = FakeFacts(),
            hands = PanelHands(screen = { "IMG" }), messaging = FakeMessaging(mutableListOf()), now = { 1_000_000L }, agent = jobs,
        ).apply { open() }
        m.setDraft("what is on my screen"); m.send(); advanceUntilIdle()
        assertTrue(jobs.started.isEmpty()) // the screen's words must not start a job
    }
}
