package com.akshatgg.buddy.voice

import com.akshatgg.buddy.TestShared
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the app reads of shared/tts-model.js from shared.json. */
class TtsSharedTest {
    private val shared = TestShared.shared

    @Test fun theModelIsOneFromSherpaOnnxsOwnRelease() {
        val m = shared.ttsModel
        assertTrue(m.url, m.url.startsWith("https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"))
        assertTrue(m.url.endsWith(m.file))
        assertEquals(64, m.sha256.length)
        assertTrue(m.bytes > 100_000_000)
        assertEquals(24000, m.sampleRate)
        assertTrue(m.model in m.keep && m.voices in m.keep && m.tokens in m.keep && m.dataDir in m.keep && m.lexiconUs in m.keep && m.lexiconZh in m.keep)
        assertEquals(listOf(".fst"), m.keepSuffixes)
    }

    @Test fun theVoicesAreTheMacsAndTheDefaultIsHeart() {
        assertEquals("af_heart", shared.defaultTtsVoice)
        assertEquals(listOf("af_heart", "af_bella", "am_michael", "bf_emma", "bm_george", "hf_alpha", "hf_beta", "hm_omega", "hm_psi"), shared.ttsVoices.map { it.id })
        assertEquals(3, shared.ttsVoices.first { it.id == "af_heart" }.sid)
        assertEquals("Heart (US)", shared.ttsVoices.first().label)
    }

    @Test fun theFixedLinesAreTheMacsAndYesIsOne() {
        assertTrue("Yes?" in shared.ttsFixedLines)
        assertTrue(shared.ttsFixedLines.size >= 8)
    }

    @Test fun theSizeIsToTheNearestTenMegabytes() {
        assertEquals(0, shared.ttsModelMb % 10)
        assertTrue(shared.ttsModelMb in 100..1000)
    }
}
