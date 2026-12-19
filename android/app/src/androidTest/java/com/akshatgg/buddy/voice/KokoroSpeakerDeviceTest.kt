package com.akshatgg.buddy.voice

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.akshatgg.buddy.core.Shared
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.MemoryKeyValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The natural voice on a device, with the real Kokoro model and a real AudioTrack. The model is put in the app's files dir before
 * the test (tools: adb push, then run-as; its ".ok" holds the SHA-256 in shared.json), so that nothing of 350 MB is downloaded.
 * The numbers go to logcat under "KokoroDevice": no words, only milliseconds.
 */
@RunWith(AndroidJUnit4::class)
class KokoroSpeakerDeviceTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val shared = Shared.load(ctx)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val sentence = "Your meeting with Priya is at three thirty this afternoon, and I have already set a reminder for you now."

    /** The phone's own voice, counting what it was asked to say (and really saying it). */
    private class Phone(private val real: Speaker) : Speaker {
        val said = java.util.Collections.synchronizedList(mutableListOf<String>())
        override suspend fun say(text: String) { said += text; real.say(text) }
        override fun stop() = real.stop()
    }

    /** A real AudioTrack, noting its frames written and played, and when the first sound was handed to it. */
    private class Sink(val rate: Int, private val real: AudioTrackSink = AudioTrackSink(rate)) : PcmSink by real {
        @Volatile var written = 0L
        @Volatile var played = 0L
        override suspend fun drain() { real.drain(); written = real.framesWritten; played = real.framesPlayed() }
    }

    @After fun tearDown() { scope.cancel() }

    private fun natural(root: File, on: Boolean = true): NaturalVoice {
        val model = TtsModelFile(root, shared.ttsModel, RangeDownload::download, AndroidUnmetered(ctx), scope)
        return NaturalVoice(AppSettings(MemoryKeyValue()).also { it.naturalVoiceOn = on }, model, shared.ttsVoices, shared.defaultTtsVoice, shared.ttsModelMb, scope)
    }

    private fun speaker(n: NaturalVoice, phone: Speaker, sinks: MutableList<Sink>, fixed: List<String>, sounds: MutableList<FirstSound>, cache: File) = KokoroSpeaker(
        natural = n, fallback = phone, paths = n.model::paths, loadEngine = { SherpaKokoroEngine(it) },
        newSink = { Sink(it).also { s -> sinks += s } }, cache = LineCache(cache, shared.ttsModel.name), fixedLines = fixed,
        scope = scope, work = Dispatchers.Default, io = Dispatchers.IO, onFirstSound = { sounds += it },
    )

    @Test fun theRealModelSpeaksYesAndASentenceThroughAnAudioTrack() = runBlocking {
        val root = File(ctx.filesDir, "tts-model")
        val n = natural(root)
        assumeTrue("push the model first (see the class comment)", n.model.ready())
        val phone = Phone(object : Speaker { override suspend fun say(text: String) {}; override fun stop() {} })
        val sinks = mutableListOf<Sink>(); val sounds = mutableListOf<FirstSound>()
        val s = speaker(n, phone, sinks, fixed = emptyList(), sounds = sounds, cache = File(ctx.cacheDir, "kokoro-test-cache"))
        for ((name, text) in listOf("Yes?" to "Yes?", "sentence" to sentence)) {
            repeat(4) { run ->
                s.say(text)
                val sink = sinks.last()
                val first = sounds.last()
                Log.i("KokoroDevice", "$name run $run: first sound ${first.ms} ms (${if (first.cold) "engine cold" else "warm"}, ${first.chunks} chunks, first chunk made in ${first.madeMs} ms for ${first.audioMs} ms of speech); frames written ${sink.written}, played ${sink.played}")
                assertTrue("frames were written: $name", sink.written > 0)
                assertTrue("frames were played: $name", sink.played > 0)
            }
        }
        assertTrue("the phone's voice was never used", phone.said.isEmpty())
        assertEquals(8, sounds.size)
        assertEquals("nothing went wrong", null, n.failureKind())
    }

    @Test fun aFixedLineIsMadeOnceThenPlayedFromTheCacheAtOnce() = runBlocking {
        val n = natural(File(ctx.filesDir, "tts-model"))
        assumeTrue("push the model first", n.model.ready())
        val cacheDir = File(ctx.cacheDir, "kokoro-test-cache-fixed").also { it.deleteRecursively() }
        val phone = Phone(object : Speaker { override suspend fun say(text: String) {}; override fun stop() {} })
        val sinks = mutableListOf<Sink>(); val sounds = mutableListOf<FirstSound>()
        val s = speaker(n, phone, sinks, fixed = listOf("Yes?"), sounds = sounds, cache = cacheDir)
        s.say("Yes?") // not kept yet: the phone's voice says it, and the line is made for next time
        assertEquals(listOf("Yes?"), phone.said.toList())
        withTimeout(60_000) { while (!LineCache(cacheDir, shared.ttsModel.name).has(n.voice().id, "Yes?")) delay(100) }
        s.say("Yes?")
        assertEquals(1, phone.said.size)
        assertTrue(sounds.last().fromCache)
        Log.i("KokoroDevice", "Yes? from the cache: first sound ${sounds.last().ms} ms; frames written ${sinks.last().written}, played ${sinks.last().played}")
        assertTrue(sinks.last().played > 0)
    }

    @Test fun withoutTheModelTheLineGoesToThePhonesVoiceAndNothingCrashes() = runBlocking {
        val n = natural(File(ctx.cacheDir, "no-such-tts-model").also { it.deleteRecursively() })
        assertFalse(n.usable())
        val real = TtsSpeaker(ctx)
        val phone = Phone(real)
        val sinks = mutableListOf<Sink>()
        val s = speaker(n, phone, sinks, fixed = listOf("Yes?"), sounds = mutableListOf(), cache = File(ctx.cacheDir, "kokoro-test-cache-none"))
        s.say(sentence)
        s.say("Yes?")
        s.stop()
        assertEquals(listOf(sentence, "Yes?"), phone.said.toList())
        assertTrue("no AudioTrack was made", sinks.isEmpty())
    }
}
