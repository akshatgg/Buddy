package com.akshatgg.buddy.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Conversation mode's window (src/main/wake.js: `conv`, `windowTimer`): after an answer to a request that began with the wake
 * phrase Buddy keeps listening for `windowMs`, and a voice with no wake phrase is then a request. Every answered turn restarts
 * the window (`begin`); `end` closes it (a goodbye, the switch turned off, the listening stopped). `onEnd` is told when it is
 * over, however it ended, so the face can stop listening. The window's clock is `scope`'s: a test brings a virtual one.
 */
class Conversation(
    private val scope: CoroutineScope,
    private val windowMs: Long = HearingRules.FOLLOW.WINDOW_MS.toLong(),
    private val onEnd: () -> Unit = {},
) {
    @Volatile var on = false
        private set
    private var timer: Job? = null

    /** An answered turn: the window is open for `windowMs` from now. */
    @Synchronized fun begin() {
        timer?.cancel()
        on = true
        timer = scope.launch {
            delay(windowMs)
            end()
        }
    }

    /**
     * What a request that came out as `how` does to the window (wake.js handle()): a goodbye ends it; an answer to a request that
     * began with the wake phrase, and any follow-up (even talk that was not for Buddy), starts it again; the rest (nothing made
     * of the words, the chat busy) leaves it as it is. With `enabled` false (Settings, or the ears cannot hear a voice with no
     * phrase) it is never started.
     */
    fun turnEnded(how: TurnEnd, follow: Boolean, enabled: Boolean = true) {
        when {
            how == TurnEnd.STOP -> end()
            enabled && (follow || how == TurnEnd.ANSWERED) -> begin()
        }
    }

    /** The conversation is over (idempotent). */
    fun end() {
        val was = synchronized(this) {
            timer?.cancel()
            timer = null
            on.also { on = false }
        }
        if (was) onEnd()
    }
}

/**
 * A follow-up with little voice (FOLLOW.shortMinMs to minSpeechMs) is usually a cough or a click that Whisper wrote words for, but a
 * few real words are this short: "thanks", "bas", "pause", "next", "mute". Only those are acted on: a goodbye or an instant command
 * (shared/follow-short.js shortFollowAllowed). Anything else short is dropped, the window staying as it is.
 */
object FollowShort {
    fun allowed(words: String?, names: List<String> = emptyList()): Boolean {
        val said = words.orEmpty()
        if (JsText.trim(said).isEmpty()) return false
        if (HearingRules.isStopPhrase(said, names.filter { it.isNotEmpty() }.joinToString(" "))) return true
        return com.akshatgg.buddy.quick.QuickParse.parseCommands(said, names.filter { it.isNotEmpty() }) != null
    }
}

/**
 * Whether written-down words are a finished sentence (ear-core.js looksComplete): two words at least, ending in . ? or ! (not
 * "..." or "…"), so it is surely over; or a one-word goodbye or answer, which is a whole turn of its own.
 */
fun looksComplete(text: String?): Boolean {
    val t = JsText.trim(text.orEmpty()).replace(TRAILING_QUOTES, "")
    if (!SENTENCE_END.containsMatchIn(t) || t.endsWith("...") || t.endsWith("…")) return false
    val words = t.split(JsText.SPACES).filter { it.isNotEmpty() }
    return words.size >= 2 || ONE_WORD_TURN.matches(t)
}

private val TRAILING_QUOTES = Regex("[\"'”’)\\]]+$")
private val SENTENCE_END = Regex("[.?!]$")
private val ONE_WORD_TURN = Regex("^(thanks|thank|stop|bas|bye|okay|ok|yes|no|yeah|sure|done)[.?!]$", RegexOption.IGNORE_CASE)

/**
 * A voice that began with no wake phrase, in the quiet after an answer, followed from its start to its end by the voice
 * detector's windows (ear.js `maybeFollow` / `feedRequest`). The recording begins `preRollMs` before the voice did. It ends after
 * the FOLLOW timing's quiet (or `completeQuietMs` when the words written down early are a finished sentence), after `nothingMs`
 * of nothing, or at `maxMs`; then it is worth sending only when the voice lasted `shortMinMs` (Whisper writes words for a cough), and
 * a voice under `minSpeechMs` is sent as SHORT: acted on only when it is a goodbye or an instant command (FollowShort.allowed).
 * `early` is fed the same levels (1 where a voice was, 0 where not).
 */
class FollowRequest(val from: Long, private val early: Early? = null) {
    /** SHORT: a voice of SHORT_MIN_MS to MIN_SPEECH_MS, sent flagged short (acted on only if FollowShort.allowed). */
    enum class Verdict { LISTEN, SEND, SHORT, DROP }

    private val timing = SpeechEnd(HearingRules.FOLLOW.QUIET_MS.toLong(), HearingRules.FOLLOW.NOTHING_MS.toLong(), HearingRules.FOLLOW.MAX_MS.toLong())
    private var lastVoice = 0L // ms since `from`
    private var seenTo = from
    private var fedTo = from

    /** How long a voice was heard, all together (ms). */
    var speechMs = 0.0
        private set

    /** The sample the voice detector has been followed to. */
    val fedUpTo: Long get() = fedTo

    /** Feeds the windows of the history that are new. `earlyWords`: what the early writing down has, while still good. */
    fun feed(history: HearingRules.VadHistory, earlyWords: String?): Verdict {
        val windows = history.windowsSince(fedTo)
        for (w in windows) {
            val ms = (w.to - from) / HearingRules.SAMPLES_PER_MS
            if (w.speech) {
                speechMs += (w.to - seenTo).toDouble() / HearingRules.SAMPLES_PER_MS
                lastVoice = ms
            }
            seenTo = w.to
            fedTo = w.to
            val level = if (w.speech) 1.0 else 0.0
            early?.feed(level, ms)
            if (timing.feed(level, ms) != End.LISTEN) return verdict()
        }
        val ms = (fedTo - from) / HearingRules.SAMPLES_PER_MS
        if (ms - lastVoice >= HearingRules.FOLLOW.COMPLETE_QUIET_MS && looksComplete(earlyWords)) return verdict()
        return Verdict.LISTEN
    }

    private fun verdict(): Verdict = when {
        !timing.heardVoice || speechMs < HearingRules.FOLLOW.SHORT_MIN_MS -> Verdict.DROP
        speechMs < HearingRules.FOLLOW.MIN_SPEECH_MS -> Verdict.SHORT
        else -> Verdict.SEND
    }
}
