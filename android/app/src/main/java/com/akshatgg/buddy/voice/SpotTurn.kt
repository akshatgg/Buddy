package com.akshatgg.buddy.voice

import kotlin.math.abs

/** A wake the voice history has decided: where the request begins and where the phrase is, and whether it follows in the same breath. */
data class WakeDecision(val follows: Boolean, val phrase: String, val fromSample: Long, val phraseFrom: Long, val phraseTo: Long)

/**
 * The wake loop's turn with the keyword spotter (src/renderer/ear/ear-core.js createSpotTurn): the voice detector's windows fill a
 * history of where a voice was, and a spot that counts (HearingRules.wakeFromSpot) waits for the history to say what follows it: a
 * voice in the 700 ms after the phrase is a request in the same breath, quiet is "Yes?". The history keeps `keepSamples`.
 */
class SpotTurn(private val phrases: List<String>, keepSamples: Long = 25L * 16000) {
    val history = HearingRules.VadHistory(keepSamples)
    private var pending: SpotWake? = null
    private var lastEnd: Long? = null // where the last wake's phrase ended: the spotter and the recognizer can both hear the same "hey max"

    /** The voice detector's flags: `flags[i]` is the window of `window` samples that begins at `from + i * window`. */
    fun vad(from: Long, flags: List<Boolean>, window: Int = HearingRules.VAD.window) {
        flags.forEachIndexed { i, speech -> history.add(VadWindow(from + i.toLong() * window, from + (i + 1).toLong() * window, speech)) }
    }

    /** Whether this spot is a wake that now waits for the decision. A second one while one waits is not. */
    fun spot(spot: Spot): Boolean {
        if (pending != null) return false
        val wake = HearingRules.wakeFromSpot(spot, phrases) ?: return false
        val last = lastEnd
        if (last != null && abs(wake.fromSample - last) < SAME_PHRASE) return false // the same phrase, heard by both
        lastEnd = wake.fromSample
        pending = wake
        return true
    }

    val waiting: Boolean get() = pending != null

    /** The decision once the window after the phrase is over (or a voice came in it); null while nothing waits or it still waits. */
    fun decide(): WakeDecision? {
        val wake = pending ?: return null
        val verdict = HearingRules.followDecision(history, wake.fromSample, history.end(), wake.afterMs)
        if (verdict == Follow.WAIT) return null
        pending = null
        return WakeDecision(verdict == Follow.FOLLOWS, wake.phrase, wake.fromSample, wake.phraseFrom, wake.phraseTo)
    }

    fun cancel() { pending = null }

    private companion object { const val SAME_PHRASE = 24_000 }
}
