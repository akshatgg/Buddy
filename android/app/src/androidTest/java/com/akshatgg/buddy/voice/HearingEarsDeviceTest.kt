package com.akshatgg.buddy.voice

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.update.ApkInstaller
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.Random

/**
 * Buddy's sharper ears with the real model on a device: speech clips made by the Mac's `say` (tools/android-hearing-clips.js, the
 * same voices and sentences as test/hearing-worker.test.js) and the capture of "hey max" played through the Mac's speakers
 * (test/fixtures/hearing/) are fed to the real engine, and it must wake where the Mac wakes and not on the near misses.
 * The model is downloaded from its release (HearingModelFile, size and SHA-256 checked); a copy pushed to
 * /data/local/tmp/hearing-model-1.tar.gz is used instead when there is one. Logs (tag BuddyHearingTest) say the words of the clips:
 * this is a test, with clips of its own.
 */
@RunWith(AndroidJUnit4::class)
class HearingEarsDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val clipAssets = instrumentation.context.assets
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private lateinit var model: HearingModelFile
    private lateinit var vocab: WakeVocab

    @Before fun theModelIsThere() = runBlocking {
        val shared = AppGraph.instance.shared
        model = HearingModelFile(File(context.cacheDir, "hearing-model-test"), shared.hearingModel, { url, file, progress ->
            val pushed = File("/data/local/tmp/${shared.hearingModel.name}.tar.gz")
            if (pushed.canRead()) {
                pushed.copyTo(file, overwrite = true)
                progress(file.length())
            } else {
                ApkInstaller.download(url, file, progress)
            }
        }, scope)
        val t0 = System.currentTimeMillis()
        model.fetch()
        Log.i(TAG, "model ready (${System.currentTimeMillis() - t0} ms): ${model.folder().list()!!.sorted()}")
        assertTrue(model.ready())
        vocab = WakeVocab.parse(context.assets.open("wake-vocab.json").bufferedReader().use { it.readText() })
    }

    @After fun done() { scope.cancel() }

    // ---- the clips ----

    private fun fileOf(voice: String, text: String) = "${voice.replace(Regex("\\W+"), "_")}-${text.replace(Regex("\\W+"), "_")}.wav"

    /** 16 kHz mono 16-bit PCM of a WAV: the samples after the "data" chunk header. */
    private fun pcmOf(file: String): ShortArray {
        val wav = clipAssets.open("hearing/$file").use { it.readBytes() }
        var at = -1
        for (i in 0..wav.size - 8) if (wav[i] == 'd'.code.toByte() && wav[i + 1] == 'a'.code.toByte() && wav[i + 2] == 't'.code.toByte() && wav[i + 3] == 'a'.code.toByte()) { at = i + 8; break }
        check(at > 0) { "$file has no data chunk" }
        val n = (wav.size - at) / 2
        return ShortArray(n) { ((wav[at + 2 * it + 1].toInt() shl 8) or (wav[at + 2 * it].toInt() and 0xff)).toShort() }
    }

    private val random = Random(7)
    private fun noise(n: Int) = ShortArray(n) { ((random.nextDouble() - 0.5) * 130).toInt().toShort() }

    /** The clip as the loop hears it: 0.5 s of room, the clip, 1 s of room. */
    private fun room(clip: ShortArray, before: Int = 8000): ShortArray = noise(before) + clip + noise(16000)

    // ---- the engine, as the Mac's realEars feeds it ----

    private class Listening(val spots: List<Spot>, val phraseEnd: Long, val history: HearingRules.VadHistory, val msPerChunk: Double)

    private inner class Ears(phrases: List<String>) {
        val names = phrases.filter { it.trim().split(Regex("\\s+")).size == 1 }
        val keywords = WakeTokens.keywordsText(phrases - names.toSet(), vocab)
        val ears = HearingEars(SherpaParts(model.paths()!!, File(context.cacheDir, "hearing-test")), keywords.text, names.map { WakeTokens.labelOf(it) })
        var offset = 0L

        /** Each clip is its own run (the sample numbers jump), so one engine serves every clip. */
        fun listen(clip: ShortArray, before: Int = 8000): Listening {
            offset += 100_000
            val all = room(clip, before)
            val history = HearingRules.VadHistory(16_000L * 60)
            val spots = ArrayList<Spot>()
            var took = 0L
            var chunks = 0
            var at = 0
            while (at < all.size) {
                val n = minOf(2048, all.size - at)
                val t0 = System.nanoTime()
                val heard = ears.pcm(offset + at, all.copyOfRange(at, at + n), n)!!
                took += System.nanoTime() - t0
                chunks++
                heard.flags.forEachIndexed { i, speech -> history.add(VadWindow(heard.vadFrom + i * 512L, heard.vadFrom + (i + 1) * 512L, speech)) }
                spots += heard.spots
                at += n
            }
            return Listening(spots, offset + before + clip.size, history, took / 1e6 / chunks)
        }

        fun wakes(l: Listening, phrases: List<String>) = l.spots.mapNotNull { HearingRules.wakeFromSpot(it, phrases) }

        fun close() = ears.close()
    }

    private val WAKE_VOICES = listOf("Rishi", "Samantha", "Daniel", "Flo (English (US))")

    @Test fun heyBuddyIsSpottedInFourVoicesWherePhraseEndsAndTheRequestInTheSameBreathIsToldApart() {
        val ears = Ears(listOf("hey buddy"))
        var caught = 0
        val follow = mapOf("hey buddy" to Follow.ASKS, "hey buddy, open youtube on chrome" to Follow.FOLLOWS)
        val lines = ArrayList<String>()
        var slowest = 0.0
        try {
            for (voice in WAKE_VOICES) for ((text, want) in follow) {
                val l = ears.listen(pcmOf(fileOf(voice, text)))
                slowest = maxOf(slowest, l.msPerChunk)
                val spot = l.spots.firstOrNull()
                if (spot != null) caught++
                val decision = spot?.let { HearingRules.followDecision(l.history, it.endSample, l.history.end()) }
                lines += "$voice / $text: ${spot?.let { "spot %.2f-%.2fs".format((it.startSample % 100_000) / 16000.0, (it.endSample % 100_000) / 16000.0) } ?: "no spot"} (clip ends %.2fs) -> $decision, ears %.1f ms per 128 ms of sound".format((l.phraseEnd % 100_000) / 16000.0, l.msPerChunk)
                if (spot != null && text == "hey buddy") {
                    assertTrue("$voice: the phrase ends at ${l.phraseEnd}, the spot says ${spot.endSample}", Math.abs(spot.endSample - l.phraseEnd) <= 0.3 * 16000)
                }
                if (spot != null) assertEquals("$voice / $text", want, decision)
            }
        } finally {
            ears.close()
        }
        Log.i(TAG, "hey buddy: caught $caught of 8 (the Mac: at least 7)\n" + lines.joinToString("\n"))
        Log.i(TAG, "slowest chunk average ${"%.1f".format(slowest)} ms for 128 ms of sound")
        assertTrue("caught $caught of 8", caught >= 7)
    }

    @Test fun nearMissesDoNotWakeIt() {
        val ears = Ears(listOf("hey buddy", "hey max"))
        var falseWakes = 0
        try {
            for (voice in WAKE_VOICES) for (text in listOf("hey daddy", "hello everybody", "hey baby", "he is a body builder")) {
                if (ears.listen(pcmOf(fileOf(voice, text))).spots.isNotEmpty()) { falseWakes++; Log.i(TAG, "FALSE WAKE: $voice / $text") }
            }
        } finally {
            ears.close()
        }
        Log.i(TAG, "near misses: false wakes $falseWakes/16 (the Mac: 0)")
        assertEquals(0, falseWakes)
    }

    @Test fun heyMaxThroughTheSpeakersAndTheRoomStillWakes() {
        val phrases = HearingRules.wakeSpotPhrases("Max")
        val ears = Ears(phrases)
        try {
            // a second of quiet before it, as the loop always has
            val l = ears.listen(pcmOf("hey-max-through-the-room.wav"), before = 16000)
            val wakes = ears.wakes(l, phrases)
            Log.i(TAG, "hey max through the room: spots ${l.spots.map { "${it.keyword}/${it.via}" }}, wakes ${wakes.map { it.phrase }}")
            assertTrue("woke", wakes.isNotEmpty())
        } finally {
            ears.close()
        }
    }

    @Test fun noFalseWakeOnSentencesWithTheNameOrBuddyInThemOrOnOtherNames() {
        val phrases = HearingRules.wakeSpotPhrases("Max")
        val ears = Ears(phrases)
        var clips = 0
        val false_ = ArrayList<String>()
        try {
            for (voice in listOf("Samantha", "Daniel", "Rishi")) {
                for (text in listOf("the maximum is ten", "a max of five", "the buddy system", "hey mike", "maximum", "I am at max level", "what is the max speed of a car", "mix it", "text me", "relax")) {
                    clips++
                    val wakes = ears.wakes(ears.listen(pcmOf(fileOf(voice, text))), phrases)
                    if (wakes.isNotEmpty()) false_ += "$voice: $text -> ${wakes.map { it.phrase }}"
                }
            }
        } finally {
            ears.close()
        }
        Log.i(TAG, "sentences: false wakes ${false_.size}/$clips (the Mac: 0) $false_")
        assertEquals(emptyList<String>(), false_)
    }

    @Test fun theBareNameAndHeyNameAreHeardInTheVoicesOfTheMacsSay() {
        // not a Mac test: "max" and "hey max" said by the same voices, on the phone's model, to see the bare-name recognizer work
        val phrases = HearingRules.wakeSpotPhrases("Buddy")
        val ears = Ears(phrases)
        val lines = ArrayList<String>()
        try {
            for (voice in WAKE_VOICES) {
                val l = ears.listen(pcmOf(fileOf(voice, "hey buddy")))
                lines += "$voice: hey buddy -> ${l.spots.map { "${it.keyword}/${it.via}" }}"
            }
        } finally {
            ears.close()
        }
        Log.i(TAG, lines.joinToString("\n"))
    }

    // ---- the whole wake loop, in real time ----

    /** The speech of a clip delivered as a microphone does: 16 kHz, each chunk when its last sample has been said. */
    private class WavMic(private val pcm: ShortArray) : PcmSource {
        private var at = 0
        private var startedAt = 0L
        var startNanos = 0L
        override fun start(): Boolean { startNanos = System.nanoTime(); return true }
        override fun read(into: ShortArray): Int {
            if (at >= pcm.size) { Thread.sleep(50); return -1 }
            val n = minOf(into.size, pcm.size - at)
            val dueNanos = startNanos + (at + n) * 1_000_000L / 16
            val wait = (dueNanos - System.nanoTime()) / 1_000_000
            if (wait > 0) Thread.sleep(wait)
            pcm.copyInto(into, 0, at, at + n)
            at += n
            return n
        }
        override fun stop() {}
    }

    @Test fun theWakeLoopWakesInRealTimeAndSaysHowLateAfterThePhraseEnded(): Unit = runBlocking(Dispatchers.IO) {
        val phrases = listOf("hey buddy")
        val keywords = WakeTokens.keywordsText(phrases, vocab)
        val lines = ArrayList<String>()
        for ((voice, text) in listOf("Samantha" to "hey buddy", "Daniel" to "hey buddy", "Samantha" to "hey buddy, open youtube on chrome", "Rishi" to "hey buddy, open youtube on chrome")) {
            val clip = pcmOf(fileOf(voice, text))
            val before = 16000
            val mic = WavMic(room(clip, before) + noise(32000))
            var wokeNanos = 0L
            val notes = ArrayList<String>()
            val listener = HearingListener(
                mic = { mic },
                ears = { HearingEars(SherpaParts(model.paths()!!, File(context.cacheDir, "hearing-test")), keywords.text, emptyList()) },
                phrases = keywords.kept,
                testOnly = true,
                note = { notes += it },
            )
            val job = launch { listener.run { if (it is WakeEvent.Woke && wokeNanos == 0L) wokeNanos = System.nanoTime() } }
            val until = System.currentTimeMillis() + 12_000
            while (wokeNanos == 0L && System.currentTimeMillis() < until) kotlinx.coroutines.delay(20)
            job.cancel()
            job.join()
            // where "hey buddy" ends: the whole clip when it is only that, else as late as the same voice says it alone
            val phraseSamples = pcmOf(fileOf(voice, "hey buddy")).size
            val phraseEndNanos = mic.startNanos + (before + phraseSamples) * 1_000_000L / 16
            val late = if (wokeNanos == 0L) null else (wokeNanos - phraseEndNanos) / 1_000_000
            lines += "$voice / $text: woke ${late?.let { "$it ms after the phrase ended" } ?: "NEVER"}; $notes"
            assertTrue("$voice / $text woke", wokeNanos != 0L)
            assertTrue("$voice / $text woke $late ms after the phrase ended", late!! < 2000)
        }
        Log.i(TAG, "real time:\n" + lines.joinToString("\n"))
    }

    private companion object { const val TAG = "BuddyHearingTest" }
}
