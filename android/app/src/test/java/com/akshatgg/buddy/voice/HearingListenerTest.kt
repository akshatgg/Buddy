package com.akshatgg.buddy.voice

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The wake loop with the sharper ears (HearingListener): the ears are scripted, and the microphone is a FakeMic whose voice is
 * loud chunks of 100 ms. The scripted voice detector says voice for every window the FakeMic made loud, so what the loop decides
 * is what it would decide on the same audio.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HearingListenerTest {
    private val PHRASES = listOf("hey rahul", "hey buddy")
    private val hit = KwsHit("hey_buddy", listOf(0.64, 0.96, 1.12))

    private fun quiet(n: Int) = List(n) { 0.0f to 1_600 }
    private fun voice(n: Int) = List(n) { 0.3f to 1_600 }

    /** A voice detector that follows the loudness the FakeMic gave each window. */
    private class Scripted {
        val parts: FakeParts
        constructor(window: Int?, key: KwsHit? = null, throwOn: String? = null) {
            parts = FakeParts(spotAt = { if (it == window) key else null }, speechAt = { false }, throwOn = throwOn)
        }
    }

    /** Ears whose spotter answers at window `at` (1-based), and whose voice detector reads the loudness of the window itself. */
    private fun partsHearing(at: Int?, key: KwsHit? = hit, throwOn: String? = null): EarsParts = object : EarsParts {
        val base = FakeParts(spotAt = { if (it == at) key else null }, throwOn = throwOn)
        override fun keywords(text: String, numbers: KwsNumbers) = base.keywords(text, numbers)
        override fun vad(numbers: VadNumbers): VadPort = object : VadPort {
            override fun feed(window: FloatArray) = window[0] > 0.1f
            override fun reset() {}
            override fun close() {}
        }
        override fun names() = base.names()
    }

    private fun listener(
        mics: MutableList<FakeMic>,
        makeMic: () -> FakeMic,
        parts: EarsParts,
        notes: MutableList<String> = ArrayList(),
        built: MutableList<HearingEars> = ArrayList(),
        testOnly: Boolean = false,
        check: ((ShortArray?) -> Boolean)? = null,
        canAsk: () -> Boolean = { false },
        ask: suspend () -> Unit = {},
        paused: () -> Boolean = { false },
        silenced: () -> Boolean = { false },
    ) = HearingListener(
        mic = { makeMic().also { mics.add(it) } },
        ears = { HearingEars(parts, "kw", emptyList()).also { built.add(it) } },
        phrases = PHRASES,
        paused = paused, silenced = silenced, testOnly = testOnly, check = check, checkOn = kotlinx.coroutines.Dispatchers.Unconfined, canAsk = canAsk, ask = ask,
        note = { notes.add(it) },
    )

    private suspend fun kotlinx.coroutines.test.TestScope.collect(l: HearingListener, events: MutableList<WakeEvent>) = launch { l.run { events.add(it) } }

    @Test fun aWakeWithTheRequestInTheSameBreathStartsALittleBeforeThePhrase() = runTest {
        // 2.4 s of talk: the spotter answers at window 72 (2.304 s), so the phrase ended at 2.304 s - 250 ms; the voice goes on to 3.6 s
        val mics = ArrayList<FakeMic>()
        val mic = FakeMic(quiet(10) + voice(26) + quiet(20))
        val notes = ArrayList<String>()
        val events = ArrayList<WakeEvent>()
        val job = collect(listener(mics, { mic }, partsHearing(72), notes), events)
        runCurrent()
        job.cancel()
        assertEquals(2, events.size)
        assertTrue(events[0] is WakeEvent.Woke)
        val wav = (events[1] as WakeEvent.Request).wav!!
        // the request begins 150 ms before the phrase did: the phrase's end is a guess, and the name is taken off the words afterwards
        val begin = 72 * 512L - 250 * 16 - (0.48 * 16000).toLong() - 150 * 16 - 150 * 16
        // the quiet that ends a request is 1.2 s after the last voice (chunk 36): the recording is from the phrase end to chunk 48
        assertEquals("from before the phrase to where the quiet ended it", 44 + (48 * 1_600L - begin).toInt() * 2, wav.size)
        assertTrue("timings only, numbers and no words: $notes", notes.size == 2 && notes.all { l -> l.none { it == '"' } && !l.contains("buddy") })
        assertTrue(notes[1].contains("request follows"))
    }

    @Test fun aWakeAloneAsksYesAndTakesTheRequestAfterItOnANewMicrophone() = runTest {
        val mics = ArrayList<FakeMic>()
        val queue = mutableListOf(FakeMic(quiet(5) + voice(8) + quiet(30)), FakeMic(voice(10) + quiet(20)))
        var asked = 0
        val events = ArrayList<WakeEvent>()
        val job = collect(listener(mics, { if (queue.isEmpty()) FakeMic(quiet(10)) else queue.removeAt(0) }, partsHearing(45), canAsk = { true }, ask = { asked++ }), events)
        runCurrent()
        advanceTimeBy(300)
        runCurrent()
        job.cancel()
        assertEquals(1, asked)
        assertTrue(events[0] is WakeEvent.Woke)
        assertNotNull((events[1] as WakeEvent.Request).wav)
        assertTrue("the first microphone was let go of before Yes? was said", mics[0].stopped)
    }

    @Test fun aWakeAloneWithNobodyToAskGoesToTheRequestWithNothingInIt() = runTest {
        val mics = ArrayList<FakeMic>()
        val mic = FakeMic(quiet(5) + voice(8) + quiet(60))
        val events = ArrayList<WakeEvent>()
        val job = collect(listener(mics, { mic }, partsHearing(45)), events)
        runCurrent()
        job.cancel()
        assertTrue(events[0] is WakeEvent.Woke)
        assertNull((events[1] as WakeEvent.Request).wav)
    }

    @Test fun testOnlyGivesWokeOncePerPhraseAndNoRequest() = runTest {
        val mics = ArrayList<FakeMic>()
        val mic = FakeMic(quiet(10) + voice(12) + quiet(40))
        val events = ArrayList<WakeEvent>()
        // the spotter hears it twice in a row (windows 56 and 57): one phrase
        val parts = object : EarsParts {
            val inner = partsHearing(null)
            override fun keywords(text: String, numbers: KwsNumbers): KeywordPort {
                val k = FakeParts(spotAt = { if (it == 56 || it == 57) hit else null }).keywords(text, numbers)
                return k
            }
            override fun vad(numbers: VadNumbers) = inner.vad(numbers)
            override fun names() = null
        }
        val job = collect(listener(mics, { mic }, parts, testOnly = true), events)
        runCurrent()
        job.cancel()
        assertEquals(1, events.size)
        assertTrue(events[0] is WakeEvent.Woke)
    }

    @Test fun aNoFromTheCheckIsSilenceAndTestItSaysNotYou() = runTest {
        for (testOnly in listOf(false, true)) {
            val mics = ArrayList<FakeMic>()
            val mic = FakeMic(quiet(10) + voice(26) + quiet(20))
            val events = ArrayList<WakeEvent>()
            val job = collect(listener(mics, { mic }, partsHearing(72), testOnly = testOnly, check = { false }), events)
            runCurrent()
            job.cancel()
            assertEquals(if (testOnly) listOf<WakeEvent>(WakeEvent.NotYou) else emptyList<WakeEvent>(), events)
            assertEquals("the loop went on listening to the end", 56, mic.reads)
        }
    }

    @Test fun aYesFromTheCheckGetsThePhrasesOwnAudio() = runTest {
        val mics = ArrayList<FakeMic>()
        val mic = FakeMic(quiet(10) + voice(26) + quiet(20))
        val events = ArrayList<WakeEvent>()
        var seen: ShortArray? = null
        val job = collect(listener(mics, { mic }, partsHearing(72), check = { seen = it; true }), events)
        runCurrent()
        job.cancel()
        assertEquals(2, events.size)
        assertNotNull(seen)
        assertEquals(seen!!.size, (events[0] as WakeEvent.Woke).phrase!!.size)
        // the span is the spotted phrase (0.48 s of token times, and the lead before it: 0.63 s) and 0.1 s on each side
        assertEquals(13_280, seen!!.size)
    }

    @Test fun theEarsLoadOnceAndStayLoadedWhileTheMicrophoneIsLetGoOf() = runTest {
        val mics = ArrayList<FakeMic>()
        val built = ArrayList<HearingEars>()
        var checks = 0
        val job = launch {
            listener(mics, { FakeMic(quiet(100)) }, partsHearing(null), built = built, paused = { checks++ in 3..7 }).run { }
        }
        runCurrent()
        advanceTimeBy(5_000)
        runCurrent()
        job.cancel()
        assertEquals(1, built.size)
        assertTrue("the microphone came back", mics.size >= 2)
    }

    @Test fun aSilencedMicIsNotFed() = runTest {
        val mics = ArrayList<FakeMic>()
        var checks = 0
        val built = ArrayList<HearingEars>()
        val job = launch { listener(mics, { FakeMic(quiet(30)) }, partsHearing(null), built = built, silenced = { checks++ in 5..14 }).run { } }
        runCurrent()
        job.cancel()
        assertEquals(1, mics.size)
        assertEquals(1, built.size)
    }

    @Test fun earsThatWillNotLoadOrBreakAreAFailureTheCallerGoesToVoskFor() = runTest {
        for (what in listOf("spotter", "run")) {
            var failure: Throwable? = null
            val job = launch {
                try { listener(ArrayList(), { FakeMic(quiet(30)) }, partsHearing(null, throwOn = what)).run { } } catch (e: HearingFailed) { failure = e }
            }
            runCurrent()
            job.cancel()
            assertNotNull(what, failure)
            assertEquals(if (what == "run") "run" else "load", (failure as HearingFailed).what)
        }
    }

    @Test fun aMicThatCannotStartIsRetriedBeforeTheEarsAreLoaded() = runTest {
        var loaded = 0
        val l = HearingListener({ FakeMic(emptyList(), starts = false) }, { loaded++; fail(); throw IllegalStateException() }, PHRASES)
        val job = launch { l.run { } }
        runCurrent()
        job.cancel()
        assertEquals(0, loaded)
    }
}
