package com.akshatgg.buddy.voice

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import kotlinx.coroutines.delay

/** An engine that turns words into sound: sherpa-onnx's Kokoro on the phone, a fake in the tests. */
interface TtsEngine : AutoCloseable {
    /** Samples per second of what it makes. */
    val sampleRate: Int

    /** How many voices (speaker numbers) the model has. */
    val speakers: Int

    /**
     * Makes `text` with voice `sid`, handing each part of the sound (16-bit mono) to `part` as soon as it is made; `part` answers
     * false to stop. Throws when it could not be made.
     */
    fun generate(text: String, sid: Int, speed: Float, part: (ShortArray) -> Boolean)
}

/**
 * sherpa-onnx's OfflineTts over the Kokoro model in `paths` (the Mac's tts-worker.js ttsConfig). Thin, with no logic worth a unit
 * test: KokoroSpeakerDeviceTest runs the real model on a phone. Neither the words nor the sound are kept or logged.
 */
class SherpaKokoroEngine(paths: TtsPaths, cpus: Int = Runtime.getRuntime().availableProcessors()) : TtsEngine {
    private val tts = OfflineTts(
        null,
        OfflineTtsConfig(
            model = OfflineTtsModelConfig(
                kokoro = OfflineTtsKokoroModelConfig(
                    model = paths.model, voices = paths.voices, tokens = paths.tokens, dataDir = paths.dataDir, lexicon = paths.lexicon, lang = "en-us",
                ),
                numThreads = (cpus - 1).coerceIn(1, MAX_THREADS),
                debug = false,
                provider = "cpu",
            ),
            maxNumSentences = 1,
        ),
    )

    @Volatile private var closed = false

    override val sampleRate: Int = tts.sampleRate()
    override val speakers: Int = tts.numSpeakers()

    @Synchronized override fun generate(text: String, sid: Int, speed: Float, part: (ShortArray) -> Boolean) {
        check(!closed) { "the engine is closed" }
        // An object, not a lambda: sherpa's native code calls this by its own method name and types ("invoke" taking a float array
        // and giving an Int), which a lambda compiled as a method reference on Android does not have (it crashed the app).
        val callback = object : (FloatArray) -> Int {
            override fun invoke(samples: FloatArray): Int =
                if (part(ShortArray(samples.size) { (samples[it].coerceIn(-1f, 1f) * 32767f).toInt().toShort() })) 1 else 0
        }
        tts.generateWithCallback(text, sid, speed, callback)
    }

    @Synchronized override fun close() {
        if (closed) return
        closed = true
        tts.release()
    }

    private companion object { const val MAX_THREADS = 4 } // measured on the Mac: more did not help, and the rest is the app's
}

/** Where sound goes: the speaker (an AudioTrack), a recording in the tests. */
interface PcmSink {
    /** Plays `pcm` after what was written before; may wait until there is room. */
    fun write(pcm: ShortArray)

    /** Returns when everything written has been heard (or the sink was stopped). */
    suspend fun drain()

    /** Silences it at once, and unblocks a write that is waiting. */
    fun stop()

    /** Frees it. */
    fun release()
}

/** 16-bit mono at `rate`, as the assistant speaks (so the volume keys and Do Not Disturb treat it as Buddy's voice). */
class AudioTrackSink(private val rate: Int) : PcmSink {
    private val minBuffer = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
    private val track = AudioTrack.Builder()
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
        .setTransferMode(AudioTrack.MODE_STREAM)
        .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
        .setBufferSizeInBytes(maxOf(minBuffer * 2, rate)) // about half a second: the engine stays ahead of it
        .build()

    @Volatile private var stopped = false
    @Volatile private var written = 0L
    private var started = false

    /** Frames handed to the speaker so far, and frames it has played (for the device test). */
    val framesWritten: Long get() = written
    fun framesPlayed(): Long = runCatching { track.playbackHeadPosition.toLong() }.getOrDefault(0L)

    override fun write(pcm: ShortArray) {
        if (stopped) return
        if (!started) { started = true; track.play() }
        var at = 0
        while (at < pcm.size && !stopped) {
            val n = track.write(pcm, at, pcm.size - at, AudioTrack.WRITE_BLOCKING)
            if (n <= 0) return
            at += n
            written += n
        }
    }

    override suspend fun drain() {
        var waited = 0
        // the head position counts frames played; give up if it stops moving for a second (a call took the speaker)
        var last = -1
        var still = 0
        while (!stopped && track.playbackHeadPosition.toLong() < written && waited < MAX_DRAIN_MS) {
            val at = track.playbackHeadPosition
            still = if (at == last) still + 1 else 0
            if (still > 100) break
            last = at
            delay(10)
            waited += 10
        }
    }

    override fun stop() {
        stopped = true
        runCatching { track.pause(); track.flush() }
    }

    override fun release() { runCatching { track.release() } }

    private companion object { const val MAX_DRAIN_MS = 120_000 }
}
