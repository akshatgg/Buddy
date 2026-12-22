package com.akshatgg.buddy.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The early writing down (src/renderer/panel/voice-early.js, test/voice-early.test.js), on the phone. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceEarlyTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/early-cases.json").readText()).jsonObject

    private val loud = 0.2
    private val soft = 0.009
    private val room = 0.002

    @Test fun theNumbersAreTheOnesTheJavaScriptHas() {
        val n = root.getValue("constants").jsonObject
        assertEquals(n.getValue("pauseMs").jsonPrimitive.long, VoiceEarly.PAUSE_MS)
        assertEquals(n.getValue("minSpeechMs").jsonPrimitive.long, VoiceEarly.MIN_SPEECH_MS)
        assertEquals(n.getValue("maxRuns").jsonPrimitive.int, VoiceEarly.MAX_RUNS)
        assertEquals(n.getValue("waitMs").jsonPrimitive.long, VoiceEarly.WAIT_MS)
        assertEquals(1, VoiceEarly.MAX_RUNS)
    }

    @Test fun theGateAnswersEveryRunAsTheJavaScriptDoes() {
        val runs = root.getValue("runs").jsonArray.map { it.jsonObject }
        assertTrue(runs.size >= 10)
        for (run in runs) {
            val gate = EarlyGate()
            val name = run.getValue("name").jsonPrimitive.content
            for (f in run.getValue("feeds").jsonArray.map { it.jsonObject }) {
                val level = f.getValue("level").let { if (it is JsonNull) Double.NaN else it.jsonPrimitive.double }
                val ms = f.getValue("ms").jsonPrimitive.long
                val event = f.getValue("event").let { if (it is JsonNull) null else it.jsonPrimitive.content }
                assertEquals("$name at $ms", event, gate.feed(level, ms)?.name?.lowercase())
                assertEquals("$name valid at $ms", f.getValue("valid").jsonPrimitive.boolean, gate.valid)
            }
        }
    }

    @Test fun theGateAnswersTheJavaScriptsFeedsWithTheirOptions() {
        val cases = root.getValue("gate").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 10)
        for (c in cases) {
            val name = c.getValue("name").jsonPrimitive.content
            val o = c.getValue("options").jsonObject
            val gate = EarlyGate(
                o["pauseMs"]?.jsonPrimitive?.long ?: VoiceEarly.PAUSE_MS,
                o["minSpeechMs"]?.jsonPrimitive?.long ?: VoiceEarly.MIN_SPEECH_MS,
                o["maxRuns"]?.jsonPrimitive?.int ?: VoiceEarly.MAX_RUNS,
            )
            val feeds = c.getValue("feeds").jsonArray.map { it.jsonArray }
            val expect = c.getValue("expect").jsonArray.map { it.jsonObject }
            assertEquals(name, feeds.size, expect.size)
            feeds.forEachIndexed { i, f ->
                // JSON has no NaN: a level or a time that is not a number is null, and the gate ignores the feed either way.
                val level = f[0].let { if (it is JsonNull) Double.NaN else it.jsonPrimitive.double }
                val ms = f[1].let { if (it is JsonNull) null else it.jsonPrimitive.long }
                val event = if (ms == null) gate.feed(Double.NaN, 0) else gate.feed(level, ms)
                val want = expect[i].getValue("event").let { if (it is JsonNull) null else it.jsonPrimitive.content }
                assertEquals("$name feed $i", want, event?.name?.lowercase())
                assertEquals("$name valid at $i", expect[i].getValue("valid").jsonPrimitive.boolean, gate.valid)
            }
        }
    }

    @Test fun everyWayAListeningEndsIsJudgedAsTheJavaScriptDoes() {
        val ends = root.getValue("endOf").jsonArray.map { it.jsonObject }
        assertTrue(ends.size >= 50)
        for (c in ends) {
            val why = c.getValue("why").jsonPrimitive.content
            val e = c.getValue("expect").jsonObject
            val say = e.getValue("say").let { if (it is JsonNull) null else it.jsonPrimitive.content }
            val got = VoiceEarly.endOf(why, c.getValue("heardVoice").jsonPrimitive.boolean, c.getValue("heardAny").jsonPrimitive.boolean)
            assertEquals("$why $c", EarlyEnd(e.getValue("send").jsonPrimitive.boolean, say), got)
        }
    }

    // ---- the whole: the gate, the audio taken, the writing down ----

    private class Fake(val answers: List<suspend () -> String> = emptyList(), var audio: ByteArray? = byteArrayOf(1, 2)) {
        val calls = ArrayList<ByteArray>()
        var taken = 0
        suspend fun transcribe(a: ByteArray): String {
            calls += a
            return answers.getOrNull(calls.size - 1)?.invoke() ?: "open chrome"
        }
        fun snapshot(): ByteArray? { taken++; return audio }
    }

    private fun TestScope.early(f: Fake, waitMs: Long = 50) = Early(this, f::snapshot, f::transcribe, waitMs)
    private fun Early.speak(to: Long, from: Long = 100) { var ms = from; while (ms <= to) { feed(loud, ms); ms += 100 } }
    private fun Early.hush(from: Long, to: Long) { var ms = from; while (ms <= to) { feed(room, ms); ms += 100 } }

    @Test fun aPauseStartsOneEarlyWritingDownAndQuietToTheEndMakesItsWordsTheAnswerOnce() = runTest {
        val f = Fake()
        val e = early(f)
        e.speak(1500, 600); e.hush(1600, 2400)
        runCurrent()
        assertEquals(1, f.calls.size)
        assertEquals(listOf<Byte>(1, 2), f.calls[0].toList())
        assertEquals("open chrome", e.take())
        assertNull("the words are handed over once", e.take())
        assertEquals("no second request", 1, f.calls.size)
    }

    @Test fun talkingAgainMeansNoEarlyWordsAndTheRecordingIsTakenOnlyOnce() = runTest {
        val f = Fake()
        val e = early(f)
        e.speak(1500, 600); e.hush(1600, 2100)
        runCurrent()
        e.speak(2400, 2200) // they went on
        assertNull(e.take())
        assertEquals("the early request was made, and thrown away", 1, f.calls.size)
        assertEquals(1, f.taken)
    }

    @Test fun anEarlyRunDroppedBeforeItsRecordingWasWrittenDownNeverCallsTheServer() = runTest {
        val f = Fake()
        val e = early(f)
        e.speak(1500, 600); e.hush(1600, 2100)
        e.speak(2400, 2200) // before the run's coroutine got to go
        assertNull(e.take())
        assertEquals(0, f.calls.size)
    }

    @Test fun anEarlyRunThatFailedOrCameBackWithNothingIsNoAnswer() = runTest {
        for (answer in listOf<suspend () -> String>({ "  " }, { "" }, { throw IllegalStateException("net") })) {
            val f = Fake(listOf(answer))
            val e = early(f)
            e.speak(1500, 600); e.hush(1600, 2400)
            assertNull(e.take())
        }
    }

    @Test fun anEarlyRunStillOnItsWayWhenListeningEndsIsWaitedForButNotForEver() = runTest {
        val slow = CompletableDeferred<String>()
        val e = early(Fake(listOf({ slow.await() })), waitMs = 30)
        e.speak(1500, 600); e.hush(1600, 2400)
        val taking = async { e.take() }
        advanceTimeBy(31)
        assertNull("too slow: the whole recording is written down instead", taking.await())
        slow.complete("late") // coming back later changes nothing
        runCurrent()
        val fast = CompletableDeferred<String>()
        val g = early(Fake(listOf({ fast.await() })), waitMs = 1_000)
        g.speak(1500, 600); g.hush(1600, 2400)
        val on = async { g.take() }
        runCurrent()
        fast.complete("on time")
        assertEquals("on time", on.await())
    }

    @Test fun wordsThatComeBackAfterTheRunWasDroppedAreNeverUsed() = runTest {
        val slow = CompletableDeferred<String>()
        val e = early(Fake(listOf({ slow.await() })), waitMs = 1_000)
        e.speak(1500, 600); e.hush(1600, 2100)
        runCurrent()
        e.speak(2300, 2200)
        slow.complete("only the first half")
        assertNull(e.take())
    }

    @Test fun cancelThrowsTheEarlyWordsAwayAndNoSnapshotMeansNoRequest() = runTest {
        val f = Fake()
        val e = early(f)
        e.speak(1500, 600); e.hush(1600, 2400)
        e.cancel()
        assertNull(e.take())
        val none = Fake(audio = null)
        val n = early(none)
        n.speak(1500, 600); n.hush(1600, 2400)
        assertNull(n.take())
        assertEquals(0, none.calls.size)
    }

    @Test fun aLastLookAtTheEndDropsTheEarlyWordsWhenAWordWasSaidAfterTheFinalLevel() = runTest {
        val e = early(Fake())
        e.speak(1500, 600); e.hush(1600, 2400)
        e.feed(loud, 2450)
        assertNull(e.take())
    }

    @Test fun peekSaysWhereTheEarlyWordsStandWithoutTakingThem() = runTest {
        val slow = CompletableDeferred<String>()
        val e = early(Fake(listOf({ slow.await() })), waitMs = 1_000)
        assertEquals(EarlyState.NONE, e.peek())
        e.speak(1500, 600); e.hush(1600, 2400)
        assertEquals(EarlyState.PENDING, e.peek())
        runCurrent()
        slow.complete("open chrome")
        runCurrent()
        assertEquals(EarlyState.READY, e.peek())
        assertEquals("peeking takes nothing", EarlyState.READY, e.peek())
        e.feed(loud, 2500)
        assertEquals("they went on", EarlyState.NONE, e.peek())
        val failed = early(Fake(listOf({ "" })))
        failed.speak(1500, 600); failed.hush(1600, 2400)
        runCurrent()
        assertEquals(EarlyState.NONE, failed.peek())
    }

    @Test fun maxRunsIsOneSoAfterTheRunWasDroppedNoSecondStarts() = runTest {
        val f = Fake()
        val e = early(f)
        e.speak(1500, 600); e.hush(1600, 2100)
        runCurrent()
        e.speak(3000, 2200); e.hush(3100, 4000)
        assertNull(e.take())
        assertEquals(1, f.calls.size)
    }

    // ---- the words of a listening: early, whole, or whichever is good first ----

    private fun whole(text: String, started: IntArray? = null): suspend () -> Said = { started?.let { it[0]++ }; Said(true, text) }

    @Test fun resolveWordsUsesEarlyWordsThatAreBackAndNeverWritesTheWholeRecordingDown() = runTest {
        val e = early(Fake())
        e.speak(1500, 600); e.hush(1600, 2400)
        runCurrent()
        val started = IntArray(1)
        assertEquals(Said(true, "open chrome"), VoiceEarly.resolveWords(e, whole("whole", started)))
        assertEquals(0, started[0])
    }

    @Test fun resolveWordsWithNoEarlyRunOrADroppedOneWritesTheWholeRecordingDown() = runTest {
        assertEquals(Said(true, "whole"), VoiceEarly.resolveWords(null, whole("whole")))
        assertEquals(Said(true, "whole"), VoiceEarly.resolveWords(early(Fake()), whole("whole")))
        val dropped = early(Fake())
        dropped.speak(1500, 600); dropped.hush(1600, 2400); dropped.feed(loud, 2500)
        assertEquals(Said(true, "whole"), VoiceEarly.resolveWords(dropped, whole("whole")))
    }

    @Test fun anEarlyRunStillOnItsWayDoesNotHoldTheWholeRecordingBack() = runTest {
        val slow = CompletableDeferred<String>()
        val e = early(Fake(listOf({ slow.await() })), waitMs = 5_000)
        e.speak(1500, 600); e.hush(1600, 2400)
        val started = IntArray(1)
        val words = async { VoiceEarly.resolveWords(e, whole("whole recording", started)) }
        runCurrent()
        assertEquals("the whole recording started at once, not after the early wait", 1, started[0])
        assertEquals(Said(true, "whole recording"), words.await())
        slow.complete("late")
    }

    @Test fun theEarlyWordsComingBackFirstAreUsed() = runTest {
        val slowWhole = CompletableDeferred<Said>()
        val fastEarly = CompletableDeferred<String>()
        val e = early(Fake(listOf({ fastEarly.await() })), waitMs = 5_000)
        e.speak(1500, 600); e.hush(1600, 2400)
        val words = async { VoiceEarly.resolveWords(e) { slowWhole.await() } }
        runCurrent()
        fastEarly.complete("early")
        assertEquals(Said(true, "early"), words.await())
    }

    @Test fun aFailedWholeRecordingWaitsForTheEarlyWordsAndBothFailingGivesTheWholeOnesAnswer() = runTest {
        val early1 = CompletableDeferred<String>()
        val a = early(Fake(listOf({ early1.await() })), waitMs = 5_000)
        a.speak(1500, 600); a.hush(1600, 2400)
        val busy = Said(false, error = IllegalStateException("busy"))
        val words = async { VoiceEarly.resolveWords(a) { busy } }
        runCurrent()
        early1.complete("early saved it")
        assertEquals(Said(true, "early saved it"), words.await())

        val early2 = CompletableDeferred<String>()
        val b = early(Fake(listOf({ early2.await() })), waitMs = 5_000)
        b.speak(1500, 600); b.hush(1600, 2400)
        val both = async { VoiceEarly.resolveWords(b) { busy } }
        runCurrent()
        early2.complete("")
        assertEquals(busy, both.await())
    }

    @Test fun theyOnlySpokeAgainWhileTheEarlyRunWasOutSoOnlyTheWholeRecordingCounts() = runTest {
        val slow = CompletableDeferred<String>()
        val e = early(Fake(listOf({ slow.await() })), waitMs = 5_000)
        e.speak(1500, 600); e.hush(1600, 2400)
        runCurrent()
        e.feed(loud, 2500)
        val words = async { VoiceEarly.resolveWords(e, whole("whole")) }
        slow.complete("only the first half")
        assertEquals(Said(true, "whole"), words.await())
        assertFalse(slow.isCancelled)
    }
}
