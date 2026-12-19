package com.akshatgg.buddy.voice

import android.content.Context
import android.media.AudioManager
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.update.ApkInstaller
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream
import java.util.Random

/**
 * Conversation mode on a device, with the real hearing model, in real time: a wake clip ("hey buddy, open youtube on chrome"),
 * then, after the turn is over, a clip with no wake phrase ("what is the capital of France") is taken as a request; a "thank you very much"
 * clip ends the window, and what is said after it is not heard. The turns are run by the real HandsFree (the words come from a
 * script instead of the server, and the chat is a fake that answers). Other sound is lowered with Android's audio focus for
 * real: `dumpsys audio` says whether Buddy holds the focus while it listens to a request and that it is gone before each request
 * is handed over. The clips are made by tools/android-hearing-clips.js. Logs (tag BuddyFollowTest) are timings and states.
 */
@RunWith(AndroidJUnit4::class)
class FollowDeviceTest {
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
        model.fetch()
        assertTrue(model.ready())
        vocab = WakeVocab.parse(context.assets.open("wake-vocab.json").bufferedReader().use { it.readText() })
    }

    @After fun done() { scope.cancel() }

    private fun pcmOf(file: String): ShortArray {
        val wav = clipAssets.open("hearing/$file").use { it.readBytes() }
        var at = -1
        for (i in 0..wav.size - 8) if (wav[i] == 'd'.code.toByte() && wav[i + 1] == 'a'.code.toByte() && wav[i + 2] == 't'.code.toByte() && wav[i + 3] == 'a'.code.toByte()) { at = i + 8; break }
        check(at > 0) { "$file has no data chunk" }
        val n = (wav.size - at) / 2
        return ShortArray(n) { ((wav[at + 2 * it + 1].toInt() shl 8) or (wav[at + 2 * it].toInt() and 0xff)).toShort() }
    }

    private val random = Random(7)
    private fun room(n: Int) = ShortArray(n) { ((random.nextDouble() - 0.5) * 130).toInt().toShort() }

    /** A microphone that gives a clip in real time: the room for `before` samples, the clip, then the room. */
    private class WavMic(private val pcm: ShortArray, val name: String) : PcmSource {
        private var at = 0
        var startNanos = 0L
        var finished = false
        override fun start(): Boolean { startNanos = System.nanoTime(); return true }
        override fun read(into: ShortArray): Int {
            if (at >= pcm.size) { finished = true; Thread.sleep(50); return -1 }
            val n = minOf(into.size, pcm.size - at)
            val wait = (startNanos + (at + n) * 1_000_000L / 16 - System.nanoTime()) / 1_000_000
            if (wait > 0) Thread.sleep(wait)
            pcm.copyInto(into, 0, at, at + n)
            at += n
            return n
        }
        override fun stop() {}
    }

    /** Whether Buddy holds the audio focus now, as the audio service says (`dumpsys audio`, the focus stack). */
    private fun focusHeld(): Boolean {
        val out = instrumentation.uiAutomation.executeShellCommand("dumpsys audio").use { FileInputStream(it.fileDescriptor).readBytes().toString(Charsets.UTF_8) }
        val stack = out.substringAfter("Audio Focus stack entries", "").substringBefore("\n\n")
        return stack.contains("pack: ${context.packageName}") && stack.contains("GAIN_TRANSIENT_MAY_DUCK")
    }

    /** Ducking by the phone's real audio focus, which notes whether the audio service says it is held. */
    private inner class Watched(private val real: Ducking, val log: MutableList<String>) : Ducking {
        // looked at a moment later, from another thread: the audio service's answer takes a while and the microphone must be read meanwhile
        override fun lower() { real.lower(); scope.launch { delay(400); synchronized(log) { log += "lower (held=${focusHeld()})" } } }
        override fun restore() { real.restore() }
    }

    private class Chat(val said: MutableList<String>) : SpokenChat {
        override fun open() {}
        override fun hidden() {}
        override fun sendSpoken(text: String) { said += text }
        override suspend fun converse(text: String, heardWithoutName: Boolean): TurnEnd { said += "$text|heard=$heardWithoutName"; return TurnEnd.ANSWERED }
        override val busy = false
    }

    @Test fun aFollowUpWithNoWakePhraseIsTakenAfterTheTurnAndAThanksEndsTheWindow(): Unit = runBlocking(Dispatchers.IO) {
        val keywords = WakeTokens.keywordsText(listOf("hey buddy"), vocab)
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val log = java.util.Collections.synchronizedList(ArrayList<String>())
        val ducking = Watched(AudioFocusDucking.of(audio) { true }, log)
        val conversation = Conversation(scope)
        val said = ArrayList<String>()
        // what the server would write down for each recording, in order
        val written = ArrayDeque(listOf("Hey Buddy, open YouTube on Chrome.", "What is the capital of France?", "Thank you very much.", "What is the capital of France?"))
        val handsFree = HandsFree(Chat(said), TalkBack.SILENT, { _, _ -> written.removeFirst() }, { "Buddy" })

        val begin = 16_000
        val mics = ArrayDeque(listOf(
            WavMic(room(begin) + pcmOf("Samantha-hey_buddy_open_youtube_on_chrome.wav") + room(16_000 * 4), "wake"),
            WavMic(room(begin) + pcmOf("Samantha-what_is_the_capital_of_France.wav") + room(16_000 * 4), "follow-up"),
            WavMic(room(begin) + pcmOf("Samantha-thank_you_very_much.wav") + room(16_000 * 4), "thanks"),
            WavMic(room(begin) + pcmOf("Daniel-what_is_the_capital_of_France.wav") + room(16_000 * 4), "after the thanks"),
        ))
        val timeline = ArrayList<String>()
        val t0 = System.currentTimeMillis()
        fun at(what: String) { timeline += "${(System.currentTimeMillis() - t0) / 1000.0}s $what" }
        val notes = ArrayList<String>()
        var current: WavMic? = null
        val listener = HearingListener(
            mic = { (mics.removeFirstOrNull() ?: WavMic(room(16_000 * 60), "idle")).also { current = it } },
            ears = { HearingEars(SherpaParts(model.paths()!!, File(context.cacheDir, "hearing-test")), keywords.text, emptyList()) },
            phrases = keywords.kept,
            follow = conversation,
            duck = ducking,
            note = { notes += it; at(it) },
        )
        val events = ArrayList<String>()
        val job = launch {
            listener.run { event ->
                val held = focusHeld()
                when (event) {
                    is WakeEvent.Woke -> { events += "woke"; at("woke") }
                    is WakeEvent.Request -> {
                        events += "request"; at("request (focus held=$held)")
                        assertFalse("sound is back before the request is handed over", held)
                        conversation.turnEnded(handsFree.request(event.wav, event.words, follow = false), follow = false)
                    }
                    is WakeEvent.FollowUp -> {
                        events += "follow-up"; at("follow-up (focus held=$held, window on=${conversation.on})")
                        assertFalse("sound is back before the follow-up is handed over", held)
                        conversation.turnEnded(handsFree.request(event.wav, event.words, follow = true), follow = true)
                        at("turn over: window on=${conversation.on}")
                    }
                    WakeEvent.NotYou -> Unit
                }
            }
        }
        suspend fun waitFor(count: Int, ms: Long) {
            val until = System.currentTimeMillis() + ms
            while (events.size < count && System.currentTimeMillis() < until) delay(100)
        }
        waitFor(4, 45_000) // woke, request, follow-up, follow-up (the thanks)
        // after the thanks nothing is heard: wait for the last clip to be delivered whole and a little more
        val until = System.currentTimeMillis() + 40_000
        while (System.currentTimeMillis() < until && !(mics.isEmpty() && current?.name == "after the thanks" && current?.finished == true)) delay(200)
        delay(1500)
        job.cancel()
        job.join()
        Log.i(TAG, "timeline:\n" + timeline.joinToString("\n") + "\nlog: $log\nsaid to the chat: $said")
        assertEquals(listOf("woke", "request", "follow-up", "follow-up"), events)
        assertEquals(listOf("open YouTube on Chrome.|heard=false", "What is the capital of France?|heard=true"), said)
        assertFalse("a thanks ends the window", conversation.on)
        assertEquals("the window was open for both follow-ups: lowered each time (wake, follow-up, thanks)", 3, log.count { it == "lower (held=true)" })
        assertFalse("sound is back at the end", focusHeld())
    }

    private companion object { const val TAG = "BuddyFollowTest" }
}
