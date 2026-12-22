package com.akshatgg.buddy.voice

import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.MemoryKeyValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** The natural voice's speaker: how it cuts and plays a line, and when it hands the line to the phone's voice instead. */
class KokoroSpeakerTest {
    @get:Rule val tmp = TemporaryFolder()

    private val sha = "abc123"
    private val spec = TtsModelSpec(
        "m", "m.tar.bz2", "https://x", sha, 10, setOf("model.onnx"), emptyList(),
        model = "model.onnx", voices = "voices.bin", tokens = "tokens.txt", dataDir = "espeak-ng-data", lexiconUs = "us.txt", lexiconZh = "zh.txt", sampleRate = 24000,
    )
    private val voices = listOf(TtsVoice("af_heart", 3, "Heart", "Heart (US)"), TtsVoice("bm_george", 26, "George", "George (UK)"))
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var settings: AppSettings
    private lateinit var model: TtsModelFile
    private lateinit var natural: NaturalVoice

    private class Phone : Speaker {
        val said = java.util.Collections.synchronizedList(mutableListOf<String>())
        val stops = AtomicInteger()
        override suspend fun say(text: String) { said += text }
        override fun stop() { stops.incrementAndGet() }
    }

    /** An engine that makes 100 samples per call of `part`, two parts for each text; what it was asked is kept. */
    private class Engine(val onGenerate: (text: String, n: Int) -> Unit = { _, _ -> }) : TtsEngine {
        val asked = java.util.Collections.synchronizedList(mutableListOf<Pair<String, Int>>())
        val gaveUp = AtomicInteger()
        @Volatile var closed = false
        override val sampleRate = 24000
        override val speakers = 54
        override fun generate(text: String, sid: Int, speed: Float, part: (ShortArray) -> Boolean) {
            asked += text to sid
            onGenerate(text, asked.size)
            repeat(2) { if (!part(ShortArray(100) { (it + 1).toShort() })) { gaveUp.incrementAndGet(); return } }
        }
        override fun close() { closed = true }
    }

    private class Sink(val onWrite: (Int) -> Unit = {}) : PcmSink {
        val writes = java.util.Collections.synchronizedList(mutableListOf<ShortArray>())
        @Volatile var stopped = false
        @Volatile var released = false
        override fun write(pcm: ShortArray) { writes += pcm; onWrite(writes.size) }
        override suspend fun drain() {}
        override fun stop() { stopped = true }
        override fun release() { released = true }
    }

    @Before fun setUp() {
        settings = AppSettings(MemoryKeyValue())
        model = TtsModelFile(File(tmp.root, "tts"), spec, { _, _, _ -> }, object : Unmetered {
            override fun now() = true
            override fun watch(listener: () -> Unit): () -> Unit = {}
        }, scope)
        natural = NaturalVoice(settings, model, voices, "af_heart", 350, scope)
    }

    @After fun tearDown() { scope.cancel() }

    private fun modelIsThere() {
        val folder = model.folder()
        for (f in listOf("model.onnx", "voices.bin", "tokens.txt", "us.txt", "zh.txt")) File(folder, f).apply { parentFile!!.mkdirs() }.writeText("x")
        File(folder, "espeak-ng-data").apply { mkdirs() }.let { File(it, "a").writeText("x") }
        File(folder, ".ok").writeText(sha)
        assertTrue(model.ready())
    }

    private fun speaker(
        phone: Phone, engine: () -> TtsEngine = { Engine() }, sinks: MutableList<Sink> = mutableListOf(), fixed: List<String> = emptyList(),
        sound: MutableList<FirstSound> = mutableListOf(), newSink: () -> Sink = { Sink() },
    ) = KokoroSpeaker(
        natural, phone, paths = model::paths, loadEngine = { engine() }, newSink = { newSink().also { s -> sinks += s } },
        cache = LineCache(File(tmp.root, "cache"), "m"), fixedLines = fixed, scope = scope, work = Dispatchers.Default, io = Dispatchers.IO,
        onFirstSound = { sound += it }, idleMs = 60_000,
    )

    @Test fun withTheVoiceOffThePhonesVoiceSpeaksAndNothingIsLoaded() = runBlocking {
        modelIsThere()
        var loads = 0
        val phone = Phone()
        speaker(phone, engine = { loads++; Engine() }).say("Hello there. How are you doing today my friend?")
        assertEquals(listOf("Hello there. How are you doing today my friend?"), phone.said)
        assertEquals(0, loads)
    }

