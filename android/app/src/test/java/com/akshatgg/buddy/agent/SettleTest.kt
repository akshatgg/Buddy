package com.akshatgg.buddy.agent

import android.view.accessibility.AccessibilityEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SettleRulesTest {
    private val buddy = "com.akshatgg.buddy"
    private fun counts(e: ScreenEvent, from: String?, want: String? = "app", keyboard: String? = "kb") =
        Settle.counts(e, from, want, buddy, keyboard)

    @Test fun theFiveKindsOfEventForTheAppCount() {
        for (e in listOf(ScreenEvent.CONTENT_CHANGED, ScreenEvent.STATE_CHANGED, ScreenEvent.WINDOWS_CHANGED, ScreenEvent.SCROLLED, ScreenEvent.FOCUSED)) {
            assertTrue(e.name, counts(e, "app"))
        }
    }

    @Test fun clicksAndTypingAreNotChangesThemselves() {
        assertFalse(counts(ScreenEvent.CLICKED, "app"))
        assertFalse(counts(ScreenEvent.TEXT_CHANGED, "app"))
        assertFalse(counts(ScreenEvent.OTHER, "app"))
    }

    @Test fun buddysOwnEventsNeverCount() {
        assertFalse(counts(ScreenEvent.CONTENT_CHANGED, buddy))
        assertFalse(counts(ScreenEvent.STATE_CHANGED, buddy, want = null))
    }

    @Test fun anotherAppsContentDoesNotCountButAWindowOpeningDoes() {
        assertFalse(counts(ScreenEvent.CONTENT_CHANGED, "other"))
        assertFalse(counts(ScreenEvent.SCROLLED, "other"))
        assertTrue(counts(ScreenEvent.STATE_CHANGED, "other"))
        assertTrue(counts(ScreenEvent.WINDOWS_CHANGED, "other"))
    }

    @Test fun withNoAppAskedForAnyAppButBuddyCounts() {
        assertTrue(counts(ScreenEvent.CONTENT_CHANGED, "other", want = null))
        assertTrue(counts(ScreenEvent.CONTENT_CHANGED, null, want = "app"))
    }

    @Test fun theKeyboardsWindowCountsButNotItsContent() {
        assertTrue(counts(ScreenEvent.STATE_CHANGED, "kb"))
        assertFalse(counts(ScreenEvent.CONTENT_CHANGED, "kb", want = null))
    }

    @Test fun anAndroidEventTypeBecomesItsKind() {
        assertEquals(ScreenEvent.CLICKED, ScreenEvent.of(AccessibilityEvent.TYPE_VIEW_CLICKED))
        assertEquals(ScreenEvent.LONG_CLICKED, ScreenEvent.of(AccessibilityEvent.TYPE_VIEW_LONG_CLICKED))
        assertEquals(ScreenEvent.SCROLLED, ScreenEvent.of(AccessibilityEvent.TYPE_VIEW_SCROLLED))
        assertEquals(ScreenEvent.WINDOWS_CHANGED, ScreenEvent.of(AccessibilityEvent.TYPE_WINDOWS_CHANGED))
        assertEquals(ScreenEvent.STATE_CHANGED, ScreenEvent.of(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED))
        assertEquals(ScreenEvent.CONTENT_CHANGED, ScreenEvent.of(AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED))
        assertEquals(ScreenEvent.TEXT_CHANGED, ScreenEvent.of(AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED))
        assertEquals(ScreenEvent.OTHER, ScreenEvent.of(AccessibilityEvent.TYPE_ANNOUNCEMENT))
    }
}

class SettleStepTest {
    @Test fun nothingChangedWaitsForTheTimeoutThenSaysNoChange() {
        assertEquals(SettleStep.Wait, Settle.step(now = 1000, startMs = 0, timeoutMs = 1500, quietMs = 150, lastChangeMs = null))
        assertEquals(SettleStep.Done(false, 1500), Settle.step(1500, 0, 1500, 150, null))
    }

    @Test fun aChangeThenQuietIsDoneAndChanged() {
        assertEquals(SettleStep.Wait, Settle.step(now = 400, startMs = 0, timeoutMs = 1500, quietMs = 150, lastChangeMs = 300))
        assertEquals(SettleStep.Done(true, 450), Settle.step(450, 0, 1500, 150, 300))
    }

    @Test fun aChangeThatNeverGoesQuietEndsAtTheTimeoutAsChanged() {
        assertEquals(SettleStep.Done(true, 1500), Settle.step(1500, 0, 1500, 150, 1450))
    }

    @Test fun aChangeBeforeTheWaitBeganAndAlreadyQuietIsDoneAtOnce() {
        assertEquals(SettleStep.Done(true, 5), Settle.step(now = 105, startMs = 100, timeoutMs = 1500, quietMs = 150, lastChangeMs = -200))
    }

    @Test fun timeoutAndQuietAreKeptInTheMacsRange() {
        assertEquals(50, Settle.timeout(1))
        assertEquals(10_000, Settle.timeout(99_999))
        assertEquals(10, Settle.quiet(0))
        assertEquals(3000, Settle.quiet(60_000))
        // a 1 ms timeout is raised to 50 ms: no step is done before that
        assertEquals(SettleStep.Wait, Settle.step(40, 0, 1, 150, null))
        assertEquals(SettleStep.Done(false, 50), Settle.step(50, 0, 1, 150, null))
    }
}

