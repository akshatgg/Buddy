package com.akshatgg.buddy.agent

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a job shows outside the runner: the bridge to the chat, the head and the notification; and when the chat may start one. */
class PhoneJobsTest {
    private val data = AgentCases.data
    private val lines = RunnerLines(data)

    private class Chat : AgentChat {
        val got = mutableListOf<String>()
        override fun step(text: String) { got += "step $text" }
        override fun ask(kind: AskKind, text: String, token: String) { got += "ask $kind $text $token" }
        override fun answered(token: String) { got += "answered $token" }
        override suspend fun stepAside() { got += "aside" }
    }

    @Test fun theBridgeCarriesLinesToTheChatTheBubbleAndTheView() {
        val said = mutableListOf<String>()
        val asked = mutableListOf<String>()
        val thinking = mutableListOf<Boolean>()
        val bridge = AgentBridge({ said += it }, { thinking += it }, { asked += it })
        val chat = Chat().also { bridge.chat = it }
        bridge.working(true)
        assertEquals(JobView(running = true), bridge.view.value)
        bridge.step("Opening YouTube…")
        assertEquals(JobView(true, "Opening YouTube…", null), bridge.view.value)
        bridge.ask(AskKind.YES_NO, "Send it?", "t1")
        assertEquals(PendingQuestion(AskKind.YES_NO, "Send it?", "t1"), bridge.view.value.question)
        assertEquals("Opening YouTube…", bridge.view.value.line)
        bridge.answered("t0") // an older question: the one waiting stays
        assertEquals("t1", bridge.view.value.question?.token)
        bridge.answered("t1")
        assertNull(bridge.view.value.question)
        bridge.working(false)
        assertEquals(JobView(), bridge.view.value)
        assertEquals(listOf("Opening YouTube…"), said)
        assertEquals(listOf("Send it?"), asked)
        assertEquals(listOf(true, false), thinking)
        assertEquals(listOf("step Opening YouTube…", "ask YES_NO Send it? t1", "answered t0", "answered t1"), chat.got)
    }

    @Test fun theBridgeAsksTheChatToStepAside() = runTest {
        val bridge = AgentBridge()
        val chat = Chat().also { bridge.chat = it }
        bridge.stepAside()
        assertEquals(listOf("aside"), chat.got)
        bridge.chat = null
        bridge.stepAside() // nobody to move: nothing happens
    }

    @Test fun aBridgeWithNoChatStillShowsTheViewAndTheBubble() {
        val said = mutableListOf<String>()
        val bridge = AgentBridge({ said += it })
        bridge.step("Tapping…")
        assertEquals("Tapping…", bridge.view.value.line)
        assertEquals(listOf("Tapping…"), said)
    }

    private fun jobs(switch: Boolean, look: Boolean, buddy: Boolean, bridge: AgentBridge = AgentBridge()): PhoneJobs {
        val agent = PhoneAgent(
            data, object : AgentSwitch { override val on = switch; override var agreed = true }, { look }, { BrainInfo(null, reason = "no_key") },
            { _, _ -> error("no brain") }, { error("no hands") }, bridge,
        )
        return PhoneJobs(agent, bridge, { switch }, { look }, lines, { buddy })
    }

    @Test fun aJobCanStartOnlyWithTheSwitchAccessibilityAndBuddyOn() {
        assertTrue(jobs(true, true, true).ready)
        assertFalse(jobs(false, true, true).ready)
        assertFalse(jobs(true, false, true).ready)
        assertFalse(jobs(true, true, false).ready)
    }

    @Test fun whatToTurnOnIsSaidInOrder() {
        assertEquals("Turn on \"Use my phone for me\" in Settings.", jobs(false, false, false).unavailable)
        assertEquals(lines.noAccess, jobs(true, false, false).unavailable)
        assertEquals(PhoneJobs.TURN_BUDDY_ON, jobs(true, true, false).unavailable)
    }

    @Test fun startingGivesTheChatToTheBridgeForTheJobOnlyAndAnsweringStopsAreSafeWithNoJob() = runTest {
        val bridge = AgentBridge()
        val j = jobs(true, true, true, bridge)
        val chat = Chat()
        val r = j.start("x", false, chat)
        assertEquals(lines.noRoute("no_key"), r.line) // the fake AI choice has no route: the job ends at once
        assertNull(bridge.chat)
        assertFalse(j.running)
        assertFalse(j.reply("stop"))
        j.stop(); j.button("yes", "t")
    }
}
