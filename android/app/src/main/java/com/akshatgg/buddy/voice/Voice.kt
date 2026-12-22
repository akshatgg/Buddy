package com.akshatgg.buddy.voice

import com.akshatgg.buddy.bubble.Mood
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.CoroutineContext

sealed interface VoiceState {
    data object Idle : VoiceState
    data object Recording : VoiceState
    data object Sending : VoiceState // what was said is being written down by the server
}

private fun notCaught() = BuddyError("no_words", "I didn't catch that. Try again, or type.")
private fun micFailed() = BuddyError("mic_failed", "I couldn't use the microphone. Try again.")

/**
 * Talking to Buddy, as on the desktop (the panel's 🎤, panel.js): the microphone is read as PCM (16 kHz), kept in memory only,
 * and the listening ends by itself when the person stops talking (SpeechEnd: 1.5 s of quiet after a voice, 8 s with no voice,
 * `maxMs` at most), or when 🎤 is tapped again, which stops AND sends. Then the recording is written down by Buddy's server and
 * the words come back for the box. While the person pauses, what was said so far is written down at once (VoiceEarly: one
 * run, only with `early`): if only quiet follows, those words are the answer and no recording is sent at all; if the person
 * talks again, they are thrown away. A close on purpose (cancel()) drops everything: nothing is sent, and an early run is
 * never used. No recording is kept anywhere but in memory. The head thinks while it listens and while the words are written
 * down (`mood`: Android's head has no "listening" face), and is idle again when it ends, however it ends.
 * start(), stop() and cancel() are called from the main thread; listen() reads the microphone on `io`.
 */
