package com.akshatgg.buddy.voice

import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

enum class End { LISTEN, DONE, NOTHING, TOO_LONG }

/**
 * When listening ends, from how loud the microphone is: after `quietMs` of quiet that follows speech, after `nothingMs`
 * in which nothing was said, or at `maxMs`. A port of createVoiceTiming (src/renderer/panel/voice-timing.js), checked
 * against its cases (voice-early-cases.json). Feed it each level with the time it was measured (ms since listening began).
 * Once it has ended, it stays so.
 *
 * What counts as a voice follows the room: the bar is three times the room's level, never under 0.015 and never over
 * 0.06, so a soft voice in a quiet room counts and a fan or a street does not, once its level has been learned. The room's
 * level falls at once to a quieter feed and rises slowly (1 s) to a louder one, and is learned from quiet feeds only.
 */
class SpeechEnd(private val quietMs: Long = QUIET_MS, private val nothingMs: Long = NOTHING_MS, private val maxMs: Long = MAX_MS) {
    private var last = 0L // when the level before came
    private var speech = 0.0 // how long a voice was heard, all together
    private var lastVoice = 0L
    private var floor = FLOOR_START // the room's background level
    private var end: End? = null

    /** Only a voice heard this long in all is a voice; less is noise. */
    val heardVoice: Boolean get() = speech >= MIN_SPEECH_MS

    /** The bar a level must reach to be a voice now. */
    val bar: Double get() = min(SPEECH_BAR, max(MIN_LEVEL, floor * FLOOR_TIMES))

    fun feed(level: Float, ms: Long): End = feed(level.toDouble(), ms)

    fun feed(level: Double, ms: Long): End {
        end?.let { return it }
        val finite = level.isFinite()
        val loud = finite && level >= bar
        val dt = min(max(0L, ms - last), LEVEL_SPAN_MS).toDouble()
        if (loud) {
            speech += dt
            lastVoice = ms
        } else if (finite) {
            floor = if (level < floor) max(FLOOR_MIN, level) else floor + (level - floor) * (1 - exp(-dt / FLOOR_RISE_MS))
        }
        last = max(last, ms)
        end = when {
            heardVoice && !loud && ms - lastVoice >= quietMs -> End.DONE
            ms >= maxMs -> End.TOO_LONG
            !heardVoice && !loud && ms >= nothingMs -> End.NOTHING // a word begun just now is heard out first
            else -> null
        }
        return end ?: End.LISTEN
    }

    companion object {
        const val SPEECH_LEVEL = 0.06f // a voice is at most this loud at the bar's top (the RMS, 0 to 1)
        private const val SPEECH_BAR = 0.06
        const val MIN_LEVEL = 0.015 // the adaptive bar never goes below this
        const val FLOOR_START = 0.01 // the room's level assumed before any is measured
        const val FLOOR_TIMES = 3.0 // a voice is at least this many times the room's level
        const val FLOOR_RISE_MS = 1_000.0 // how fast a rising room level pulls the floor up
        const val FLOOR_MIN = 0.001 // a silent microphone never pulls the floor below this
        const val QUIET_MS = 1_500L
        const val NOTHING_MS = 8_000L
        const val MAX_MS = 60_000L
        const val MIN_SPEECH_MS = 300L
        // A level stands for the sound since the one before it, but for no more than this.
        const val LEVEL_SPAN_MS = 250L
    }
}
