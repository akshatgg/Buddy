package com.akshatgg.buddy.voice

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
class FollowTest {
    // ---- the window ----

    @Test fun theWindowIsOpenForTwoMinutesAndEveryAnsweredTurnStartsItAgain() = runTest {
        var ended = 0
        val c = Conversation(backgroundScope, onEnd = { ended++ })
        assertFalse(c.on)
        c.begin()
        assertTrue(c.on)
        advanceTimeBy(100_000); runCurrent()
        c.begin() // an answered turn: two more minutes from now
        advanceTimeBy(119_000); runCurrent()
        assertTrue("100 s + 119 s: the second window is still open", c.on)
        advanceTimeBy(2_000); runCurrent()
        assertFalse(c.on)
        assertEquals(1, ended)
    }

    @Test fun endingIsOnceAndAGoodbyeClosesTheWindowAtOnce() = runTest {
        var ended = 0
        val c = Conversation(backgroundScope, onEnd = { ended++ })
        c.end() // nothing was open: nothing to tell
        assertEquals(0, ended)
        c.begin()
        c.end()
        c.end()
        assertFalse(c.on)
        assertEquals(1, ended)
        advanceTimeBy(200_000); runCurrent()
        assertEquals("the old timer does not end it again", 1, ended)
    }

    @Test fun whatATurnDoesToTheWindow() = runTest {
        val c = Conversation(backgroundScope)
        c.turnEnded(TurnEnd.NOTHING, follow = false)
        assertFalse("nothing was made of the words: no window", c.on)
        c.turnEnded(TurnEnd.BUSY, follow = false)
        assertFalse(c.on)
        c.turnEnded(TurnEnd.ANSWERED, follow = false, enabled = false)
        assertFalse("Settings or the ears do not allow it", c.on)
        c.turnEnded(TurnEnd.ANSWERED, follow = false)
        assertTrue(c.on)
        c.turnEnded(TurnEnd.NOTHING, follow = false)
        assertTrue("a request that came to nothing leaves it as it is", c.on)
        c.turnEnded(TurnEnd.IGNORED, follow = true)
        assertTrue("talk that was not for Buddy leaves the window open", c.on)
        c.turnEnded(TurnEnd.STOP, follow = true)
        assertFalse("a goodbye ends it", c.on)
        c.turnEnded(TurnEnd.IGNORED, follow = true)
        assertTrue("a follow-up starts it again", c.on)
        c.turnEnded(TurnEnd.STOP, follow = false)
        assertFalse("a goodbye after the wake phrase ends it too", c.on)
    }

    // ---- a finished sentence ----

    @Test fun aFinishedSentenceIsTwoWordsEndingInAStop() {
        assertTrue(looksComplete("What time is it?"))
        assertTrue(looksComplete("\"Open YouTube.\""))
        assertTrue(looksComplete("Thanks."))
        assertFalse("a pause in the middle of a sentence", looksComplete("Open YouTube and"))
        assertFalse(looksComplete("Open YouTube..."))
        assertFalse(looksComplete("Open YouTube…"))
        assertFalse("one word is no sentence", looksComplete("Hello."))
        assertFalse(looksComplete(null))
        assertFalse(looksComplete(""))
    }

    // ---- a voice in the quiet ----

    /** The voice detector's windows (512 samples) for `ms` of voice, then `quietMs` of quiet, from sample `from`. */
    private fun history(voiceMs: Int, quietMs: Int, from: Long = 0): HearingRules.VadHistory {
        val h = HearingRules.VadHistory(25L * 16000)
        var at = from
        val speech = voiceMs * 16 / 512
        val quiet = quietMs * 16 / 512
        repeat(speech) { h.add(VadWindow(at, at + 512, true)); at += 512 }
        repeat(quiet) { h.add(VadWindow(at, at + 512, false)); at += 512 }
        return h
    }

    @Test fun aVoiceOfASecondFollowedByTwoSecondsOfQuietIsARequest() {
        val r = FollowRequest(0)
        assertEquals(FollowRequest.Verdict.SEND, r.feed(history(1000, 2100), null))
        assertTrue(r.speechMs in 950.0..1050.0)
    }

    @Test fun itKeepsListeningThroughAPauseShorterThanTheQuiet() {
        val r = FollowRequest(0)
        assertEquals(FollowRequest.Verdict.LISTEN, r.feed(history(1000, 1500), null))
    }

