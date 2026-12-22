package com.akshatgg.buddy.voice

import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import java.io.File

/**
 * sherpa-onnx on the device: the keyword spotter, Silero VAD and the streaming recognizer, all over the files of the hearing
 * model. Thin, with no logic worth a unit test: HearingEarsDeviceTest loads the real model on a device. The audio and the words
 * are not kept or logged.
 */
class SherpaParts(private val paths: HearingPaths, private val tmpDir: File) : EarsParts {
    private fun modelConfig() = OnlineModelConfig(
        transducer = OnlineTransducerModelConfig(encoder = paths.encoder, decoder = paths.decoder, joiner = paths.joiner),
        tokens = paths.tokens,
        numThreads = 1,
        provider = "cpu",
        debug = false,
    )

    override fun keywords(text: String, numbers: KwsNumbers): KeywordPort {
        // The spotter reads its keywords from a file, once, as it is built.
        tmpDir.mkdirs()
        val file = File.createTempFile("buddy-kw-", ".txt", tmpDir)
        val spotter = try {
            file.writeText(text)
            KeywordSpotter(
                null,
                KeywordSpotterConfig(
                    featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
                    modelConfig = modelConfig(),
                    maxActivePaths = numbers.maxActivePaths,
                    keywordsFile = file.absolutePath,
                    keywordsScore = numbers.score,
                    keywordsThreshold = numbers.threshold,
                    numTrailingBlanks = numbers.trailingBlanks,
                ),
            )
        } finally {
            file.delete()
        }
        return object : KeywordPort {
            private var stream: OnlineStream = spotter.createStream("")

            override fun feed(window: FloatArray): KwsHit? {
                stream.acceptWaveform(window, 16000)
                while (spotter.isReady(stream)) {
                    spotter.decode(stream)
                    val result = spotter.getResult(stream)
                    if (result.keyword.isNotEmpty()) {
                        // A fresh stream, not reset(): after reset() the next phrase was missed in 2 of 6 clips on the Mac.
                        fresh()
                        return KwsHit(result.keyword, result.timestamps.map { it.toDouble() })
                    }
                }
                return null
            }

            private fun fresh() {
                stream.release()
                stream = spotter.createStream("")
            }

            override fun reset() = fresh()

            override fun close() {
                runCatching { stream.release() }
                spotter.release()
            }
        }
    }

    override fun vad(numbers: VadNumbers): VadPort {
        val vad = Vad(
            null,
            VadModelConfig(
                sileroVadModelConfig = SileroVadModelConfig(
                    model = paths.vad,
                    threshold = numbers.threshold,
                    minSilenceDuration = numbers.minSilence,
                    minSpeechDuration = numbers.minSpeech,
                    windowSize = numbers.window,
                    maxSpeechDuration = 20f,
                ),
                sampleRate = 16000,
                numThreads = 1,
                provider = "cpu",
                debug = false,
            ),
        )
        return object : VadPort {
            override fun feed(window: FloatArray): Boolean {
                vad.acceptWaveform(window)
                val speech = vad.isSpeechDetected()
                while (!vad.empty()) vad.pop()
                return speech
            }

            override fun reset() = vad.reset()

            override fun close() = vad.release()
        }
    }

    override fun names(): NameRecognizer {
        val recognizer = OnlineRecognizer(
            null,
            OnlineRecognizerConfig(
                featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
                modelConfig = modelConfig(),
                decodingMethod = "greedy_search",
            ),
        )
        return object : NameRecognizer {
            override fun createStream(): NameStream {
                val stream = recognizer.createStream("")
                return object : NameStream {
                    override fun accept(samples: FloatArray) = stream.acceptWaveform(samples, 16000)
                    override fun decode() { while (recognizer.isReady(stream)) recognizer.decode(stream) }
                    override fun result(): NameResult {
                        val r = recognizer.getResult(stream)
                        return NameResult(r.tokens.toList(), r.timestamps.map { it.toDouble() })
                    }
                    override fun release() = stream.release()
                }
            }

            override fun close() = recognizer.release()
        }
    }
}