class ChangeLogTest {
    private val any = { _: ScreenEvent, _: String? -> true }

    @Test fun onlyEventsAfterTheMarkAreSeen() {
        val log = ChangeLog()
        log.add(10, ScreenEvent.CONTENT_CHANGED, "app")
        val mark = log.mark()
        assertNull(log.lastSince(mark, any))
        log.add(20, ScreenEvent.SCROLLED, "app")
        log.add(35, ScreenEvent.CONTENT_CHANGED, "app")
        assertEquals(35L, log.lastSince(mark, any))
    }

    @Test fun theFilterPicksWhichEventsCount() {
        val log = ChangeLog()
        val mark = log.mark()
        log.add(10, ScreenEvent.CONTENT_CHANGED, "app")
        log.add(20, ScreenEvent.CONTENT_CHANGED, "other")
        assertEquals(10L, log.lastSince(mark) { _, pkg -> pkg == "app" })
    }

    @Test fun theLogKeepsOnlyTheLatestEntries() {
        val log = ChangeLog(keep = 3)
        val mark = log.mark()
        repeat(10) { log.add(it.toLong(), ScreenEvent.CONTENT_CHANGED, "app") }
        assertEquals(9L, log.lastSince(mark, any))
        assertNull(log.lastSince(mark) { _, _ -> false })
    }
}

class TookOverGuessTest {
    private val buddy = "com.akshatgg.buddy"
    private fun took(g: TookOverGuess, e: ScreenEvent, now: Long, from: String? = "app") = g.check(e, from, now, buddy, "kb")

    @Test fun aClickWhenBuddyIsNotActingIsTheOwner() {
        assertTrue(took(TookOverGuess(), ScreenEvent.CLICKED, 5000))
        assertTrue(took(TookOverGuess(), ScreenEvent.LONG_CLICKED, 5000))
        assertTrue(took(TookOverGuess(), ScreenEvent.TEXT_CHANGED, 5000))
    }

    @Test fun scrollingAndWindowEventsAreNot() {
        for (e in listOf(ScreenEvent.SCROLLED, ScreenEvent.CONTENT_CHANGED, ScreenEvent.STATE_CHANGED, ScreenEvent.FOCUSED, ScreenEvent.OTHER)) {
            assertFalse(e.name, took(TookOverGuess(), e, 5000))
        }
    }

    @Test fun nothingCountsWhileAnActIsInFlight() {
        val g = TookOverGuess()
        g.actStarted()
        assertFalse(took(g, ScreenEvent.CLICKED, 5000))
        g.actEnded(5100)
        assertFalse(took(g, ScreenEvent.CLICKED, 5200))
    }

    @Test fun itWaitsSevenHundredMillisecondsAfterTheLastActEnded() {
        val g = TookOverGuess()
        g.actStarted()
        g.actEnded(1000)
        assertFalse(took(g, ScreenEvent.CLICKED, 1700)) // exactly 700 is not more than 700
        assertTrue(took(g, ScreenEvent.CLICKED, 1701))
    }

    @Test fun aSettleAfterTheActMovesTheWaitOn() {
        val g = TookOverGuess()
        g.actStarted(); g.actEnded(1000)
        g.actStarted(); g.actEnded(2500) // the settle
        assertFalse(took(g, ScreenEvent.CLICKED, 3000))
        assertTrue(took(g, ScreenEvent.CLICKED, 3300))
    }

    @Test fun buddysOwnAndTheKeyboardsEventsAreNotTheOwner() {
        assertFalse(took(TookOverGuess(), ScreenEvent.CLICKED, 5000, from = buddy))
        assertFalse(took(TookOverGuess(), ScreenEvent.TEXT_CHANGED, 5000, from = "kb"))
        assertFalse(took(TookOverGuess(), ScreenEvent.CLICKED, 5000, from = null))
    }
}

class AgentStopTest {
    @Test fun aRequestWithNoJobIsIgnored() {
        assertFalse(AgentStop.running)
        assertFalse(AgentStop.request(AgentStop.Reason.HEAD))
    }

    @Test fun aRequestWhileAJobRunsIsTaken() {
        AgentStop.jobStarted()
        try {
            assertTrue(AgentStop.running)
            assertTrue(AgentStop.request(AgentStop.Reason.WAKE_WORD))
        } finally {
            AgentStop.jobEnded()
        }
        assertFalse(AgentStop.running)
        AgentStop.jobEnded() // never goes below none
        assertFalse(AgentStop.running)
    }
}

class AgentStopActiveTest {
    @org.junit.Test fun theStateSaysWhetherAJobRunsSoThatTheServiceListensAndForgetsOnlyThen() {
        org.junit.Assert.assertFalse(AgentStop.active.value)
        AgentStop.jobStarted()
        org.junit.Assert.assertTrue(AgentStop.active.value)
        AgentStop.jobStarted()
        AgentStop.jobEnded()
        org.junit.Assert.assertTrue(AgentStop.active.value)
        AgentStop.jobEnded()
        org.junit.Assert.assertFalse(AgentStop.active.value)
        AgentStop.jobEnded() // an extra end never goes below none
        org.junit.Assert.assertFalse(AgentStop.active.value)
    }
}
