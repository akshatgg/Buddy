package com.akshatgg.buddy.voice

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.CoroutineContext

/** How a line's first sound came, for the one log line (no words): milliseconds, and how it was made. */
data class FirstSound(val ms: Long, val cold: Boolean, val fromCache: Boolean, val chunks: Int, val madeMs: Long, val audioMs: Long)

/**
 * Buddy's natural voice (the Mac's natural-voice.js and tts.js on the phone): Kokoro, run by sherpa-onnx, speaks each line
 * chunk by chunk (TtsChunks: the first is short, so the first sound comes soon). While one chunk plays the next is being made
 * (the sound waits in a channel two parts deep). Fixed lines like "Yes?" are made once per voice and played from `cache` at once.
 *
 * It speaks with `fallback` (the phone's own voice) whenever it cannot: the voice is off, its model is missing or still
 * coming, the engine will not start or fails before any sound, or a fixed line has no cached sound yet (it is then made, in the
 * background, for next time). A line is never said twice: once sound has been heard, a failure only ends the line.
 * `stop()` silences it at once, even in the middle of a chunk. The engine is loaded on first use, and let go after a few minutes
 * of silence (it holds the model in memory).
 */
class KokoroSpeaker(
    private val natural: NaturalVoice,
    private val fallback: Speaker,
    private val paths: () -> TtsPaths?,
    private val sid: (TtsVoice) -> Int = { it.sid },
    private val loadEngine: (TtsPaths) -> TtsEngine,
    private val newSink: (Int) -> PcmSink,
    private val cache: LineCache,
    private val fixedLines: List<String>,
    private val scope: CoroutineScope,
    /** Where the engine and its sound are made (off the main thread). */
    private val work: CoroutineContext,
    /** Where the sink is written to (a write may wait for room). */
    private val io: CoroutineContext,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
    private val idleMs: Long = IDLE_MS,
    private val onFirstSound: (FirstSound) -> Unit = {},
) : Speaker {
    /** One line being spoken: stop() ends it. */
    private class Run {
        /** Nothing more is to be made or played (stop(), another line, or the end). */
        @Volatile var stopped = false

        /** It was cut short: by stop() or by the next line. */
        @Volatile var interrupted = false
        @Volatile var sink: PcmSink? = null
        val parts = Channel<ShortArray>(PARTS_AHEAD)
    }

    private val lock = Any() // the line being spoken, the idle timer and the cache filling
    private val engineLock = Any() // the engine: loading it can take seconds, and stop() must never wait for that
    private var current: Run? = null
    private var engine: TtsEngine? = null
    private var engineGeneration = -1
    private var engineUsers = 0
    private var idle: Job? = null
    private var filling = false
    private val fixed = fixedLines.map { it.trim() }.toSet()

    private enum class Outcome { SPOKEN, FALLBACK }

    override suspend fun say(text: String) {
        if (text.isBlank()) return
        if (!natural.usable()) return fallback.say(text)
        val chunks = TtsChunks.chunkText(text)
        if (chunks.isEmpty()) return
        val run = Run()
        synchronized(lock) { current?.let { interrupt(it) }; current = run; idle?.cancel() }
        val outcome = try {
            speak(run, text, chunks)
        } finally {
            synchronized(lock) { if (current === run) current = null }
            end(run)
            run.sink?.release()
            leftAlone()
        }
        if (outcome == Outcome.FALLBACK && !run.interrupted) fallback.say(text)
    }

    override fun stop() {
        synchronized(lock) { current?.let { interrupt(it) } }
        fallback.stop()
    }

    private fun interrupt(run: Run) {
        run.interrupted = true
        end(run)
    }

    private fun end(run: Run) {
        run.stopped = true
        run.parts.close()
        run.sink?.stop()
    }

    private suspend fun speak(run: Run, text: String, chunks: List<String>): Outcome {
        val asked = clock()
        val voice = natural.voice()
        if (text.trim() in fixed) {
            // A line that is always the same plays from the cache. Until it is there the phone's voice says it, so that it is
            // never late (making it takes longer than the quarter of a second it may); it is made for next time.
            val pcm = cache.get(voice.id, text.trim())
            if (pcm == null) { warm(); return Outcome.FALLBACK }
            val rate = natural.model.sampleRate
            val sink = sinkOrNull(rate) ?: return Outcome.FALLBACK
            run.sink = sink
            if (run.stopped) return Outcome.SPOKEN
            withContext(io) { sink.write(pcm) }
            onFirstSound(FirstSound(clock() - asked, cold = false, fromCache = true, chunks = 1, madeMs = 0, audioMs = pcm.size * 1000L / rate))
            sink.drain()
            return Outcome.SPOKEN
        }
        val cold = synchronized(engineLock) { engine == null }
        val eng = withContext(work) { useEngine() } ?: return Outcome.FALLBACK
        try {
            return speakWith(run, eng, voice, chunks, asked, cold)
        } finally {
            doneWithEngine()
        }
    }

    private suspend fun speakWith(run: Run, eng: TtsEngine, voice: TtsVoice, chunks: List<String>, asked: Long, cold: Boolean): Outcome {
        if (run.stopped) return Outcome.SPOKEN
        val sink = sinkOrNull(eng.sampleRate) ?: return Outcome.FALLBACK
        run.sink = sink
        val speaker = sid(voice).coerceIn(0, maxOf(0, eng.speakers - 1))
        val made = java.util.concurrent.atomic.AtomicLong()
        val producer = scope.launch(work) {
            try {
                for ((i, chunk) in chunks.withIndex()) {
                    if (run.stopped) break
                    val began = clock()
                    eng.generate(chunk, speaker, 1f) { part -> !run.stopped && run.parts.trySendBlocking(part).isSuccess }
                    if (i == 0) made.set(clock() - began)
                }
                run.parts.close()
            } catch (e: Throwable) {
                run.parts.close(e)
            }
        }
        var heard = 0L
        var samples = 0L
        try {
            for (part in run.parts) {
                if (run.stopped) break
                // The sound starts as the first part is handed over; the write itself can wait for room in the speaker's buffer
                // (a part longer than the buffer), which is playing time, not waiting time.
                val handedOver = clock()
                withContext(io) { sink.write(part) }
                if (heard == 0L) {
                    heard = handedOver
                    onFirstSound(FirstSound(heard - asked, cold, false, chunks.size, made.get(), part.size * 1000L / eng.sampleRate))
                }
                samples += part.size
            }
            if (!run.stopped) sink.drain()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            Log.w("Buddy", "natural voice: stopped while speaking (${e.javaClass.simpleName})")
            natural.generateFailed()
            return if (heard == 0L) Outcome.FALLBACK else Outcome.SPOKEN
        } finally {
            producer.cancel()
        }
        return Outcome.SPOKEN
    }

    private fun sinkOrNull(rate: Int): PcmSink? = try {
        newSink(rate)
    } catch (e: Exception) {
        Log.w("Buddy", "natural voice: no sound output (${e.javaClass.simpleName})")
        null
    }

    /**
     * The engine, loaded now if it is not (a model that has been replaced since is loaded again), and counted as in use so that
     * it is not let go under a line; null when it will not start. Every non-null answer is paired with doneWithEngine().
     */
    private fun useEngine(): TtsEngine? {
        synchronized(engineLock) {
            val generation = natural.model.generation
            engine?.let { if (engineGeneration == generation) { engineUsers++; return it } }
            if (engineUsers == 0) { engine?.let { runCatching { it.close() } }; engine = null }
            val files = paths() ?: return null
            if (engine != null) return null // an older engine is still busy with a line: this one is made without it next time
            natural.loadStarted()
            return try {
                loadEngine(files).also { engine = it; engineGeneration = generation; engineUsers++; natural.loadEnded(true) }
            } catch (e: Throwable) {
                Log.w("Buddy", "natural voice: would not start (${e.javaClass.simpleName})")
                natural.loadEnded(false)
                null
            }
        }
    }

    private fun doneWithEngine() { synchronized(engineLock) { engineUsers-- } }

    /** Loads the engine in the background so that the next line starts at once, and makes the fixed lines that are not kept yet. */
    fun warm() {
        if (!natural.usable()) return
        scope.launch(work) {
            val eng = useEngine() ?: return@launch
            doneWithEngine()
            fill()
        }
    }

    /** Makes the sound of every fixed line in the chosen voice that is not kept yet, one at a time, never while a line is being spoken. */
    private suspend fun fill() {
        synchronized(lock) { if (filling) return; filling = true }
        try {
            for (line in fixed) {
                val voice = natural.voice()
                if (cache.has(voice.id, line)) continue
                while (synchronized(lock) { current != null }) delay(CACHE_WAIT_MS)
                if (!natural.usable()) return
                val eng = useEngine() ?: return
                val pcm = ArrayList<ShortArray>()
                try {
                    // the whole line in one go (these are short); made out of turn, between the person's lines
                    for (chunk in TtsChunks.chunkText(line)) eng.generate(chunk, sid(voice).coerceIn(0, maxOf(0, eng.speakers - 1)), 1f) { pcm.add(it); true }
                } catch (e: Exception) {
                    return // made again next time
                } finally {
                    doneWithEngine()
                }
                val all = ShortArray(pcm.sumOf { it.size })
                var at = 0
                for (p in pcm) { p.copyInto(all, at); at += p.size }
                cache.put(voice.id, line, all)
            }
        } finally {
            synchronized(lock) { filling = false }
        }
    }

    /** After a line: the engine goes after a while of quiet, and the fixed lines still missing are made. */
    private fun leftAlone() {
        val job = scope.launch(work) {
            if (natural.usable()) fill()
            delay(idleMs)
            val busy = synchronized(lock) { current != null || filling }
            if (!busy) synchronized(engineLock) { if (engineUsers == 0) { engine?.let { runCatching { it.close() } }; engine = null } }
        }
        synchronized(lock) { idle?.cancel(); idle = job }
    }

    /** The engine is let go now (Remove, or the voice is switched off). */
    fun release() {
        synchronized(lock) { current?.let { interrupt(it) } }
        synchronized(engineLock) { engine?.let { runCatching { it.close() } }; engine = null }
    }

    private companion object {
        const val PARTS_AHEAD = 2
        const val IDLE_MS = 3 * 60 * 1000L
        const val CACHE_WAIT_MS = 1000L
    }
}
