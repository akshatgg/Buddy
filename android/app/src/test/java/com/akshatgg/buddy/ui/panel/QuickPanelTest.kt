package com.akshatgg.buddy.ui.panel

import com.akshatgg.buddy.ai.Answer
import com.akshatgg.buddy.ai.ChatReply
import com.akshatgg.buddy.apps.Opened
import com.akshatgg.buddy.quick.QuickResult
import com.akshatgg.buddy.quick.QuickRunning
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** The panel (and the hands-free chat, which is the same model) tries an instant command before the AI. */
@OptIn(ExperimentalCoroutinesApi::class)
class QuickPanelTest {
    private val log = mutableListOf<String>()
    private val asked = mutableListOf<String>()
    private var quickSays: (String) -> QuickResult = { QuickResult.Pass }
    private val quick = object : QuickRunning {
        override suspend fun run(text: String): QuickResult { log += "quick $text"; return quickSays(text) }
        override fun forget() { log += "forget" }
    }

    private fun chat(scope: CoroutineScope) = PanelModel(
        ask = { _, input -> asked.add(input.message.orEmpty()); Answer("raw", "m", chat = ChatReply("answer", "", "From the AI.", emptyList(), false, false, emptyList(), false)) },
        scope = scope, bubble = {}, typeIn = FakeTypeIn(), facts = FakeFacts(), hands = PanelHands(), messaging = FakeMessaging(log),
        talkBack = FakeTalkBack(log), lock = FakeLock(), now = { 1_000_000L }, quick = quick,
    ).apply { open() }

    private val PanelModel.items get() = state.value.items

    @Test fun anInstantCommandIsDoneWithNoAiAndShownAsAnEventLine() = runTest {
        quickSays = { QuickResult.Done(listOf("✅ Opened Instagram")) }
        val m = chat(this)
        m.setDraft("open instagram"); m.send()
        advanceUntilIdle()
        assertEquals(emptyList<String>(), asked)
        assertEquals(listOf(YouSaid(1, "open instagram"), ChatEvent(2, "✅ Opened Instagram")), m.items)
    }

    @Test fun aChainShowsAnEventLineForEachThing() = runTest {
        quickSays = { QuickResult.Done(listOf("✅ Opened Instagram", "✅ Opened YouTube")) }
        val m = chat(this)
        m.sendSpoken("open instagram and open youtube")
        advanceUntilIdle()
        assertEquals(listOf(ChatEvent(2, "✅ Opened Instagram"), ChatEvent(3, "✅ Opened YouTube")), m.items.drop(1))
    }

    @Test fun aQuestionOrAFailureIsSaidInTheChatWithNoAi() = runTest {
        quickSays = { QuickResult.Say("Which one: YouTube or YouTube Music?") }
        val m = chat(this)
        m.say("open yo")
        advanceUntilIdle()
        assertEquals(emptyList<String>(), asked)
        assertEquals(BuddySaid(2, "", "Which one: YouTube or YouTube Music?", emptyList(), emptyList()), m.items.last())
    }

    @Test fun whatIsNotInstantGoesToTheAi() = runTest {
        val m = chat(this)
        m.say("mummy ko phone lagao")
        advanceUntilIdle()
        assertEquals(listOf("mummy ko phone lagao"), asked)
        assertEquals("From the AI.", (m.items.last() as BuddySaid).text)
    }

    @Test fun aMessageWithASelectionIsNeverInstant() = runTest {
        val m = chat(this)
        m.open(selection = "some selected text")
        m.say("volume up")
        advanceUntilIdle()
        assertEquals(listOf("volume up"), asked)
        assertEquals(listOf("forget"), log.filter { it == "forget" })
        assertEquals(emptyList<String>(), log.filter { it.startsWith("quick") })
    }

    private fun PanelModel.say(text: String) { setDraft(text); send() }
}