    @Test fun aShortVoiceIsSentAsShort() {
        assertEquals("400 ms of voice", FollowRequest.Verdict.SHORT, FollowRequest(0).feed(history(400, 2100), null))
        assertEquals("580 ms of voice", FollowRequest.Verdict.SHORT, FollowRequest(0).feed(history(580, 2100), null))
        assertEquals("600 ms or more is a request", FollowRequest.Verdict.SEND, FollowRequest(0).feed(history(700, 2100), null))
    }

    @Test fun aCoughIsDroppedAfterItsQuiet() {
        assertEquals("under 200 ms of voice is nothing", FollowRequest.Verdict.DROP, FollowRequest(0).feed(history(100, 2100), null))
        assertEquals(FollowRequest.Verdict.DROP, FollowRequest(0).feed(history(190, 2100), null))
    }

    @Test fun aFinishedSentenceWrittenDownEarlyEndsItAfterASecondOfQuiet() {
        assertEquals(FollowRequest.Verdict.SEND, FollowRequest(0).feed(history(1000, 1100), "What time is it?"))
        assertEquals(FollowRequest.Verdict.LISTEN, FollowRequest(0).feed(history(1000, 1100), "What time is"))
        assertEquals(FollowRequest.Verdict.LISTEN, FollowRequest(0).feed(history(1000, 1100), null))
    }

    @Test fun aVoiceThatNeverStopsEndsAtThirtySeconds() {
        val r = FollowRequest(0)
        assertEquals(FollowRequest.Verdict.SEND, r.feed(history(31_000, 0), null))
    }

    @Test fun itFollowsTheHistoryFromWhereItBegan() {
        val r = FollowRequest(16_000) // the recording begins one second in
        val h = history(1000, 2100, from = 16_000)
        assertEquals(FollowRequest.Verdict.SEND, r.feed(h, null))
        assertTrue(r.fedUpTo > 16_000)
    }

    // ---- other sound ----

    private class Focus(var grant: Boolean = true, var throwOn: String? = null) : AudioFocusDucking.FocusPort {
        val log = ArrayList<String>()
        override fun request(): Boolean { log += "request"; if (throwOn == "request") error("no"); return grant }
        override fun abandon() { log += "abandon"; if (throwOn == "abandon") error("no") }
    }

    private class Timers {
        val pending = ArrayList<Pair<Long, () -> Unit>>()
        fun later(ms: Long, run: () -> Unit): AudioFocusDucking.Cancel {
            val item = ms to run
            pending += item
            return AudioFocusDucking.Cancel { pending.remove(item) }
        }
    }

    @Test fun soundIsLoweredOnceAndPutBackOnce() {
        val focus = Focus()
        val duck = AudioFocusDucking(focus, later = Timers()::later)
        duck.lower(); duck.lower()
        duck.restore(); duck.restore()
        assertEquals(listOf("request", "abandon"), focus.log)
    }

    @Test fun puttingBackWhenNothingWasLoweredDoesNothing() {
        val focus = Focus()
        AudioFocusDucking(focus, later = Timers()::later).restore()
        assertEquals(emptyList<String>(), focus.log)
    }

    @Test fun theSwitchOffLowersNothing() {
        val focus = Focus()
        val duck = AudioFocusDucking(focus, enabled = { false }, later = Timers()::later)
        duck.lower(); duck.restore()
        assertEquals(emptyList<String>(), focus.log)
    }

    @Test fun focusThatIsNotGivenIsNothingToPutBack() {
        val focus = Focus(grant = false)
        val duck = AudioFocusDucking(focus, later = Timers()::later)
        duck.lower(); duck.restore()
        assertEquals(listOf("request"), focus.log)
    }

    @Test fun neverThrowsAtTheCaller() {
        val duck = AudioFocusDucking(Focus(throwOn = "request"), later = Timers()::later)
        duck.lower(); duck.restore()
        val other = AudioFocusDucking(Focus(throwOn = "abandon"), later = Timers()::later)
        other.lower(); other.restore()
        other.lower() // and it can be lowered again
    }

