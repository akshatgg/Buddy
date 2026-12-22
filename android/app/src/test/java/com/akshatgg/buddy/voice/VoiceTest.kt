package com.akshatgg.buddy.voice

import com.akshatgg.buddy.bubble.Mood
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.coroutines.EmptyCoroutineContext

/** The panel's 🎤 (voice/Voice.kt, MicButton.kt): PCM from the microphone, ends by itself, tap sends, cancel sends nothing. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceTest {
    private val notCaught = listOf("no_words", "I didn't catch that. Try again, or type.")

    /** A microphone that plays chunks of constant level, then ends; `onRead(n)` runs before the n-th chunk (1-based). */
    private class ScriptMic(private val chunks: List<Pair<Float, Int>>, val starts: Boolean = true, val onRead: (Int) -> Unit = {}) : PcmSource {
        var reads = 0
        var stopped = false
        var started = false
        override fun start(): Boolean { started = starts; return starts }
        override fun read(into: ShortArray): Int {
            reads++
            onRead(reads)
            if (stopped || reads > chunks.size) return -1
            val (level, n) = chunks[reads - 1]
            val v = (level * 32767).toInt().toShort()
            for (i in 0 until minOf(n, into.size)) into[i] = v
            return n
        }
        override fun stop() { stopped = true }
    }

    private fun voice(n: Int) = List(n) { 0.3f to 1_600 }
    private fun quiet(n: Int) = List(n) { 0.0f to 1_600 }

    private var on = true
    private val sent = mutableListOf<ByteArray>()
    private var answer: suspend (ByteArray) -> String = { "Kal mujhe chutti chahiye." }
    private val moods = mutableListOf<Mood>()
    private var mic = ScriptMic(voice(10) + quiet(30))
    private var early = false
    private var mayEarly = true
    private val voice by lazy {
        Voice(
            mic = { mic }, transcribe = { audio, mime -> assertEquals("audio/wav", mime); sent += audio; answer(audio) },
            voiceOn = { on }, mood = { moods += it }, early = early, mayEarly = { mayEarly }, handoverMs = 0, io = EmptyCoroutineContext,
        )
    }
    private suspend fun error(block: suspend () -> Unit): BuddyError = try { block(); throw AssertionError("no error") } catch (e: BuddyError) { e }
    private fun wavSize(chunks: Int) = 44 + chunks * 1_600 * 2

    // ---- ends by itself ----

    @Test fun itEndsByItselfAfterQuietAndSendsTheWholeRecordingAsAWav() = runTest {
        voice.start()
        assertEquals(VoiceState.Recording, voice.state.value)
        assertEquals("Kal mujhe chutti chahiye.", voice.listen())
        // 10 chunks of voice, then 1.5 s (15 chunks) of quiet ends it
        assertEquals(wavSize(25), sent.single().size)
        assertEquals("RIFF", String(sent.single(), 0, 4))
        assertEquals(VoiceState.Idle, voice.state.value)
        assertTrue("the microphone is let go of", mic.stopped)
        assertEquals("the wake listener may have it back", 0, MicBus.busy.value)
    }

    @Test fun itHoldsTheMicrophoneBusAndShowsSendingWhileTheWordsAreWrittenDown() = runTest {
        val gate = CompletableDeferred<String>()
        answer = { gate.await() }
        voice.start()
        assertEquals(1, MicBus.busy.value)
        val words = async { voice.listen() }
        runCurrent()
        assertEquals(VoiceState.Sending, voice.state.value)
        assertEquals("let go of while it is written down", 0, MicBus.busy.value)
        gate.complete("  hello  ")
        assertEquals("trimmed", "hello", words.await())
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    @Test fun nothingSaidInEightSecondsEndsQuietlyWithNothingSent() = runTest {
        mic = ScriptMic(quiet(100))
        voice.start()
        assertNull(voice.listen())
        assertEquals(80, mic.reads)
        assertTrue(sent.isEmpty())
        assertEquals(VoiceState.Idle, voice.state.value)
        assertTrue(mic.stopped)
    }

    @Test fun aClickAloneIsNotARequest() = runTest {
        mic = ScriptMic(voice(1) + quiet(100)) // 100 ms of sound is under the 300 ms of a voice
        voice.start()
        assertNull(voice.listen())
        assertTrue(sent.isEmpty())
    }

    @Test fun itStopsBySixtySecondsAndSendsWhatWasSaid() = runTest {
        mic = ScriptMic(voice(700))
        voice.start()
        assertEquals("Kal mujhe chutti chahiye.", voice.listen())
        assertEquals(wavSize(600), sent.single().size)
        assertTrue("a minute of 16 kHz audio is under the server's 2 MB", sent.single().size < 2_000_000)
    }

    // ---- 🎤 tapped again: stop AND send ----

    @Test fun aTapWhileListeningStopsAndSendsAtOnceWithoutWaitingForQuiet() = runTest {
        mic = ScriptMic(voice(40), onRead = { if (it == 8) voice.stop() })
        voice.start()
        assertEquals("Kal mujhe chutti chahiye.", voice.listen())
        assertEquals("what was said so far, no more", wavSize(8), sent.single().size)
    }

    @Test fun aTapWithNoVoiceSaysItDidNotCatchThatAndSendsNothing() = runTest {
        mic = ScriptMic(quiet(40), onRead = { if (it == 5) voice.stop() })
        voice.start()
        val e = error { voice.listen() }
        assertEquals(notCaught, listOf(e.code, e.message))
        assertTrue(sent.isEmpty())
        assertEquals(VoiceState.Idle, voice.state.value)
        assertTrue(mic.stopped)
    }

    @Test fun aStopWhenNotRecordingDoesNothing() = runTest {
        voice.stop()
        assertEquals(VoiceState.Idle, voice.state.value)
        assertTrue(runCatching { voice.listen() }.exceptionOrNull() is CancellationException)
    }

    @Test fun aMicrophoneThatGoesAwayAfterSpeechStillSendsWhatWasSaid() = runTest {
        mic = ScriptMic(voice(6)) // ends with -1 (unplugged)
        voice.start()
        assertEquals("Kal mujhe chutti chahiye.", voice.listen())
        assertEquals(wavSize(6), sent.single().size)
        val gone = ScriptMic(quiet(3))
        mic = gone
        val v = Voice({ gone }, { _, _ -> "x" }, { true }, handoverMs = 0, io = EmptyCoroutineContext)
        v.start()
        val e = error { v.listen() }
        assertEquals("mic_failed", e.code)
    }

    // ---- cancel: a close on purpose sends nothing ----

    @Test fun cancelWhileListeningStopsTheMicrophoneAndSendsNothing() = runTest {
        mic = ScriptMic(voice(40), onRead = { if (it == 5) voice.cancel() })
        voice.start()
        assertTrue(runCatching { voice.listen() }.exceptionOrNull() is CancellationException)
        assertTrue(sent.isEmpty())
        assertTrue(mic.stopped)
        assertEquals(VoiceState.Idle, voice.state.value)
        assertEquals(0, MicBus.busy.value)
        voice.cancel() // twice: nothing happens
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    @Test fun cancelWhileSendingDropsTheWords() = runTest {
        val gate = CompletableDeferred<String>()
        answer = { gate.await() }
        voice.start()
        val words = async { voice.listen() }
        runCurrent()
        voice.cancel()
        gate.complete("old words")
        advanceUntilIdle()
        assertTrue("dropped", words.isCancelled)
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    @Test fun cancelWhileTheSettingsAreFetchedDoesNotStart() = runTest {
        val gate = CompletableDeferred<Boolean>()
        val slow = Voice({ mic }, { _, _ -> "x" }, { gate.await() }, handoverMs = 0, io = EmptyCoroutineContext)
        val starting = async { slow.start() }
        runCurrent()
        slow.cancel()
        gate.complete(true)
        starting.await()
        assertFalse(mic.started)
        assertEquals(VoiceState.Idle, slow.state.value)
    }

    @Test fun anOldListeningThatUnwindsAfterANewStartLeavesTheNewOneAlone() = runTest {
        lateinit var v: Voice
        var first = true
        val mics = listOf(ScriptMic(voice(40), onRead = { if (it == 3 && first) { first = false; v.cancel() } }), ScriptMic(voice(5) + quiet(30)))
        var i = 0
        v = Voice({ mics[i++] }, { _, _ -> "hello" }, { true }, handoverMs = 0, io = EmptyCoroutineContext)
        v.start()
        assertTrue(runCatching { v.listen() }.exceptionOrNull() is CancellationException)
        v.start()
        assertEquals("hello", v.listen())
        assertEquals(0, MicBus.busy.value)
    }

    // ---- start ----

    @Test fun voiceOffDoesNotStart() = runTest {
        on = false
        val e = error { voice.start() }
        assertEquals(listOf("voice_off", "Voice isn't set up yet."), listOf(e.code, e.message))
        assertFalse(mic.started)
        assertEquals(VoiceState.Idle, voice.state.value)
        assertEquals(0, MicBus.busy.value)
    }

    @Test fun aMicrophoneThatWillNotStartSaysSo() = runTest {
        mic = ScriptMic(emptyList(), starts = false)
        val e = error { voice.start() }
        assertEquals(listOf("mic_failed", "I couldn't use the microphone. Try again."), listOf(e.code, e.message))
        assertEquals(VoiceState.Idle, voice.state.value)
        assertEquals(0, MicBus.busy.value)
        val denied = Voice({ object : PcmSource { override fun start(): Boolean = throw SecurityException("no"); override fun read(into: ShortArray) = -1; override fun stop() {} } },
            { _, _ -> "x" }, { true }, handoverMs = 0, io = EmptyCoroutineContext)
        val refused = error { denied.start() }
        assertEquals(listOf("no_microphone", "Buddy needs the microphone to hear you. Allow it in Settings."), listOf(refused.code, refused.message))
    }

    @Test fun aSecondStartWhileRecordingDoesNothing() = runTest {
        voice.start()
        voice.start()
        assertEquals(VoiceState.Recording, voice.state.value)
        assertEquals(1, MicBus.busy.value)
        voice.cancel()
    }

    @Test fun aServerErrorOrEmptyWordsComeThroughAndTheStateIsIdle() = runTest {
        answer = { throw BuddyError("voice_busy", "Voice is busy right now. Type, or try again in a minute.") }
        voice.start()
        assertEquals("voice_busy", error { voice.listen() }.code)
        assertEquals(VoiceState.Idle, voice.state.value)
        answer = { " \n " }
        mic = ScriptMic(voice(10) + quiet(30))
        voice.start()
        val e = error { voice.listen() }
        assertEquals(notCaught, listOf(e.code, e.message))
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    // ---- early writing down ----

    @Test fun anEarlyRunThatIsStillOutWhenTheListeningEndsRacesTheWholeRecordingAndEitherGivesTheWords() = runTest {
        // The loop never yields here, so the early run is still on its way at the end: both are written down, the first wins.
        early = true
        voice.start()
        assertEquals("Kal mujhe chutti chahiye.", voice.listen())
        assertEquals(listOf(wavSize(25), wavSize(14)), sent.map { it.size }.sortedDescending())
    }

    /** A microphone with real time between chunks, so that an early run finishes meanwhile (the phone's own timing). */
    private fun slowMic(chunks: List<Pair<Float, Int>>) = ScriptMic(chunks, onRead = { Thread.sleep(6) })

    @Test fun anEarlyRunThatCameBackWhileThePersonStayedQuietIsTheAnswerAndTheEndSendsNothingMore() = runBlocking {
        val calls = java.util.Collections.synchronizedList(ArrayList<Int>())
        val v = Voice({ slowMic(voice(10) + quiet(30)) }, { audio, _ -> calls += audio.size; "open chrome" }, { true }, early = true, handoverMs = 0)
        v.start()
        assertEquals("open chrome", v.listen())
        // one request only: the early one, from the pause (10 chunks of voice and 400 ms of quiet), not the recording
        assertEquals(listOf(wavSize(14)), calls)
    }

    @Test fun talkingAgainAfterAnEarlyRunSendsTheWholeRecording() = runBlocking {
        val calls = java.util.Collections.synchronizedList(ArrayList<Int>())
        val v = Voice({ slowMic(voice(10) + quiet(5) + voice(5) + quiet(30)) }, { audio, _ -> calls += audio.size; if (audio.size == wavSize(14)) "first half" else "whole" }, { true }, early = true, handoverMs = 0)
        v.start()
        assertEquals("whole", v.listen())
        assertEquals(wavSize(10 + 5 + 5 + 15), calls.last())
    }

    @Test fun talkingAgainDropsTheEarlyRunAndTheWholeRecordingIsWrittenDown() = runTest {
        early = true
        mic = ScriptMic(voice(10) + quiet(5) + voice(5) + quiet(30))
        voice.start()
        assertEquals("Kal mujhe chutti chahiye.", voice.listen())
        assertEquals(1, sent.size)
        assertEquals("the whole recording", wavSize(10 + 5 + 5 + 15), sent.single().size)
    }

    @Test fun noEarlyRunWithoutEarlyOrWhileBuddyIsOff() = runTest {
        voice.start() // early = false
        voice.listen()
        assertEquals(wavSize(25), sent.single().size)
        sent.clear()
        early = true
        mayEarly = false
        val v = Voice({ ScriptMic(voice(10) + quiet(30)) }, { a, _ -> sent += a; "x" }, { true }, early = true, mayEarly = { false }, handoverMs = 0, io = EmptyCoroutineContext)
        v.start()
        v.listen()
        assertEquals(wavSize(25), sent.single().size)
    }

    @Test fun aCancelAfterAnEarlyRunWasStartedNeverUsesItsWords() = runTest {
        early = true
        mic = ScriptMic(voice(10) + quiet(30), onRead = { if (it == 20) voice.cancel() })
        voice.start()
        assertTrue(runCatching { voice.listen() }.exceptionOrNull() is CancellationException)
        advanceUntilIdle()
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    // ---- the head while it listens (Android has no "listening" face: it thinks) ----

    @Test fun theHeadThinksWhileListeningAndIsIdleWhenTheWordsAreBack() = runTest {
        val gate = CompletableDeferred<String>()
        answer = { gate.await() }
        voice.start()
        assertEquals(listOf(Mood.THINKING), moods)
        val words = async { voice.listen() }
        runCurrent()
        assertEquals("still thinking while the words are written down", listOf(Mood.THINKING), moods)
        gate.complete("hello")
        words.await()
        assertEquals(listOf(Mood.THINKING, Mood.IDLE), moods)
    }

    @Test fun theHeadIsIdleAgainWhenListeningIsCancelledOrFails() = runTest {
        voice.start()
        voice.cancel()
        assertEquals(listOf(Mood.THINKING, Mood.IDLE), moods)
        moods.clear()
        answer = { throw BuddyError("voice_busy", "Voice is busy right now. Type, or try again in a minute.") }
        mic = ScriptMic(voice(10) + quiet(30))
        voice.start()
        error { voice.listen() }
        assertEquals(listOf(Mood.THINKING, Mood.IDLE), moods)
    }

    @Test fun nothingToListenToChangesNoMood() = runTest {
        voice.cancel() // the panel stepping aside, with the microphone off: the head's mood is someone else's
        on = false
        error { voice.start() }
        on = true
        mic = ScriptMic(emptyList(), starts = false)
        error { voice.start() }
        assertEquals(emptyList<Mood>(), moods)
    }

    // ---- the 🎤 button's presses ----

    private val heard = mutableListOf<String>()
    private val failed = mutableListOf<String>()
    private fun TestScope.presses() = MicPresses(voice, this, { heard += it }, { failed += it.code })

    @Test fun talkListensAndTheWordsGoToTheBoxWhenThePersonStopsTalking() = runTest {
        val p = presses()
        p.talk()
        runCurrent()
        assertEquals(listOf("Kal mujhe chutti chahiye."), heard)
        assertEquals(1, sent.size)
        assertEquals(emptyList<String>(), failed)
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    @Test fun stopIsATapThatSendsAndGivesTheWordsOnce() = runTest {
        lateinit var p: MicPresses
        mic = ScriptMic(voice(40), onRead = { if (it == 6) p.stop() })
        p = presses()
        p.talk()
        runCurrent()
        assertEquals(listOf("Kal mujhe chutti chahiye."), heard)
        assertEquals(wavSize(6), sent.single().size)
    }

    @Test fun talkWhileListeningDoesNotStartASecondListening() = runTest {
        val gate = CompletableDeferred<String>()
        answer = { gate.await() }
        val p = presses()
        p.talk()
        runCurrent()
        p.talk()
        runCurrent()
        gate.complete("x")
        advanceUntilIdle()
        assertEquals(1, sent.size)
        assertEquals(listOf("x"), heard)
    }

    @Test fun leavingTheScreenWhileListeningSendsNothingEver() = runTest {
        lateinit var p: MicPresses
        mic = ScriptMic(voice(40), onRead = { if (it == 5) p.leave() })
        p = presses()
        p.talk()
        advanceUntilIdle()
        assertTrue(sent.isEmpty())
        assertEquals(emptyList<String>(), heard)
        assertEquals(VoiceState.Idle, voice.state.value)
        assertTrue(mic.stopped)
    }

    @Test fun leavingWhileTheWordsAreWrittenDownDropsThem() = runTest {
        val gate = CompletableDeferred<String>()
        answer = { gate.await() }
        val p = presses()
        p.talk()
        runCurrent()
        assertEquals(VoiceState.Sending, voice.state.value)
        p.leave()
        gate.complete("late")
        advanceUntilIdle()
        assertEquals(emptyList<String>(), heard)
        assertEquals(VoiceState.Idle, voice.state.value)
    }

    @Test fun aFailureGoesToOnErrorAndANothingEndIsQuiet() = runTest {
        answer = { throw BuddyError("voice_busy", "busy") }
        val p = presses()
        p.talk()
        runCurrent()
        assertEquals(listOf("voice_busy"), failed)
        failed.clear()
        mic = ScriptMic(quiet(100))
        p.talk()
        runCurrent()
        assertEquals(emptyList<String>(), failed)
        assertEquals(emptyList<String>(), heard)
    }
}
