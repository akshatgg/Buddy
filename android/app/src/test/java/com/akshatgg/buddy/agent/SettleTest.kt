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
    private fun event(kind: ScreenEvent, pkg: String? = "app", window: Int = 7, cls: String = "android.widget.Button", text: String = "Send", added: Int = 0, removed: Int = 0, keyboardUp: Boolean = false) =
        EventFacts(kind, pkg, window, cls, text, added, removed, keyboardUp)

    private fun took(g: TookOverGuess, e: EventFacts, now: Long) = g.check(e, now, buddy, "kb")
    private val click = event(ScreenEvent.CLICKED)
    private val typed = event(ScreenEvent.TEXT_CHANGED, cls = "android.widget.EditText", text = "hel", added = 1, keyboardUp = true)

    @Test fun aClickOrATypedLetterWhenBuddyIsNotActingIsTheOwner() {
        assertTrue(took(TookOverGuess(), click, 5000))
        assertTrue(took(TookOverGuess(), event(ScreenEvent.LONG_CLICKED), 5000))
        assertTrue(took(TookOverGuess(), typed, 5000))
    }

    @Test fun scrollingAndWindowEventsAreNot() {
        for (k in listOf(ScreenEvent.SCROLLED, ScreenEvent.CONTENT_CHANGED, ScreenEvent.STATE_CHANGED, ScreenEvent.FOCUSED, ScreenEvent.OTHER)) {
            assertFalse(k.name, took(TookOverGuess(), event(k), 5000))
        }
    }

    @Test fun theClickOfBuddysOwnPressIsBuddysButAnotherOneAtTheSameTimeIsNot() {
        val g = TookOverGuess()
        g.touch(OwnTouch(windowId = 7, className = "android.widget.Button", text = "Send"), 1000)
        assertFalse(took(g, click, 1100)) // the press itself
        assertTrue(took(g, event(ScreenEvent.CLICKED, window = 9), 1100)) // another window: the person
        assertTrue(took(g, event(ScreenEvent.CLICKED, cls = "android.widget.CheckBox", text = "Agree"), 1100)) // another thing in the same window
        assertTrue(took(g, event(ScreenEvent.CLICKED, pkg = "other", window = 9), 1100))
    }

    @Test fun anActsWaitDoesNotSilenceTheRest() {
        // the old rule ignored every event while an act or its settle was running: a tap of the person's own during a 4 s wait was lost
        val g = TookOverGuess()
        g.touch(OwnTouch(windowId = 7, className = "android.widget.Button", text = "Send"), 1000)
        g.actEnded(1050)
        assertTrue(took(g, event(ScreenEvent.CLICKED, window = 8, text = "Cancel"), 2000))
    }

    @Test fun theMatchLastsOnlyAShortWhileAfterTheActEnded() {
        val g = TookOverGuess()
        g.touch(OwnTouch(windowId = 7, className = "android.widget.Button", text = "Send"), 1000)
        g.actEnded(1050)
        assertFalse(took(g, click, 1750)) // 700 ms after
        assertTrue(took(g, click, 1751))
    }

    @Test fun aTapOfBuddysOwnAtAPointMatchesTheWindowsItMayHaveTouched() {
        val g = TookOverGuess()
        g.touch(OwnTouch(pkgs = setOf("app")), 1000)
        assertFalse(took(g, event(ScreenEvent.CLICKED, cls = "android.widget.TextView", text = "Anything"), 1100))
        assertTrue(took(g, event(ScreenEvent.CLICKED, pkg = "other"), 1100))
        g.actEnded(1200)
        assertTrue(took(g, event(ScreenEvent.CLICKED), 2000))
    }

    @Test fun anActThatTouchedNothingKnownSilencesNothing() {
        val g = TookOverGuess()
        g.actEnded(1000) // open_app, a global action: no touch was made
        assertTrue(took(g, click, 1100))
    }

    @Test fun textSetByAnAppIsNotAPersonTyping() {
        val g = TookOverGuess()
        assertFalse(took(g, event(ScreenEvent.TEXT_CHANGED, cls = "android.widget.EditText", text = "123456", added = 6, keyboardUp = true), 5000)) // an OTP filled in whole
        assertFalse(took(g, event(ScreenEvent.TEXT_CHANGED, cls = "android.widget.EditText", text = "Akshat", added = 6, keyboardUp = false), 5000)) // a prefill
        assertFalse(took(g, event(ScreenEvent.TEXT_CHANGED, cls = "android.widget.EditText", text = "h", added = 1, keyboardUp = false), 5000)) // no keyboard up: not typed
        assertTrue(took(g, typed, 5000))
        assertTrue(took(g, event(ScreenEvent.TEXT_CHANGED, cls = "android.widget.EditText", text = "he", removed = 1, keyboardUp = true), 5000)) // a deleted letter
    }

    @Test fun textBuddyPutInIsBuddys() {
        val g = TookOverGuess()
        g.touch(OwnTouch(windowId = 7, className = "android.widget.EditText", text = ""), 1000)
        assertFalse(took(g, typed, 1100))
    }

    @Test fun buddysOwnAndTheKeyboardsEventsAreNotTheOwner() {
        assertFalse(took(TookOverGuess(), event(ScreenEvent.CLICKED, pkg = buddy), 5000))
        assertFalse(took(TookOverGuess(), event(ScreenEvent.TEXT_CHANGED, pkg = "kb", text = "x", added = 1, keyboardUp = true), 5000))
        assertFalse(took(TookOverGuess(), event(ScreenEvent.CLICKED, pkg = null), 5000))
    }

    @Test fun twoOpenTouchesAreBothKnown() {
        val g = TookOverGuess()
        g.touch(OwnTouch(windowId = 7, className = "android.widget.Button", text = "Send"), 1000)
        g.touch(OwnTouch(windowId = 7, className = "android.widget.CheckBox", text = "Agree"), 1010)
        assertFalse(took(g, click, 1100))
        assertFalse(took(g, event(ScreenEvent.CLICKED, cls = "android.widget.CheckBox", text = "Agree"), 1100))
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
