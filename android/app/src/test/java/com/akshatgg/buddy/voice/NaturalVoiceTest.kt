package com.akshatgg.buddy.voice

import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.MemoryKeyValue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** The switch, the voice choice, the words under it, and when a failure stops a new download or the voice itself. */
@OptIn(ExperimentalCoroutinesApi::class)
class NaturalVoiceTest {
    @get:Rule val tmp = TemporaryFolder()

    private val sha = "abc123"
    private val spec = TtsModelSpec(
        "m", "m.tar.bz2", "https://x", sha, 10, setOf("model.onnx"), emptyList(),
        model = "model.onnx", voices = "voices.bin", tokens = "tokens.txt", dataDir = "espeak-ng-data", lexiconUs = "us.txt", lexiconZh = "zh.txt", sampleRate = 24000,
    )
    private val voices = listOf(TtsVoice("af_heart", 3, "Heart", "Heart (US)"), TtsVoice("bm_george", 26, "George", "George (UK)"))

    private class Net(var on: Boolean = true) : Unmetered {
        override fun now() = on
        override fun watch(listener: () -> Unit): () -> Unit = {}
    }

    private class World(val settings: AppSettings, val model: TtsModelFile, val natural: NaturalVoice, val downloads: () -> Int)

    private fun kotlinx.coroutines.test.TestScope.world(kv: MemoryKeyValue = MemoryKeyValue(), net: Net = Net(), fail: Boolean = false, now: () -> Long = { 1_000L }): World {
        var downloads = 0
        val settings = AppSettings(kv)
        val model = TtsModelFile(File(tmp.root, "tts"), spec, { _, _, _ -> downloads++; if (fail) throw java.io.IOException("offline") }, net, backgroundScope, freeSpace = { Long.MAX_VALUE })
        return World(settings, model, NaturalVoice(settings, model, voices, "af_heart", 350, backgroundScope, now), { downloads })
    }

    private fun modelIsThere() {
        val folder = File(tmp.root, "tts/m")
        for (f in listOf("model.onnx", "voices.bin", "tokens.txt", "us.txt", "zh.txt")) File(folder, f).apply { parentFile!!.mkdirs() }.writeText("x")
        File(folder, "espeak-ng-data").apply { mkdirs() }.let { File(it, "a").writeText("x") }
        File(folder, ".ok").writeText(sha)
    }

    @Test fun itIsOffByDefaultAndTheDefaultVoiceIsHeart() = runTest(UnconfinedTestDispatcher()) {
        val w = world()
        assertFalse(w.natural.on)
        assertFalse(w.natural.usable())
        assertEquals("af_heart", w.natural.voice().id)
        assertEquals(NaturalSection(on = false, ready = false, line = "", problem = false), w.natural.section())
    }

    @Test fun aVoiceNoLongerOnOfferIsTheDefaultOne() = runTest(UnconfinedTestDispatcher()) {
        val w = world()
        w.natural.setVoice("bm_george")
        assertEquals("bm_george", w.natural.voice().id)
        w.natural.setVoice("nobody")
        assertEquals("af_heart", w.natural.voice().id)
        assertNull(w.settings.naturalVoice)
    }

    @Test fun turningItOnGetsTheModelAndOffStopsTheWait() = runTest(UnconfinedTestDispatcher()) {
        val net = Net(on = false)
        val w = world(net = net)
        w.natural.setOn(true)
        assertEquals(TtsModelState.WaitingForWifi, w.model.state.value)
        assertEquals(NaturalLines.WAITING, w.natural.section().line)
        assertEquals(0, w.downloads())
        w.natural.setOn(false)
        assertEquals(TtsModelState.Missing, w.model.state.value)
        assertEquals("", w.natural.section().line)
        assertFalse(w.settings.naturalVoiceOn)
    }

    @Test fun whileGettingItSaysThePercentAndWhileUnpackingAlmostDone() = runTest(UnconfinedTestDispatcher()) {
        val settings = AppSettings(MemoryKeyValue())
        val model = TtsModelFile(File(tmp.root, "tts4"), spec.copy(bytes = 100), { _, _, progress -> progress(50); kotlinx.coroutines.awaitCancellation() }, Net(), backgroundScope, freeSpace = { Long.MAX_VALUE })
        val natural = NaturalVoice(settings, model, voices, "af_heart", 350, backgroundScope)
        natural.setOn(true)
        assertEquals(NaturalSection(on = true, ready = false, line = "Getting the natural voice… 45%", problem = false), natural.section())
        assertEquals(natural.section(), natural.sectionFlow.value)
        assertEquals("Getting the natural voice… almost done", NaturalLines.ALMOST)
        assertTrue(NaturalLines.about(350).contains("350 MB") && NaturalLines.about(350).contains("Wi-Fi"))
    }