class Voice(
    private val mic: () -> PcmSource,
    private val transcribe: suspend (ByteArray, String) -> String,
    private val voiceOn: suspend () -> Boolean,
    private val maxMs: Long = 60_000,
    private val mood: (Mood) -> Unit = {},
    private val early: Boolean = false, // write down early while the person pauses (the panel; not Claude mode)
    private val mayEarly: () -> Boolean = { true }, // ... and only while this is true (Buddy is on)
    private val handoverMs: Long = 150, // the wake listener lets go of the microphone first (MicBus)
    private val io: CoroutineContext = Dispatchers.IO,
) {
    private companion object { const val CHUNK = 1_600 /* 100 ms */ }

    private val current = MutableStateFlow<VoiceState>(VoiceState.Idle)
    val state: StateFlow<VoiceState> = current

    private class Session(val source: PcmSource, val turn: Int) { var listening = false }

    private var turn = 0 // one more with each start() and cancel(): what comes back for an earlier one is dropped
    private var starting = false
    private var session: Session? = null
    private val held = AtomicReference<PcmSource?>(null) // the microphone, until it is let go of (from any thread)
    @Volatile private var ending: String? = null // how the person ended it: "tap"
    private var holdsMic = false // MicBus: the wake listener steps aside while this records

    private fun holdMic() { if (!holdsMic) { holdsMic = true; MicBus.hold() } }
    private fun letGoOfMic() { if (holdsMic) { holdsMic = false; MicBus.release() } }
    private fun letGoOfSource() { held.getAndSet(null)?.let { runCatching { it.stop() } } }

    /** Starts the microphone. Throws when voice is off on the server or the microphone cannot be used. */
    suspend fun start() {
        if (starting || current.value != VoiceState.Idle) return
        starting = true
        val mine = ++turn
        try {
            if (!voiceOn()) throw BuddyError("voice_off", "Voice isn't set up yet.")
            if (mine != turn) return // cancelled meanwhile
            holdMic()
            try {
                if (handoverMs > 0) delay(handoverMs) // the wake listener lets go of the microphone
                if (mine != turn) return
                val source = try { mic() } catch (e: SecurityException) { throw noMic() } catch (e: Exception) { throw micFailed() }
                val started = try { source.start() } catch (e: SecurityException) { runCatching { source.stop() }; throw noMic() } catch (e: Exception) { false }
                if (!started) { runCatching { source.stop() }; throw micFailed() }
                if (mine != turn) { runCatching { source.stop() }; return }
                held.set(source)
                session = Session(source, mine)
                ending = null
                current.value = VoiceState.Recording
                mood(Mood.THINKING)
            } finally {
                if (session == null) letGoOfMic()
            }
        } finally {
            starting = false
        }
    }

    private fun noMic() = BuddyError("no_microphone", "Buddy needs the microphone to hear you. Allow it in Settings.")

    /**
     * Listens, then gives what was said. Returns when the person stops talking, taps ■, or `maxMs` pass; null when nothing
     * was said (the quiet end: no error). Throws a BuddyError when a tap found nothing, or the server could not write it
     * down, and a CancellationException when it was not recording or was cancelled meanwhile.
     */
    suspend fun listen(): String? {
        val s = session
        if (s == null || current.value != VoiceState.Recording || s.listening) throw CancellationException("Not recording")
        s.listening = true
        val mine = s.turn
        var why = "cancel"
        val keeper = PcmKeeper((maxMs * 16).toInt() + CHUNK)
        try {
            return coroutineScope {
                val writer = if (early) Early(this, snapshot = { if (mine == turn && mayEarly()) Wav.of(keeper.all()) else null }, transcribe = { transcribe(it, "audio/wav") }) else null
                try {
                    why = withContext(io) { read(s, keeper, writer) }
                    if (mine != turn) throw CancellationException("Cancelled")
                    val verdict = VoiceEarly.endOf(why, heardVoice = heard, heardAny = heard)
                    letGoOfSource() // the microphone is let go of at once
                    letGoOfMic()
                    if (!verdict.send) {
                        writer?.cancel()
                        finish(mine)
                        if (verdict.say == "nothing") throw notCaught()
                        if (verdict.say == "mic") throw micFailed()
                        return@coroutineScope null
                    }
                    current.value = VoiceState.Sending
                    val full: suspend () -> Said = {
                        try {
                            Said(true, transcribe(Wav.of(keeper.all()), "audio/wav"))
                        } catch (e: BuddyError) {
                            Said(false, error = e)
                        }
                    }
                    val said = VoiceEarly.resolveWords(writer, full)
                    if (mine != turn) throw CancellationException("Cancelled")
                    if (!said.ok) throw (said.error ?: notCaught())
                    val words = said.text.trim()
                    if (words.isEmpty()) throw notCaught()
                    words
                } finally {
                    writer?.cancel()
                }
            }
        } finally {
            finish(mine) // whichever way it ended: the microphone is let go of, the state is idle
        }
    }

    @Volatile private var heard = false

    /** Reads the microphone until the listening ends; how it ended: SpeechEnd's, "tap", "mic-lost", or "cancel". */
    private suspend fun read(s: Session, keeper: PcmKeeper, writer: Early?): String {
        val chunk = ShortArray(CHUNK)
        val end = SpeechEnd(1_500, 8_000, maxMs)
        var samples = 0L
        heard = false
        while (true) {
            if (s.turn != turn) return "cancel"
            if (!currentCoroutineContext().isActive) return "cancel"
            val n = s.source.read(chunk)
            if (s.turn != turn) return "cancel"
            if (n <= 0) return "mic-lost"
            samples += n
            keeper.add(chunk, n)
            val level = levelOf(chunk, n)
            val ms = samples / 16
            writer?.feed(level.toDouble(), ms) // the last look before a tap too: a word said since drops the early words
            val e = end.feed(level, ms)
            heard = end.heardVoice
            if (e != End.LISTEN) return when (e) { End.DONE -> "done"; End.TOO_LONG -> "too-long"; else -> "nothing" }
            if (ending != null) return ending!!
        }
    }

    /** 🎤 tapped while it listens: the person says they are done, so what was said is written down and sent. */
    fun stop() {
        if (current.value == VoiceState.Recording && ending == null) ending = "tap"
    }

    private fun finish(mine: Int) {
        if (mine != turn) return
        letGoOfSource()
        letGoOfMic()
        session = null
        if (current.value != VoiceState.Idle) {
            current.value = VoiceState.Idle
            mood(Mood.IDLE)
        }
    }

    /** Stops at once and sends nothing: what is being written down is dropped, and so is an early run. */
    fun cancel() {
        turn++
        val listening = current.value != VoiceState.Idle
        letGoOfSource()
        letGoOfMic()
        session = null
        current.value = VoiceState.Idle
        if (listening) mood(Mood.IDLE) // else the head's mood is not the voice's: leave it
    }
}