    @Test fun withTheModelMissingOrStillComingThePhonesVoiceSpeaks() = runBlocking {
        natural.setOn(true) // on, but nothing downloaded (the test's download does nothing)
        var loads = 0
        val phone = Phone()
        speaker(phone, engine = { loads++; Engine() }).say("Hello there.")
        assertEquals(listOf("Hello there."), phone.said)
        assertEquals(0, loads)
    }

    @Test fun aLineIsCutAndPlayedInOrderWithTheChosenVoice() = runBlocking {
        modelIsThere()
        natural.setOn(true)
        natural.setVoice("bm_george")
        val phone = Phone(); val engine = Engine(); val sinks = mutableListOf<Sink>(); val sound = mutableListOf<FirstSound>()
        speaker(phone, { engine }, sinks, sound = sound).say("Hello there. How are you doing today my friend?")
        assertTrue(phone.said.isEmpty())
        assertEquals(listOf("Hello there." to 26, "How are you doing today my friend?" to 26), engine.asked.toList())
        assertEquals("two parts of each chunk, in order", 4, sinks.single().writes.size)
        assertTrue(sinks.single().released)
        assertEquals(1, sound.size)
        assertTrue(sound[0].cold && !sound[0].fromCache && sound[0].chunks == 2)
        assertNull("nothing went wrong", settings.naturalFailure)
    }

