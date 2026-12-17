package com.akshatgg.buddy.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.io.File

/** When listening ends (src/renderer/panel/voice-timing.js, test/voice-timing.test.js). */
class SpeechEndTest {
    private val loud = 0.2f
    private val quiet = 0.01f

    private fun run(end: SpeechEnd, from: Long, to: Long, level: (Long) -> Float): Map<Long, End> {
        val out = LinkedHashMap<Long, End>()
        var ms = from
        while (ms <= to) { out[ms] = end.feed(level(ms), ms); ms += 100 }
        return out
    }

    @Test fun theNumbersAreTheOnesAgreed() {
        assertEquals(0.06f, SpeechEnd.SPEECH_LEVEL, 0f)
        assertEquals(300L, SpeechEnd.MIN_SPEECH_MS)
        assertEquals(250L, SpeechEnd.LEVEL_SPAN_MS)
    }

    @Test fun itKeepsListeningWhileThePersonSpeaks() {
        val end = SpeechEnd()
        assertTrue(run(end, 100, 5_000) { loud }.values.all { it == End.LISTEN })
        assertTrue(end.heardVoice)
    }

    @Test fun oneAndAHalfSecondsOfQuietAfterSpeakingEndsIt() {
        val end = SpeechEnd()
        val out = run(end, 100, 4_000) { if (it in 1_501..2_500) loud else quiet }
        assertEquals(End.LISTEN, out[3_900]); assertEquals(End.DONE, out[4_000]); assertTrue(end.heardVoice)
    }

    @Test fun aShortPauseBetweenWordsDoesNotEndIt() {
        val out = run(SpeechEnd(), 100, 4_500) { if (it <= 1_000 || it in 2_301..3_000) loud else quiet }
        assertTrue(out.filterKeys { it < 4_500 }.values.all { it == End.LISTEN })
        assertEquals(End.DONE, out[4_500])
    }

    @Test fun aLevelAtTheSpeechLevelIsSpeechAndOneUnderTheMinimumBarIsNot() {
        val a = SpeechEnd(); run(a, 100, 300) { SpeechEnd.SPEECH_LEVEL }; assertTrue(a.heardVoice)
        val b = SpeechEnd(); run(b, 100, 3_000) { SpeechEnd.MIN_LEVEL.toFloat() - 0.001f }; assertFalse(b.heardVoice)
    }

    @Test fun tooLittleSoundIsNoiseNotAVoice() {
        val end = SpeechEnd()
        assertTrue(run(end, 100, 7_900) { if (it in 1_001..1_200) loud else quiet }.values.all { it == End.LISTEN })
        assertFalse(end.heardVoice)
        assertEquals(End.NOTHING, end.feed(quiet, 8_000))
    }

    @Test fun shortSoundsThatAddUpTo300MsAreAVoice() {
        val end = SpeechEnd()
        val out = run(end, 100, 2_900) { if (it == 1_000L || it == 1_200L || it == 1_400L) loud else quiet }
        assertTrue(end.heardVoice); assertEquals(End.LISTEN, out[2_800]); assertEquals(End.DONE, out[2_900])
    }

    @Test fun aWordBegunJustBefore8sIsHeardOut() {
        val out = run(SpeechEnd(), 100, 9_800) { if (it in 7_900..8_300) loud else quiet }
        assertEquals(End.LISTEN, out[8_000]); assertEquals(End.LISTEN, out[9_700]); assertEquals(End.DONE, out[9_800])
    }

    @Test fun at60sItIsTooLong() {
        val talking = SpeechEnd()
        val out = run(talking, 100, 60_000) { loud }
        assertEquals(End.LISTEN, out[59_900]); assertEquals(End.TOO_LONG, out[60_000]); assertTrue(talking.heardVoice)
        val out2 = run(SpeechEnd(), 100, 60_000) { if (it % 2_000 < 1_000) loud else quiet }
        assertEquals(End.LISTEN, out2[59_900]); assertEquals(End.TOO_LONG, out2[60_000])
    }

    @Test fun quietAfterSpeechAt60sIsDoneRatherThanTooLong() {
        val end = SpeechEnd(); run(end, 58_000, 58_500) { loud }
        assertEquals(End.DONE, end.feed(quiet, 60_000))
    }

    @Test fun onceItHasEndedItStaysEnded() {
        val done = SpeechEnd(); run(done, 100, 500) { loud }
        assertEquals(End.DONE, done.feed(quiet, 2_000)); assertEquals(End.DONE, done.feed(loud, 2_100))
        val nothing = SpeechEnd()
        assertEquals(End.NOTHING, nothing.feed(quiet, 8_000)); assertEquals(End.NOTHING, nothing.feed(loud, 8_100))
        assertFalse(nothing.heardVoice)
    }

    @Test fun aLongGapWithNoLevelsIsNotTakenForThatMuchSpeech() {
        val end = SpeechEnd()
        assertEquals(End.LISTEN, end.feed(loud, 3_000)); assertFalse(end.heardVoice)
        end.feed(loud, 3_100); assertTrue(end.heardVoice)
    }