    @Test fun aReadyModelMakesItUsableAndRemoveFreesTheSpaceAndSwitchesItOff() = runTest(UnconfinedTestDispatcher()) {
        modelIsThere()
        val w = world()
        w.settings.naturalVoiceOn = true
        assertTrue(w.natural.usable())
        assertEquals(NaturalSection(on = true, ready = true, line = "", problem = false), w.natural.section())
        w.natural.remove()
        assertFalse(File(tmp.root, "tts/m").exists())
        assertFalse(w.natural.usable())
        assertFalse(w.settings.naturalVoiceOn)
    }

    @Test fun anEngineThatWouldNotStartSaysSoAndOnlySwitchingOffAndOnTriesAgain() = runTest(UnconfinedTestDispatcher()) {
        modelIsThere()
        val w = world()
        w.natural.setOn(true)
        w.natural.loadStarted()
        assertTrue("while it starts it is not held against it", w.natural.usable())
        w.natural.loadEnded(false)
        assertFalse(w.natural.usable())
        assertEquals(NaturalSection(true, true, NaturalLines.BROKEN, problem = true), w.natural.section())
        assertEquals("load", w.natural.failureKind())
        // a restart of the app does not forget it either (the failure is saved)
        val again = NaturalVoice(w.settings, w.model, voices, "af_heart", 350, backgroundScope)
        assertFalse(again.usable())
        again.setOn(false); again.setOn(true)
        assertTrue(again.usable())
        assertNull(w.settings.naturalFailure)
    }

    @Test fun aStartThatNeverEndedCountsAsFailed() = runTest(UnconfinedTestDispatcher()) {
        modelIsThere()
        val kv = MemoryKeyValue()
        val w = world(kv)
        w.natural.setOn(true)
        w.natural.loadStarted() // the process died here
        val next = world(kv)
        assertFalse("the voice stays off after a start that killed the app", next.natural.usable())
    }

    @Test fun aSuccessfulStartLeavesNoFailureBehind() = runTest(UnconfinedTestDispatcher()) {
        modelIsThere()
        val w = world()
        w.natural.setOn(true)
        w.natural.loadStarted(); w.natural.loadEnded(true)
        assertNull(w.settings.naturalFailure)
        assertTrue(w.natural.usable())
    }

    @Test fun aDownloadThatFailedIsNotStartedAgainForADayAndAChecksumNever() = runTest(UnconfinedTestDispatcher()) {
        var clock = 1_000L
        val kv = MemoryKeyValue()
        val first = world(kv, fail = true, now = { clock })
        first.natural.setOn(true)
        assertEquals(1, first.downloads())
        assertEquals("network", first.natural.failureKind())
        assertEquals(NaturalLines.FAILED, first.natural.section().line)
        assertTrue(first.natural.section().problem)

        // the next start of the app, an hour later: not tried
        clock += 60 * 60 * 1000L
        val hour = world(kv, fail = true, now = { clock })
        hour.natural.getModel()
        assertEquals(0, hour.downloads())
        assertEquals("failed on an earlier run, and says so", NaturalLines.FAILED, hour.natural.section().line)

        // a day later: tried again
        clock += 24 * 60 * 60 * 1000L
        val day = world(kv, fail = true, now = { clock })
        day.natural.getModel()
        assertEquals(1, day.downloads())

        // a wrong checksum is never tried again by itself
        val bad = AppSettings(MemoryKeyValue()).also { it.naturalVoiceOn = true; it.naturalFailure = "checksum@1" }
        var downloads = 0
        val model = TtsModelFile(File(tmp.root, "tts2"), spec, { _, _, _ -> downloads++ }, Net(), backgroundScope)
        NaturalVoice(bad, model, voices, "af_heart", 350, backgroundScope, { clock + 100L * 24 * 3600 * 1000 }).getModel()
        assertEquals(0, downloads)
    }

    @Test fun getModelDoesNothingWhileItIsOffOrAlreadyThere() = runTest(UnconfinedTestDispatcher()) {
        val off = world()
        off.natural.getModel()
        assertEquals(0, off.downloads())
        modelIsThere()
        val there = world()
        there.settings.naturalVoiceOn = true
        there.natural.getModel()
        assertEquals(0, there.downloads())
    }

    @Test fun noRoomIsSaidWithTheSize() = runTest(UnconfinedTestDispatcher()) {
        val settings = AppSettings(MemoryKeyValue())
        val model = TtsModelFile(File(tmp.root, "tts3"), spec, { _, _, _ -> }, Net(), backgroundScope, freeSpace = { 1 })
        val natural = NaturalVoice(settings, model, voices, "af_heart", 350, backgroundScope)
        natural.setOn(true)
        assertEquals(NaturalLines.noSpace(700), natural.section().line)
        assertTrue(natural.section().problem)
    }
}
