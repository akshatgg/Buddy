package com.akshatgg.buddy.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The ears (src/main/hearing-worker.js makeEars) with the sherpa-onnx pieces scripted: the cases of test/hearing-worker.test.js. */
class HearingEarsTest {
    private val keywords = "▁HE Y ▁BU D D Y @hey_buddy\n"
    private fun pcm(n: Int, value: Int = 1000) = ShortArray(n) { value.toShort() }

    @Test fun startBuildsTheSpotterWithTheKeywordsAndTheTunedNumbersAndTheVoiceDetectorWithTheirs() {
        val parts = FakeParts()
        HearingEars(parts, keywords, emptyList())
        assertEquals(listOf(keywords), parts.keywordTexts)
        assertEquals(KwsNumbers(0.1f, 2.5f, 1, 4), parts.numbers)
        assertEquals(VadNumbers(0.5f, 0.064f, 0.1f, 512), parts.vadNumbers)
    }

    @Test fun aModelThatWillNotLoadIsAFailureAndWhatWasBuiltIsLetGoOf() {
        for (what in listOf("spotter", "vad")) {
            val parts = FakeParts(throwOn = what)
            try { HearingEars(parts, keywords, emptyList()); fail(what) } catch (e: HearingFailed) { assertEquals("load", e.what) }
            if (what == "vad") assertTrue(parts.kws!!.closed)
        }
    }

    @Test fun pcmIsFedAsFloatToTheSpotterAndInWindowsOf512ToTheVoiceDetector_oneAnswerPerChunk() {
        val parts = FakeParts(speechAt = { it in 512 until 1024 })
        val ears = HearingEars(parts, keywords, emptyList())
        val heard = ears.pcm(0, pcm(2048, 16384), 2048)!!
        assertEquals(listOf(512, 512, 512, 512), parts.vad!!.sizes)
        assertEquals(4, parts.kws!!.windows)
        assertEquals(0.5f, parts.kws!!.lastWindow!![0], 0f)
        assertEquals(0L, heard.vadFrom)
        assertEquals(listOf(false, true, false, false), heard.flags)
        assertEquals(emptyList<Spot>(), heard.spots)
    }

    @Test fun aChunkThatIsNotAMultipleOf512CarriesItsRestAndSampleNumbersStayExact() {
        val parts = FakeParts()
        val ears = HearingEars(parts, keywords, emptyList())
        val a = ears.pcm(0, pcm(700), 700)!!
        val b = ears.pcm(700, pcm(400), 400)!!
        assertEquals(listOf(false), a.flags)
        assertEquals(0L, a.vadFrom)
        assertEquals(listOf(false), b.flags)
        assertEquals(512L, b.vadFrom)
        assertEquals("the 76 left over wait for the next chunk", 2, parts.kws!!.windows)
    }

    @Test fun aSpotIsAnsweredWithWhereThePhraseIs() {
        val hit = KwsHit("hey_buddy", listOf(0.64, 0.76, 0.96, 1.08, 1.12, 1.16))
        val parts = FakeParts(spotAt = { if (it == 3) hit else null })
        val ears = HearingEars(parts, keywords, emptyList())
        val heard = ears.pcm(0, pcm(2048), 2048)!!
        val span = HearingRules.spotSpan(1536, hit.timestamps)
        assertEquals(listOf(Spot("hey_buddy", span.startSample, span.endSample)), heard.spots)
    }

    @Test fun theSpotsEndCountsFromTheWindowTheSpotterAnsweredIn() {
        val parts = FakeParts(spotAt = { if (it >= 79) KwsHit("hey_buddy", listOf(1.0, 1.5)) else null })
        val ears = HearingEars(parts, keywords, emptyList())
        val heard = ears.pcm(0, pcm(40960), 40960)!!
        assertEquals("40000 fed is answered at the window ending 40448", 40448L - 250 * 16, heard.spots.first().endSample)
    }

    @Test fun aGapInTheSampleNumbersStartsANewRun() {
        val parts = FakeParts()
        val ears = HearingEars(parts, keywords, emptyList())
        ears.pcm(0, pcm(700), 700)
        val heard = ears.pcm(50000, pcm(1024), 1024)!!
        assertEquals(1, parts.vad!!.resets)
        assertEquals(1, parts.kws!!.resets)
        assertEquals(50000L, heard.vadFrom)
        assertEquals(listOf(false, false), heard.flags)
    }

    @Test fun newRunBeginsAgainAndCloseLetsGoOfEverything() {
        val parts = FakeParts(say = { _, _ -> said("MAX") })
        val ears = HearingEars(parts, keywords, listOf("max"))
        assertTrue(ears.hearsNames)
        ears.newRun()
        assertEquals(1, parts.vad!!.resets)
        ears.close()
        assertTrue(parts.kws!!.closed && parts.vad!!.closed && parts.recognizer!!.closed)
        assertNull("nothing is heard after it", ears.pcm(0, pcm(1024), 1024))
    }

    @Test fun anEngineThatBreaksWhileListeningIsAFailureAndTheEarsClose() {
        val parts = FakeParts(throwOn = "run")
        val ears = HearingEars(parts, keywords, emptyList())
        try { ears.pcm(0, pcm(1024), 1024); fail() } catch (e: HearingFailed) { assertEquals("run", e.what) }
        assertTrue(parts.kws!!.closed && parts.vad!!.closed)
    }

    @Test fun aNameHeardByTheRecognizerIsASpotAfterTheVoiceFlagsOfItsChunk() {
        val word = NameResult(listOf(" MA", "X"), listOf(0.1, 0.2))
        val parts = FakeParts(speechAt = { it in 20000 until 24000 }, say = { _, _ -> word })
        val ears = HearingEars(parts, keywords, listOf("max"))
        ears.pcm(0, pcm(16384), 16384)
        val heard = ears.pcm(16384, pcm(16384), 16384)!!
        assertTrue(heard.flags.any { it })
        val spots = heard.spots
        assertEquals(1, spots.size)
        assertEquals("max", spots[0].keyword)
        assertEquals("asr", spots[0].via)
    }

    @Test fun withOneWordNamesTheEarsBuildARecognizerAndWithoutThemNone() {
        val with = FakeParts(say = { _, _ -> said("") })
        HearingEars(with, keywords, listOf("max"))
        assertNotNull(with.recognizer)
        val without = FakeParts(say = { _, _ -> said("") })
        HearingEars(without, keywords, emptyList())
        assertNull(without.recognizer)
    }

    @Test fun aRecognizerThatWillNotLoadOnlyMeansNoBareNames() {
        val parts = FakeParts(throwOn = "recognizer", say = { _, _ -> said("") })
        val ears = HearingEars(parts, keywords, listOf("max"))
        assertFalse(ears.hearsNames)
        assertEquals(1, ears.pcm(0, pcm(2048), 2048)!!.let { 1 })
        assertEquals(4, parts.vad!!.sizes.size)
    }

    @Test fun healthTriesOnceMoreAndThenGivesUpWithinAMinute() {
        var t = 0L
        val health = HearingHealth { t }
        assertTrue(health.failed())
        t += 61_000
        assertTrue("a failure after a minute is a new first one", health.failed())
        t += 10_000
        assertFalse(health.failed())
        assertTrue(health.gaveUp)
        t += 120_000
        assertFalse("given up for the run", health.failed())
    }
}
