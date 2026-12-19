package com.akshatgg.buddy.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One-word wake phrases heard by the streaming recognizer: the cases of test/hearing-names.test.js, with a recognizer that says what it is told. */
class NameGateTest {
    private val W = 512
    private val MS = 16
    private val none = NameResult(emptyList(), emptyList())

    private class At { var t = 0L }

    /** Feeds `ms` of audio, window by window, speech or not, and answers the spots. */
    private fun feed(gate: NameGate, at: At, ms: Int, speech: Boolean): List<Spot> {
        val spots = ArrayList<Spot>()
        repeat(Math.round(ms * MS / W.toFloat())) {
            at.t += W
            spots += gate.window(FloatArray(W), at.t, speech)
        }
        return spots
    }

    private fun gate(names: List<String>, say: (Int, Int) -> NameResult): Pair<NameGate, FakeParts.FakeRecognizer> {
        val rec = FakeParts.FakeRecognizer(say)
        return NameGate(rec, names) to rec
    }

    @Test fun aLoneNameAfterQuietIsASpotOnceTheVoiceHasBeenQuietAMoment() {
        val (gate, rec) = gate(listOf("max", "buddy")) { fed, _ -> if (fed > 3000) said("MAX") else none }
        val at = At()
        assertEquals(emptyList<Spot>(), feed(gate, at, 1000, false))
        assertEquals("not while the voice goes on: it may become maximum", emptyList<Spot>(), feed(gate, at, 400, true))
        val spots = feed(gate, at, 300, false)
        assertEquals(1, spots.size)
        assertEquals("max", spots[0].keyword)
        assertEquals("asr", spots[0].via)
        assertTrue(spots[0].endSample > 0 && spots[0].endSample <= at.t)
        assertTrue("long enough to check a voice by", spots[0].endSample - spots[0].startSample >= 400 * MS)
        assertTrue("the quiet that follows is given at once", rec.streams.last().fed >= 0.7 * 16000)
    }

    @Test fun maximumAndOtherWordsAreNoSpot() {
        for (text in listOf("MAXIMUM", "MARKS", "BODY", "")) {
            val (gate, _) = gate(listOf("max", "buddy")) { _, _ -> if (text.isEmpty()) none else said(text) }
            val at = At()
            feed(gate, at, 1000, false)
            feed(gate, at, 500, true)
            assertEquals(text, emptyList<Spot>(), feed(gate, at, 400, false))
        }
    }

    @Test fun theNameWithMoreAfterItInTheSameBreathIsASpotWhileTheVoiceGoesOn() {
        val (gate, _) = gate(listOf("max")) { fed, _ -> if (fed > 9000) said("MAX OPEN YOU TUBE") else if (fed > 4000) said("MAX") else none }
        val at = At()
        feed(gate, at, 1000, false)
        val spots = feed(gate, at, 1200, true)
        assertEquals(1, spots.size)
        assertEquals("max", spots[0].keyword)
        assertTrue("the end of the name, not of the request", spots[0].endSample < 0.9 * at.t)
        assertEquals("once per utterance", emptyList<Spot>(), feed(gate, at, 400, false))
    }

    @Test fun aNameInsideASentenceIsNoSpot() {
        val (gate, _) = gate(listOf("max")) { _, _ -> said("I AM AT MAX LEVEL") }
        val at = At()
        feed(gate, at, 1000, false)
        feed(gate, at, 1500, true)
        assertEquals(emptyList<Spot>(), feed(gate, at, 400, false))
        // a name said right after other talk, with only a short pause between, is no wake either
        val (gate2, _) = gate(listOf("max")) { _, n -> if (n == 0) said("HELLO") else said("MAX") }
        val at2 = At()
        feed(gate2, at2, 1000, false)
        feed(gate2, at2, 400, true)
        feed(gate2, at2, 200, false)
        feed(gate2, at2, 300, true)
        assertEquals("a 200 ms pause is not quiet", emptyList<Spot>(), feed(gate2, at2, 400, false))
    }

    @Test fun quietOf500MsBeforeItIsEnoughAndTheStartOfTheAudioCountsAsQuiet() {
        val (gate, _) = gate(listOf("buddy")) { _, _ -> said("BUDDY") }
        val at = At()
        feed(gate, at, 300, true) // the loop has only just started
        assertEquals(1, feed(gate, at, 300, false).size)
        val (gate2, _) = gate(listOf("buddy")) { _, _ -> said("BUDDY") }
        val at2 = At()
        feed(gate2, at2, 300, true)
        feed(gate2, at2, 140, false)
        feed(gate2, at2, 300, true)
        feed(gate2, at2, 300, false)
        // that was the same utterance, 140 ms of pause
        assertEquals(0, gate2.window(FloatArray(W), at2.t + W, false).size)
    }

