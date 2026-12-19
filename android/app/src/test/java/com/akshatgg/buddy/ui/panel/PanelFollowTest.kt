package com.akshatgg.buddy.ui.panel

import com.akshatgg.buddy.agent.AgentChat
import com.akshatgg.buddy.agent.AgentResult
import com.akshatgg.buddy.agent.AgentRunning
import com.akshatgg.buddy.agent.Timings
import com.akshatgg.buddy.ai.Action
import com.akshatgg.buddy.ai.Answer
import com.akshatgg.buddy.ai.AskInput
import com.akshatgg.buddy.ai.ChatReply
import com.akshatgg.buddy.bubble.BubbleEvent
import com.akshatgg.buddy.bubble.Mood
import com.akshatgg.buddy.voice.Heard
import com.akshatgg.buddy.voice.TurnEnd
import com.akshatgg.buddy.voice.VoiceWords
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Conversation mode in the chat: words heard without the wake word (`converse(text, true)`) go to the AI as heard without the
 * name, the AI's "ignore" leaves no trace and says nothing, and what acts on the phone (a job) or looks at the screen is
 * asked about aloud first and goes on only on a spoken yes. Words after the wake word are none of that.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PanelFollowTest {
    private class Jobs : AgentRunning {
        override val ready = true
        override val unavailable = ""
        override var running = false
        val started = mutableListOf<String>()
        val finish = CompletableDeferred<AgentResult>()
        override suspend fun start(goal: String, spoken: Boolean, chat: AgentChat): AgentResult {
            started += goal
            running = true
            try { return finish.await() } finally { running = false }
        }
        override fun reply(text: String, spoken: Boolean) = false
        override fun button(name: String, token: String) {}
        override fun stop() {}
    }

    private val asked = mutableListOf<AskInput>()
    private val events = mutableListOf<BubbleEvent>()
    private val log = mutableListOf<String>()
    private val talk = FakeTalkBack(log)
    private val replies = ArrayDeque<ChatReply>()
    private val jobs = Jobs()

    private fun written(text: String, kind: String = "write", say: String = "") = ChatReply(kind, say, text, emptyList(), false, false, emptyList(), false)

    private fun model(scope: CoroutineScope) = PanelModel(
        ask = { action, input -> assertEquals(Action.CHAT, action); asked += input; Answer("raw", "m", chat = replies.removeFirstOrNull() ?: written("ok")) },
        scope = scope,
        bubble = { events += it },
        typeIn = FakeTypeIn(),
        facts = FakeFacts(),
        hands = PanelHands(screen = { log += "screen"; "IMG" }),
        messaging = FakeMessaging(log),
        talkBack = talk,
        firstName = { "Akshat" },
        now = { 1_000_000L },
        agent = jobs,
    ).apply { open() }

    private fun TestScope.converse(m: PanelModel, text: String, heard: Boolean): TurnEnd {
        var end: TurnEnd? = null
        launch { end = m.converse(text, heard) }
        advanceUntilIdle()
        return end!!
    }

    @Test fun wordsHeardWithoutTheWakeWordAreSentToTheAiAsSuch() = runTest {
        replies += written("It is five o'clock.", kind = "answer")
        val m = model(this)
        assertEquals(TurnEnd.ANSWERED, converse(m, "what time is it", true))
        assertEquals(true, asked.single().heardWithoutName)
        assertTrue(m.state.value.items.any { it is YouSaid })
    }

    @Test fun wordsAfterTheWakeWordAreNotMarked() = runTest {
        val m = model(this)
        assertEquals(TurnEnd.ANSWERED, converse(m, "what time is it", false))
        assertNull(asked.single().heardWithoutName)
    }

    @Test fun ignoredWordsLeaveNoTraceAndSayNothing() = runTest {
        replies += written("", kind = "ignore")
        val m = model(this)
        assertEquals(TurnEnd.IGNORED, converse(m, "he said thanks for the food", true))
        assertEquals("the person's words are gone from the chat", emptyList<ChatItem>(), m.state.value.items)
        assertFalse("nothing was said", log.any { it.startsWith("say ") })
        assertFalse("not busy: the window can listen on", m.state.value.busy)
        assertEquals(Mood.IDLE, events.filterIsInstance<BubbleEvent.SetMood>().last().mood)
    }

    @Test fun ignoreForWordsAfterTheWakeWordIsAPlainLine() = runTest {
        replies += written("", kind = "ignore")
        val m = model(this)
        assertEquals(TurnEnd.ANSWERED, converse(m, "thanks for the food", false))
        assertEquals("I didn't understand that.", (m.state.value.items.last() as BuddySaid).text)
    }

    @Test fun aJobFromWordsHeardWithoutTheWakeWordNeedsASpokenYes() = runTest {
        replies += written("Turn on Bluetooth.", kind = "do", say = "On it.")
        talk.answers += Heard.YES
        val m = model(this)
        converse(m, "turn on bluetooth", true)
        assertTrue("asked first: $log", log.indexOf("say ${VoiceWords.DO_ON_SCREEN}") in 0 until log.indexOf("hear do"))
        assertEquals(listOf("Turn on Bluetooth."), jobs.started)
        jobs.finish.complete(AgentResult("done", "Done.", emptyList(), Timings(0, 0, 0, 0, emptyList(), emptyList(), 0, 0, "done")))
        advanceUntilIdle()
    }

    @Test fun aNoToTheJobStartsNothingAndBuddySaysOkay() = runTest {
        replies += written("Turn on Bluetooth.", kind = "do", say = "On it.")
        talk.answers += Heard.NO
        val m = model(this)
        assertEquals(TurnEnd.NOTHING, converse(m, "turn on bluetooth", true))
        assertTrue(jobs.started.isEmpty())
        assertTrue("say ${VoiceWords.OKAY}" in log)
    }

    @Test fun aJobAfterTheWakeWordStartsAtOnce() = runTest {
        replies += written("Turn on Bluetooth.", kind = "do", say = "On it.")
        val m = model(this)
        converse(m, "turn on bluetooth", false)
        assertFalse("hear do" in log)
        assertEquals(listOf("Turn on Bluetooth."), jobs.started)
        jobs.finish.complete(AgentResult("done", "Done.", emptyList(), Timings(0, 0, 0, 0, emptyList(), emptyList(), 0, 0, "done")))
        advanceUntilIdle()
    }

    @Test fun aScreenReadFromWordsHeardWithoutTheWakeWordNeedsASpokenYes() = runTest {
        replies += written("", kind = "screen")
        replies += written("It is a map.", kind = "answer")
        talk.answers += Heard.YES
        val m = model(this)
        converse(m, "what is this", true)
        assertTrue("asked first: $log", log.indexOf("say ${VoiceWords.LOOK_ON_SCREEN}") in 0 until log.indexOf("screen"))
        assertEquals(2, asked.size)
    }

    @Test fun aNoToTheScreenReadTakesNoPicture() = runTest {
        replies += written("", kind = "screen")
        talk.answers += Heard.NO
        val m = model(this)
        converse(m, "what is this", true)
        assertFalse("screen" in log)
        assertEquals(1, asked.size)
        assertTrue("say ${VoiceWords.OKAY}" in log)
    }

    @Test fun wordsNotSentBecauseTheChatIsBusyAreNothing() = runTest {
        val gate = CompletableDeferred<Answer>()
        val m = PanelModel(
            ask = { _, _ -> gate.await() }, scope = this, bubble = {}, typeIn = FakeTypeIn(), facts = FakeFacts(), hands = PanelHands(),
            messaging = FakeMessaging(log), talkBack = talk, firstName = { "A" }, now = { 1L },
        ).apply { open() }
        m.sendSpoken("first")
        advanceUntilIdle()
        assertEquals(TurnEnd.NOTHING, converse(m, "second", true))
        gate.complete(Answer("raw", "m", chat = written("ok")))
        advanceUntilIdle()
    }
}