    @Test fun aLevelThatIsNotANumberIsQuiet() {
        val end = SpeechEnd()
        var ms = 100L
        while (ms <= 1_000) { assertEquals(End.LISTEN, end.feed(Float.NaN, ms)); ms += 100 }
        assertFalse(end.heardVoice)
    }

    @Test fun theQuietAndTheLongestAreOptions() {
        val end = SpeechEnd(quietMs = 1_200, nothingMs = 8_000, maxMs = 20_000)
        var ms = 0L
        while (ms <= 1_000) { assertEquals(End.LISTEN, end.feed(0.2f, ms)); ms += 100 }
        assertEquals(End.LISTEN, end.feed(0.0f, 2_100))
        assertEquals(End.DONE, end.feed(0.0f, 2_200))
    }

    @Test fun nothingSaidEndsAtNothingMs() {
        val end = SpeechEnd(nothingMs = 8_000)
        assertEquals(End.LISTEN, end.feed(0f, 7_900))
        assertEquals(End.NOTHING, end.feed(0f, 8_000))
        assertFalse(end.heardVoice)
    }

    // ---- the JavaScript's own traces (voice-early-cases.json: timing) ----

    private val cases = Json.parseToJsonElement(File("src/test/resources/voice-early-cases.json").readText()).jsonObject

    @Test fun theNumbersAreTheJavaScriptsOwn() {
        val n = cases.getValue("timingNumbers").jsonObject
        assertEquals(n.getValue("speechLevel").jsonPrimitive.double, SpeechEnd.SPEECH_LEVEL.toDouble(), 1e-6)
        assertEquals(n.getValue("minLevel").jsonPrimitive.double, SpeechEnd.MIN_LEVEL, 0.0)
        assertEquals(n.getValue("floorStart").jsonPrimitive.double, SpeechEnd.FLOOR_START, 0.0)
        assertEquals(n.getValue("floorTimes").jsonPrimitive.double, SpeechEnd.FLOOR_TIMES, 0.0)
        assertEquals(n.getValue("floorRiseMs").jsonPrimitive.double, SpeechEnd.FLOOR_RISE_MS, 0.0)
        assertEquals(n.getValue("quietMs").jsonPrimitive.long, SpeechEnd.QUIET_MS)
        assertEquals(n.getValue("nothingMs").jsonPrimitive.long, SpeechEnd.NOTHING_MS)
        assertEquals(n.getValue("maxMs").jsonPrimitive.long, SpeechEnd.MAX_MS)
        assertEquals(n.getValue("minSpeechMs").jsonPrimitive.long, SpeechEnd.MIN_SPEECH_MS)
    }

    @Test fun everyTraceEndsWhenTheJavaScriptEndsAndHearsWhatItHears() {
        val runs = cases.getValue("timing").jsonArray.map { it.jsonObject }
        assertTrue(runs.size >= 15)
        for (run in runs) {
            val name = run.getValue("name").jsonPrimitive.content
            val o = run.getValue("options").jsonObject
            val end = SpeechEnd(
                o["quietMs"]?.jsonPrimitive?.long ?: SpeechEnd.QUIET_MS,
                o["nothingMs"]?.jsonPrimitive?.long ?: SpeechEnd.NOTHING_MS,
                o["maxMs"]?.jsonPrimitive?.long ?: SpeechEnd.MAX_MS,
            )
            for (f in run.getValue("feeds").jsonArray.map { it.jsonObject }) {
                val level = f.getValue("level").let { if (it is JsonNull) Double.NaN else it.jsonPrimitive.double }
                val ms = f.getValue("ms").jsonPrimitive.long
                val got = end.feed(level, ms)
                val want = when (f.getValue("end").jsonPrimitive.content) { "listen" -> End.LISTEN; "done" -> End.DONE; "nothing" -> End.NOTHING; else -> End.TOO_LONG }
                assertEquals("$name at $ms", want, got)
                assertEquals("$name heard at $ms", f.getValue("heardVoice").jsonPrimitive.boolean, end.heardVoice)
                if (want == End.LISTEN) assertEquals("$name bar at $ms", f.getValue("bar").jsonPrimitive.double, end.bar, 1e-9)
            }
        }
    }

    @Test fun aSoftVoiceInAQuietRoomCountsAndAFanDoesNot() {
        val soft = SpeechEnd()
        run(soft, 100, 3_000) { if (it in 501..1_500) 0.03f else 0.002f }
        assertTrue("0.03 is under the old fixed bar of 0.06, but ten times the room", soft.heardVoice)
        val fan = SpeechEnd()
        run(fan, 100, 20_000) { 0.025f }
        assertFalse("a fan just under the bar is not a voice", fan.heardVoice)
        assertEquals("its level becomes the room, so the bar rises over it", 0.06, fan.bar, 1e-3)
        run(fan, 20_100, 21_000) { 0.04f }
        assertFalse("0.04 was a voice before the fan, and is not now", fan.heardVoice)
    }
}