    @Test fun voiceThatIsNotEligibleCostsNoRecognizerWork() {
        val (gate, rec) = gate(listOf("max")) { _, _ -> said("X") }
        val at = At()
        feed(gate, at, 300, true)
        feed(gate, at, 100, false)
        val before = rec.streams.size
        feed(gate, at, 800, true) // 100 ms after the first: the same utterance, never a start
        assertEquals("no new stream", before, rec.streams.size)
    }

    @Test fun aLongUtteranceThatIsNotTheNameIsLetGoOf() {
        val (gate, rec) = gate(listOf("max")) { _, _ -> said("SOMETHING ELSE ENTIRELY") }
        val at = At()
        feed(gate, at, 1000, false)
        feed(gate, at, 6000, true)
        assertTrue("fed ${rec.streams.last().fed}", rec.streams.last().fed < 3 * 16000 + 3 * W)
    }

    @Test fun resetForgetsTheSegmentAndTheNextVoiceIsAStartAgain() {
        val (gate, rec) = gate(listOf("max")) { _, _ -> said("MAX") }
        val at = At()
        feed(gate, at, 400, true)
        gate.reset()
        assertTrue("the stream of the utterance was let go of", rec.streams.all { it.released })
        val spots = feed(gate, at, 300, true) + feed(gate, at, 300, false)
        assertEquals(1, spots.size)
    }

    @Test fun aFirstWordStillBeingMadeOutIsNotGivenUpOn() {
        val (gate, _) = gate(listOf("max")) { fed, _ -> if (fed < 7000) said("MA") else said("MAX") }
        val at = At()
        feed(gate, at, 1000, false)
        feed(gate, at, 500, true)
        assertEquals(1, feed(gate, at, 300, false).size)
    }

    @Test fun heyMaxAndAGreetingWrittenAnotherWayAreTheNameCalled() {
        for (text in listOf("HEY MAX", "HE MAX", "HI MAX OPEN YOU TUBE", "OK MAX")) {
            val (gate, _) = gate(listOf("max")) { _, _ -> said(text) }
            val at = At()
            feed(gate, at, 1000, false)
            val spots = feed(gate, at, 500, true) + feed(gate, at, 300, false)
            assertEquals(text, 1, spots.size)
            assertEquals(text, "max", spots[0].keyword)
        }
        val (gate, _) = gate(listOf("max")) { _, _ -> said("HEY") }
        val at = At()
        feed(gate, at, 1000, false)
        feed(gate, at, 300, true)
        assertEquals("a greeting alone is not yet anything", emptyList<Spot>(), feed(gate, at, 300, false))
        val (gate2, _) = gate(listOf("max")) { _, _ -> said("HE MAXED OUT") }
        val at2 = At()
        feed(gate2, at2, 1000, false)
        feed(gate2, at2, 800, true)
        assertEquals(emptyList<Spot>(), feed(gate2, at2, 300, false))
    }

    @Test fun aGreetingMushedByTheRoomCountsOnlyWhenTheNameEndsIt() {
        for (text in listOf("THE MAX", "A MAX", "EH MAX", "AY MAX", "ARE MAX")) {
            val (gate, _) = gate(listOf("max")) { _, _ -> said(text) }
            val at = At()
            feed(gate, at, 1000, false)
            assertEquals(text, 1, (feed(gate, at, 500, true) + feed(gate, at, 300, false)).size)
        }
        for (text in listOf("THE MAXIMUM IS TEN", "A MAX OF FIVE", "THE MAX SPEED", "ARE MAX READY", "THE BUDDY SYSTEM")) {
            val (gate, _) = gate(listOf("max", "buddy")) { _, _ -> said(text) }
            val at = At()
            feed(gate, at, 1000, false)
            assertEquals(text, 0, (feed(gate, at, 800, true) + feed(gate, at, 300, false)).size)
        }
        for (text in listOf("YO MAX OPEN CHROME", "OYE MAX VOLUME DOWN", "ARRE MAX STOP")) {
            val (gate, _) = gate(listOf("max")) { _, _ -> said(text) }
            val at = At()
            feed(gate, at, 1000, false)
            assertEquals(text, 1, (feed(gate, at, 800, true) + feed(gate, at, 300, false)).size)
        }
    }

    @Test fun tokensWithTheWordMarkSplitWordsToo() {
        val words = NameGate.wordsOf(listOf("▁HE", "Y", "▁MA", "X"))
        assertEquals(listOf("HEY", "MAX"), words.map { it.text })
        assertEquals(listOf(1, 3), words.map { it.last })
        assertNull(NameGate.findName(emptyList(), setOf("MAX")))
    }

    @Test fun closingTheGateLetsGoOfTheRecognizer() {
        val (gate, rec) = gate(listOf("max")) { _, _ -> said("MAX") }
        gate.close()
        assertTrue(rec.closed)
    }
}