    @Test fun whileOneChunkPlaysTheNextIsMade() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val secondAsked = CountDownLatch(1)
        val firstWriteHeld = CountDownLatch(1)
        val engine = Engine { _, n -> if (n == 2) secondAsked.countDown() }
        val madeWhileFirstWasPlaying = AtomicInteger(0)
        val sink = Sink { n ->
            if (n == 1) { // the first sound is being played: the second chunk must be started meanwhile
                if (secondAsked.await(5, TimeUnit.SECONDS)) madeWhileFirstWasPlaying.incrementAndGet()
                firstWriteHeld.countDown()
            }
        }
        speaker(Phone(), { engine }, newSink = { sink }).say("Hello there. How are you doing today my friend?")
        assertEquals(1, madeWhileFirstWasPlaying.get())
        assertTrue(firstWriteHeld.await(1, TimeUnit.SECONDS))
    }

    @Test fun anEngineThatWillNotStartHandsTheLineToThePhonesVoiceAndIsNotTriedAgain() = runBlocking {
        modelIsThere(); natural.setOn(true)
        var loads = 0
        val phone = Phone()
        val s = speaker(phone, engine = { loads++; throw IllegalStateException("no") })
        s.say("Hello there.")
        assertEquals(listOf("Hello there."), phone.said.toList())
        assertEquals("load", natural.failureKind())
        assertFalse(natural.usable())
        s.say("Hello again.")
        assertEquals(1, loads)
        assertEquals(listOf("Hello there.", "Hello again."), phone.said.toList())
        assertTrue(natural.section().problem)
        // switching it off and on tries again
        natural.setOn(false); natural.setOn(true)
        assertTrue(natural.usable())
    }

    @Test fun aFailureBeforeAnySoundHandsTheWholeLineToThePhonesVoice() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val phone = Phone()
        val engine = object : TtsEngine {
            override val sampleRate = 24000
            override val speakers = 54
            override fun generate(text: String, sid: Int, speed: Float, part: (ShortArray) -> Boolean) = throw IllegalStateException("boom")
            override fun close() {}
        }
        val s = speaker(phone, { engine })
        s.say("Hello there. How are you doing today my friend?")
        assertEquals(listOf("Hello there. How are you doing today my friend?"), phone.said.toList())
        assertEquals("generate", natural.failureKind())
        assertFalse(natural.usable())
    }

    @Test fun aFailureAfterSoundEndsTheLineWithoutSayingItTwice() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val phone = Phone()
        val engine = object : TtsEngine {
            var calls = 0
            override val sampleRate = 24000
            override val speakers = 54
            override fun generate(text: String, sid: Int, speed: Float, part: (ShortArray) -> Boolean) {
                if (++calls == 2) throw IllegalStateException("boom")
                part(ShortArray(50))
            }
            override fun close() {}
        }
        val sinks = mutableListOf<Sink>()
        speaker(phone, { engine }, sinks).say("Hello there. How are you doing today my friend?")
        assertTrue("the phone's voice does not say it again", phone.said.isEmpty())
        assertEquals(1, sinks.single().writes.size)
        assertEquals("generate", natural.failureKind())
    }

    @Test fun stopSilencesAtOnceAndTheLineIsNotSaidByThePhone() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val inFirst = CountDownLatch(1)
        val release = CountDownLatch(1)
        val engine = Engine { _, n -> if (n == 1) { inFirst.countDown(); release.await(5, TimeUnit.SECONDS) } }
        val phone = Phone(); val sinks = mutableListOf<Sink>()
        val s = speaker(phone, { engine }, sinks)
        val done = scope.launch { s.say("Hello there. How are you doing today my friend?") }
        assertTrue(inFirst.await(5, TimeUnit.SECONDS))
        s.stop()
        release.countDown()
        withTimeout(5_000) { done.join() }
        assertTrue(sinks.single().stopped)
        assertTrue(phone.said.isEmpty())
        assertEquals("the second chunk was never made", 1, engine.asked.size)
        assertEquals(1, phone.stops.get())
    }

    @Test fun aNewLineStopsTheOneBeforeIt() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val inFirst = CountDownLatch(1)
        val release = CountDownLatch(1)
        val engine = Engine { text, _ -> if (text == "Hello there.") { inFirst.countDown(); release.await(5, TimeUnit.SECONDS) } }
        val sinks = mutableListOf<Sink>()
        val s = speaker(Phone(), { engine }, sinks)
        val first = scope.launch { s.say("Hello there. How are you doing today my friend?") }
        assertTrue(inFirst.await(5, TimeUnit.SECONDS))
        val second = scope.launch { s.say("Okay, done.") }
        release.countDown()
        withTimeout(5_000) { first.join(); second.join() }
        assertEquals(2, sinks.size)
        assertTrue(sinks[0].stopped)
        assertTrue("the second line was made and played", engine.asked.any { it.first == "Okay, done." } && sinks[1].writes.isNotEmpty())
    }

    @Test fun aFixedLineIsSaidByThePhoneUntilItsSoundIsKeptThenPlayedFromTheCache() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val phone = Phone(); val engine = Engine(); val sinks = mutableListOf<Sink>(); val sound = mutableListOf<FirstSound>()
        val s = speaker(phone, { engine }, sinks, fixed = listOf("Yes?"), sound = sound)
        s.say("Yes?")
        assertEquals("not late: the phone says it at once", listOf("Yes?"), phone.said.toList())
        assertTrue(sinks.isEmpty())
        // it is made in the background for next time
        withTimeout(10_000) { while (engine.asked.none { it.first == "Yes?" } || !LineCache(File(tmp.root, "cache"), "m").has("af_heart", "Yes?")) delay(20) }
        s.say("Yes?")
        assertEquals("the phone said it only the first time", 1, phone.said.size)
        assertEquals(1, sinks.size)
        assertEquals(200, sinks[0].writes.single().size)
        assertTrue(sound.single().fromCache)
    }

    @Test fun theCachedSoundIsPerVoice() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val cache = LineCache(File(tmp.root, "cache"), "m")
        cache.put("af_heart", "Yes?", ShortArray(10) { 1 })
        val phone = Phone(); val sinks = mutableListOf<Sink>()
        val s = speaker(phone, sinks = sinks, fixed = listOf("Yes?"))
        s.say("Yes?")
        assertEquals(1, sinks.size)
        natural.setVoice("bm_george")
        s.say("Yes?") // no sound is kept for this voice yet
        assertEquals(listOf("Yes?"), phone.said.toList())
    }

    @Test fun lineCacheSurvivesARestartAndKeepsModelsApart() {
        val dir = File(tmp.root, "lines")
        LineCache(dir, "model-a").put("af_heart", "Yes?", ShortArray(5) { (it * 1000).toShort() })
        assertEquals(listOf<Short>(0, 1000, 2000, 3000, 4000), LineCache(dir, "model-a").get("af_heart", "Yes?")!!.toList())
        assertNull(LineCache(dir, "model-b").get("af_heart", "Yes?"))
        assertNull(LineCache(dir, "model-a").get("af_bella", "Yes?"))
        assertNull(LineCache(dir, "model-a").get("af_heart", "No?"))
        assertTrue("the names say nothing of what was said", dir.list()!!.none { it.contains("Yes") })
    }

    @Test fun nothingToSaySaysNothing() = runBlocking {
        modelIsThere(); natural.setOn(true)
        val phone = Phone(); val sinks = mutableListOf<Sink>()
        val s = speaker(phone, sinks = sinks)
        s.say("🎉🎉"); s.say("   ")
        assertTrue(phone.said.isEmpty() && sinks.isEmpty())
    }
}
