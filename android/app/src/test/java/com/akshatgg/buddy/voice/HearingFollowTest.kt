package com.akshatgg.buddy.voice

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Conversation mode in the wake loop (HearingListener's `follow`), the lowered sound around a request, the request that begins
 * a little before the phrase, and the voice check that does not stop the microphone. The ears are scripted and the microphone
 * is a FakeMic whose voice is loud chunks of 100 ms (the scripted voice detector says voice for the loud ones).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HearingFollowTest {
    private val PHRASES = listOf("hey rahul", "hey buddy")
    private val hit = KwsHit("hey_buddy", listOf(0.64, 0.96, 1.12))

    private fun quiet(n: Int) = List(n) { 0.0f to 1_600 }
    private fun voice(n: Int) = List(n) { 0.3f to 1_600 }

    private fun parts(spotWindow: Int? = null): EarsParts = object : EarsParts {
        val base = FakeParts(spotAt = { if (it == spotWindow) hit else null })
        override fun keywords(text: String, numbers: KwsNumbers) = base.keywords(text, numbers)
        override fun vad(numbers: VadNumbers): VadPort = object : VadPort {
            override fun feed(window: FloatArray) = window[0] > 0.1f
            override fun reset() {}
            override fun close() {}
        }
        override fun names() = base.names()
    }

    /** As the real one: putting back when nothing is lowered is nothing (the listener puts back whenever it lets go of anything). */
    private class Duck(val log: MutableList<String>) : Ducking {
        private var down = false
        override fun lower() { if (!down) log += "lower"; down = true }
        override fun restore() { if (down) log += "restore"; down = false }
    }

    private class Setup(val log: MutableList<String> = ArrayList()) {
        val events = ArrayList<WakeEvent>()
        val notes = ArrayList<String>()
        val duck = Duck(log)
    }

    private fun kotlinx.coroutines.test.TestScope.listener(
        setup: Setup,
        mic: PcmSource,
        parts: EarsParts = parts(),
        follow: Conversation? = null,
        check: ((ShortArray?) -> Boolean)? = null,
        early: (suspend (ByteArray) -> String)? = null,
        checkOn: kotlin.coroutines.CoroutineContext = Dispatchers.Unconfined,
        canAsk: () -> Boolean = { false },
    ) = HearingListener(
        mic = { mic }, ears = { HearingEars(parts, "kw", emptyList()) }, phrases = PHRASES,
        check = check, early = early, follow = follow, duck = setup.duck, canAsk = canAsk, checkOn = checkOn,
        note = { setup.notes.add(it) },
    )

    private fun kotlinx.coroutines.test.TestScope.open(): Conversation = Conversation(backgroundScope).also { it.begin() }

    private fun kotlinx.coroutines.test.TestScope.run(l: HearingListener, setup: Setup) {
        val job = launch { l.run { e -> setup.events.add(e); setup.log += "event ${e.javaClass.simpleName}" } }
        runCurrent()
        job.cancel()
    }

    // ---- conversation mode ----

    @Test fun aVoiceWithNoPhraseInTheOpenWindowIsARequestWithTheSoundLoweredAndPutBackBeforeItIsHandedOver() = runTest {
        val s = Setup()
        // quiet, then 1.5 s of voice, then quiet for longer than the 2 s that end a request
        val mic = FakeMic(quiet(5) + voice(15) + quiet(30))
        run(listener(s, mic, follow = open()), s)
        val up = s.events.single() as WakeEvent.FollowUp
        assertNotNull("a recording, as nothing was written down early", up.wav)
        assertEquals(listOf("lower", "restore", "event FollowUp"), s.log)
        // it begins 300 ms before the voice did (the pre-roll): the voice began at sample 8000
        val from = 8_000L - 300 * 16
        val ends = 5 * 1_600L + 15 * 1_600 + 20 * 1_600 // 2 s of quiet after the voice
        val samples = (up.wav!!.size - 44) / 2
        assertTrue("from the pre-roll to the end of the quiet, within a chunk: $samples", kotlin.math.abs(samples - (ends - from)) <= 1_600)
        assertTrue("timings only: ${s.notes}", s.notes.all { l -> l.none { it == '"' } })
    }

    @Test fun withTheWindowClosedAVoiceIsNothing() = runTest {
        val s = Setup()
        run(listener(s, FakeMic(quiet(5) + voice(15) + quiet(30)), follow = Conversation(backgroundScope)), s)
        assertTrue(s.events.isEmpty())
        assertEquals(emptyList<String>(), s.log)
        val t = Setup()
        run(listener(t, FakeMic(quiet(5) + voice(15) + quiet(30)), follow = null), t)
        assertTrue(t.events.isEmpty())
    }

    @Test fun aShortVoiceIsHandedOverFlaggedShortAndALongOneIsNot() = runTest {
        val s = Setup()
        run(listener(s, FakeMic(quiet(5) + voice(4) + quiet(30)), follow = open()), s)
        val up = s.events.single() as WakeEvent.FollowUp
        assertTrue("400 ms of voice is short", up.short)
        assertNotNull(up.wav)
        assertTrue(s.notes.any { it.startsWith("follow: short request heard") })
        val t = Setup()
        run(listener(t, FakeMic(quiet(5) + voice(15) + quiet(30)), follow = open()), t)
        assertFalse((t.events.single() as WakeEvent.FollowUp).short)
    }

    @Test fun aCoughIsDroppedTheSoundIsPutBackAndTheWindowStaysOpen() = runTest {
        val s = Setup()
        val window = open()
        run(listener(s, FakeMic(quiet(5) + voice(1) + quiet(30)), follow = window), s)
        assertTrue("no request: ${s.events}", s.events.isEmpty())
        assertEquals(listOf("lower", "restore"), s.log)
        assertTrue(window.on)
        assertTrue(s.notes.any { it.startsWith("follow: voice dropped") })
    }

    @Test fun aWakePhraseInTheFirstMomentsOfAVoiceIsAWakeAndNotAFollowUp() = runTest {
        val s = Setup()
        // voice from 0.2 s on; the phrase is spotted at window 50 (its end at 1.35 s: inside the 1.8 s that count)
        val mic = FakeMic(quiet(2) + voice(30) + quiet(40))
        run(listener(s, mic, parts(spotWindow = 50), follow = open()), s)
        assertTrue("a wake: $s.events", s.events[0] is WakeEvent.Woke)
        assertTrue(s.events[1] is WakeEvent.Request)
        assertTrue(s.events.none { it is WakeEvent.FollowUp })
        assertEquals("the sound is lowered for the follow-up, then for the request, and put back each time", listOf("lower", "restore", "event Woke", "lower", "restore", "event Request"), s.log)
    }

    @Test fun aWakePhraseLaterInAVoiceIsNotAWakeWhileThatRequestIsHeard() = runTest {
        val s = Setup()
        // the phrase is spotted at window 130 (4.1 s): 4 s into the voice, long after the first 1.8 s
        val mic = FakeMic(quiet(2) + voice(60) + quiet(40))
        run(listener(s, mic, parts(spotWindow = 130), follow = open()), s)
        assertEquals(1, s.events.size)
        assertTrue(s.events[0] is WakeEvent.FollowUp)
    }

    @Test fun onlyMyVoiceStopsAnotherPersonsTalkBeforeAnythingIsWrittenDown() = runTest {
        val s = Setup()
        var written = 0
        var checked: ShortArray? = null
        val mic = FakeMic(quiet(5) + voice(15) + quiet(30))
        run(listener(s, mic, follow = open(), check = { checked = it; false }, early = { written++; "what time is it?" }), s)
        assertTrue(s.events.isEmpty())
        assertEquals("nothing was sent to be written down", 0, written)
        assertNotNull("the start of the voice was checked", checked)
        assertEquals("a second and a half of it", 1_500 * 16, checked!!.size)
        assertEquals(listOf("lower", "restore"), s.log)
    }

    @Test fun theOwnersFollowUpGoesThrough() = runTest {
        val s = Setup()
        run(listener(s, FakeMic(quiet(5) + voice(15) + quiet(30)), follow = open(), check = { true }), s)
        assertTrue(s.events.single() is WakeEvent.FollowUp)
    }

    @Test fun wordsWrittenDownEarlyAreTheRequestAndAFinishedSentenceEndsItSooner() = runTest {
        val s = Setup()
        val mic = FakeMic(quiet(5) + voice(15) + quiet(30))
        var readsThen = 0
        val l = listener(s, mic, follow = open(), early = { "What time is it?" })
        val job = launch { l.run { e -> s.events.add(e); readsThen = mic.reads } }
        runCurrent()
        job.cancel()
        val up = s.events.single() as WakeEvent.FollowUp
        assertEquals("What time is it?", up.words)
        assertNull("nothing is sent twice", up.wav)
        assertTrue("it ended after about a second of quiet, not two: $readsThen chunks read", readsThen < 5 + 15 + 16)
    }

    @Test fun noConversationModeInTestIt() = runTest {
        val s = Setup()
        val l = HearingListener(
            mic = { FakeMic(quiet(5) + voice(15) + quiet(30)) }, ears = { HearingEars(parts(), "kw", emptyList()) }, phrases = PHRASES,
            testOnly = true, follow = open(), duck = s.duck, checkOn = Dispatchers.Unconfined,
        )
        run(l, s)
        assertTrue(s.events.isEmpty())
    }

    @Test fun otherSoundIsPutBackWhenTheListeningIsCancelledInTheMiddleOfAFollowUp() = runTest {
        val s = Setup()
        run(listener(s, FakeMic(quiet(5) + voice(12)), follow = open()), s) // the mic runs out of sound mid-voice: the loop is cancelled
        assertEquals("every lower has its restore", s.log.count { it == "lower" }, s.log.count { it == "restore" })
        assertEquals("restore", s.log.last())
    }

    // ---- the request said in the same breath ----

    @Test fun otherSoundIsLoweredForTheRequestAfterAWakeAndPutBackBeforeItIsHandedOver() = runTest {
        val s = Setup()
        val mic = FakeMic(quiet(10) + voice(26) + quiet(20))
        run(listener(s, mic, parts(spotWindow = 72)), s)
        assertEquals(listOf("event Woke", "lower", "restore", "event Request"), s.log)
    }

    @Test fun theRequestAfterYesIsListenedToWithOtherSoundLowered() = runTest {
        val s = Setup()
        val mics = mutableListOf(FakeMic(quiet(5) + voice(8) + quiet(30)), FakeMic(voice(10) + quiet(20)))
        val l = HearingListener(
            mic = { mics.removeFirstOrNull() ?: FakeMic(quiet(5)) }, ears = { HearingEars(parts(45), "kw", emptyList()) }, phrases = PHRASES,
            canAsk = { true }, ask = { s.log += "yes" }, duck = s.duck, checkOn = Dispatchers.Unconfined,
        )
        val job = launch { l.run { e -> s.events.add(e); s.log += "event ${e.javaClass.simpleName}" } }
        runCurrent()
        advanceTimeBy(300)
        runCurrent()
        job.cancel()
        assertEquals("not lowered for Buddy's own voice", listOf("event Woke", "yes", "lower", "restore", "event Request"), s.log)
    }

    // ---- the voice check does not stop the microphone ----

    @Test fun theMicrophoneIsReadWhileTheVoiceCheckRunsSoNothingOfTheRequestIsLost() = runTest {
        val s = Setup()
        val released = CountDownLatch(1)
        val inner = FakeMic(quiet(10) + voice(26) + quiet(20))
        val decidedAt = AtomicInteger(-1)
        val begun = CountDownLatch(1)
        // the check only answers after the microphone has been read 6 more times: a loop that waits for it would never get there
        val mic = object : PcmSource {
            override fun start() = inner.start()
            override fun read(into: ShortArray): Int {
                // The check begins at read 24, on another thread. A real microphone gives 100 ms of sound per read; this one
                // gives it at once, so from read 30 it waits for the check to begin rather than run out before it has.
                if (inner.reads >= 30) begun.await(10, TimeUnit.SECONDS)
                val n = inner.read(into)
                val at = decidedAt.get()
                if (at >= 0 && inner.reads >= at + 6) released.countDown()
                return n
            }
            override fun stop() = inner.stop()
        }
        val check = { _: ShortArray? ->
            decidedAt.set(inner.reads)
            begun.countDown()
            released.await(10, TimeUnit.SECONDS).also { Thread.sleep(200) } // and answers late, as on a slow machine
        }
        val l = listener(s, mic, parts(spotWindow = 72), check = check, checkOn = Dispatchers.Default)
        val job = launch { l.run { e -> s.events.add(e) } }
        // The check answers on its own thread: wait for its answer to come back.
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        do {
            runCurrent()
            if (s.events.size >= 2) break
            Thread.sleep(5)
        } while (System.nanoTime() < until)
        job.cancel()
        assertTrue("woke although the check was slow: ${s.events}", s.events.firstOrNull() is WakeEvent.Woke)
        val request = s.events[1] as WakeEvent.Request
        assertNotNull(request.wav)
        // at least the recording of a check that answers at once (a fake microphone gives its sound in no time: the real one gives 100 ms per read)
        val t = Setup()
        run(listener(t, FakeMic(quiet(10) + voice(26) + quiet(20)), parts(spotWindow = 72), check = { true }), t)
        assertTrue(request.wav!!.size >= (t.events[1] as WakeEvent.Request).wav!!.size)
    }

    @Test fun aNoFromTheSlowCheckStillIsSilence() = runTest {
        val s = Setup()
        run(listener(s, FakeMic(quiet(10) + voice(26) + quiet(20)), parts(spotWindow = 72), check = { false }), s)
        assertTrue(s.events.isEmpty())
        assertFalse(s.log.contains("lower"))
    }
}