    @Test fun aDuckThatIsNeverPutBackEndsByItself() {
        val focus = Focus()
        val timers = Timers()
        val duck = AudioFocusDucking(focus, later = timers::later, maxMs = 45_000)
        duck.lower()
        assertEquals(45_000L, timers.pending.single().first)
        timers.pending.single().second() // the 45 s are up
        assertEquals(listOf("request", "abandon"), focus.log)
    }

    @Test fun loweredPutsItBackWhenTheBlockThrowsOrIsCancelled() = runTest {
        val focus = Focus()
        val duck = AudioFocusDucking(focus, later = Timers()::later)
        try {
            duck.lowered { error("the microphone broke") }
            fail()
        } catch (e: IllegalStateException) { /* expected */ }
        assertEquals(listOf("request", "abandon"), focus.log)
        focus.log.clear()
        val job: Job = launch { duck.lowered { kotlinx.coroutines.awaitCancellation() } }
        runCurrent()
        assertEquals(listOf("request"), focus.log)
        job.cancel()
        runCurrent()
        assertEquals(listOf("request", "abandon"), focus.log)
    }

    // ---- the request listened to lowers other sound, and puts it back however it ends ----

    private class FakeDuck : Ducking {
        val log = ArrayList<String>()
        override fun lower() { log += "lower" }
        override fun restore() { log += "restore" }
    }

    private fun quiet(n: Int) = List(n) { 0.0f to 1_600 }
    private fun voice(n: Int) = List(n) { 0.3f to 1_600 }

    @Test fun aRequestIsListenedToWithOtherSoundLoweredAndPutBackAtTheEnd() = runTest {
        val duck = FakeDuck()
        val taken = RequestTaker(null, { true }, duck).take(FakeMic(voice(5) + quiet(20)), ShortArray(1_600), PcmKeeper(16_000 * 25), 0, 0)
        assertEquals(listOf("lower", "restore"), duck.log)
        assertTrue(taken.wav != null)
    }

    @Test fun otherSoundIsPutBackWhenTheMicrophoneBreaks() = runTest {
        val duck = FakeDuck()
        val broken = object : PcmSource {
            override fun start() = true
            override fun read(into: ShortArray): Int = throw IllegalStateException("the microphone went away")
            override fun stop() {}
        }
        try {
            RequestTaker(null, { true }, duck).take(broken, ShortArray(1_600), PcmKeeper(16_000 * 25), 0, 0)
            fail()
        } catch (e: IllegalStateException) { /* expected */ }
        assertEquals(listOf("lower", "restore"), duck.log)
    }

    @Test fun otherSoundIsPutBackWhenTheListeningIsCancelled() = runTest {
        val duck = FakeDuck()
        var job: Job? = null
        val mic = object : PcmSource {
            var reads = 0
            override fun start() = true
            override fun read(into: ShortArray): Int { if (++reads == 3) job?.cancel(); into.fill(0); return into.size }
            override fun stop() {}
        }
        job = launch {
            try {
                RequestTaker(null, { true }, duck).take(mic, ShortArray(1_600), PcmKeeper(16_000 * 25), 0, 0)
            } catch (e: CancellationException) { throw e }
        }
        runCurrent()
        assertEquals(listOf("lower", "restore"), duck.log)
    }

    // ---- the voice check does not stop the microphone ----

    @Test fun theMicrophoneIsReadWhileACheckRuns() = runBlocking {
        val released = CountDownLatch(1)
        var reads = 0
        val mic = object : PcmSource {
            override fun start() = true
            override fun read(into: ShortArray): Int { if (++reads == 5) released.countDown(); Thread.sleep(2); return into.size }
            override fun stop() {}
        }
        val seen = ArrayList<Int>()
        // a slow check that only answers once the microphone has been read five times: a loop that waits for the check would never get there
        val answer = readWhile(mic, ShortArray(1_600), { seen += it }) { released.await(10, TimeUnit.SECONDS) }
        assertTrue("the check saw the microphone being read", answer)
        assertTrue("at least five reads were kept meanwhile: $seen", seen.size >= 5)
    }

    @Test fun aMicrophoneThatEndsLeavesTheCheckItsTime() = runBlocking {
        val mic = object : PcmSource {
            override fun start() = true
            override fun read(into: ShortArray): Int = -1
            override fun stop() {}
        }
        assertEquals("slow", readWhile(mic, ShortArray(1_600), {}) { Thread.sleep(50); "slow" })
    }
}
