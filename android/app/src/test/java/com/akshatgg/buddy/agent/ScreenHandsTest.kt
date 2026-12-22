package com.akshatgg.buddy.agent

import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShotMapTest {
    @Test fun aPointOfThePictureIsOnTheScreenAtItsScale() {
        // a 1080 x 2400 screen shown to the AI as 576 x 1280: 1.875 screen pixels to a picture pixel
        val shot = Shot("jpeg", 576, 1280, ScreenPoint(0f, 0f), 1080.0 / 576)
        assertEquals(ScreenPoint(540f, 1200f), shot.toScreen(288.0, 640.0))
        assertEquals(ScreenPoint(0f, 0f), shot.toScreen(0.0, 0.0))
    }

    @Test fun theOriginIsAdded() {
        val shot = Shot("jpeg", 100, 100, ScreenPoint(50f, 200f), 2.0)
        assertEquals(ScreenPoint(150f, 400f), shot.toScreen(50.0, 100.0))
    }
}

class GlobalActionTest {
    @Test fun theWordsTheLoopUses() {
        assertEquals(GlobalAction.BACK, GlobalAction.of("back"))
        assertEquals(GlobalAction.HOME, GlobalAction.of("home"))
        assertEquals(GlobalAction.RECENTS, GlobalAction.of("recents"))
        assertEquals(GlobalAction.NOTIFICATIONS, GlobalAction.of("notifications_shade"))
        assertEquals(GlobalAction.NOTIFICATIONS, GlobalAction.of("notifications"))
        assertEquals(GlobalAction.QUICK_SETTINGS, GlobalAction.of("quick_settings"))
        assertEquals(GlobalAction.QUICK_SETTINGS, GlobalAction.of(" Quick Settings "))
        assertNull(GlobalAction.of("reboot"))
    }
}

class ScreenActResultTest {
    @Test fun aFailureHasTheMacsWordsForItsCode() {
        val r = ScreenActResult.failed("secure_field")
        assertFalse(r.ok)
        assertEquals("I don't type into password fields.", r.message)
        assertEquals("I couldn't use that control.", ScreenActResult.failed("press_failed").message)
        assertEquals("I couldn't replace that text.", ScreenActResult.failed("not_set").message)
        assertEquals("The text didn't go in.", ScreenActResult.failed("not_inserted").message)
    }

    @Test fun anUnknownCodeStillHasAMessage() {
        assertTrue(ScreenActResult.failed("weird").message!!.isNotEmpty())
    }

    @Test fun aDoneActCarriesHowAndWhetherItWasReadBack() {
        val r = ScreenActResult.done("set_text", true)
        assertTrue(r.ok)
        assertNull(r.code)
        assertEquals(true, r.verified)
    }
}

/** A fake for the loop's tests: what a loop builder would write against ScreenHands. */
class FakeHands : ScreenHands {
    val calls = mutableListOf<String>()
    override suspend fun tree(maxNodes: Int): AgentTree {
        calls += "tree"
        return AgentTree(1, "app", "App", "", listOf(AgentNode("e1", "button", "OK")), null, false, false, false)
    }
    override suspend fun act(gen: Int, id: String, op: ElementOp, value: String?): ScreenActResult {
        calls += "act $gen $id $op $value"
        return ScreenActResult.done("click")
    }
    override suspend fun insertText(gen: Int?, id: String?, text: String): ScreenInserted = ScreenActResult.done("set_text", true)
    override suspend fun scroll(dir: String, gen: Int?, id: String?) = ScreenActResult.done("scroll")
    override suspend fun gesture(kind: GestureKind, from: ScreenPoint, to: ScreenPoint?) = ScreenActResult.done("gesture")
    override suspend fun global(action: GlobalAction) = true
    override suspend fun screenshot(maxEdge: Int): ShotResult = ShotResult.None(NoShot.SECURE, "no")
    override suspend fun settle(pkg: String?, timeoutMs: Long, quietMs: Long) = Settled(true, 120, listOf("events"))
    override val tookOver: Flow<TookOver> = emptyFlow()
}

class ScreenHandsContractTest {
    @Test fun aLoopCanBeWrittenAgainstTheInterfaceAlone() = runTest {
        val hands: ScreenHands = FakeHands()
        val tree = hands.tree()
        val r = hands.act(tree.gen, tree.nodes[0].id, ElementOp.PRESS)
        assertTrue(r.ok)
        assertEquals(Settled(true, 120, listOf("events")), hands.settle(tree.pkg, 1500))
        assertTrue(hands.global(GlobalAction.BACK))
        assertTrue(hands.screenshot() is ShotResult.None)
    }

    @Test fun withBuddyOffInAccessibilityEverythingSaysSoAndNothingIsDone() = runTest {
        val off: ScreenHands = OffHands
        assertFalse(off.on)
        assertTrue(FakeHands().on)
        assertEquals("no_accessibility", off.act(1, "e1", ElementOp.PRESS).code)
        assertEquals("no_accessibility", off.insertText(null, null, "hi").code)
        assertFalse(off.global(GlobalAction.HOME))
        val shot = off.screenshot() as ShotResult.None
        assertEquals(NoShot.UNAVAILABLE, shot.why)
        var thrown: Exception? = null
        try { off.tree() } catch (e: com.akshatgg.buddy.core.BuddyError) { thrown = e }
        assertEquals("no_accessibility", (thrown as com.akshatgg.buddy.core.BuddyError).code)
    }
}
