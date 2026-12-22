package com.akshatgg.buddy.voice

import com.akshatgg.buddy.agent.AgentJob
import com.akshatgg.buddy.agent.AgentStop
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CancellationException

/**
 * How a request came out, for conversation mode (src/main/wake.js handle()): answered (the window starts again), the words said
 * were not for Buddy or nothing was made of them (the window stays), a goodbye (it ends), or the chat was busy.
 */
enum class TurnEnd { ANSWERED, IGNORED, NOTHING, STOP, BUSY }

/** The spoken chat a hands-free request goes to (the PanelModel behind it). */
interface SpokenChat {
    /** The same chat when it was used within five minutes, so "Priya Sharma" after "Which Priya?" goes on. */
    fun open()
    /** Not on screen: nothing opens, an answer for an app waits in the chat. */
    fun hidden()
    fun sendSpoken(text: String)
    /**
     * Sends the words and waits until the turn is over (answered, and said aloud). `heardWithoutName`: they came with no wake phrase
     * (conversation mode), so the AI may say they were not for Buddy (IGNORED: nothing was said or shown) and a job or a look at
     * the screen is asked about first. NOTHING: the words were not sent, or no answer came.
     */
    suspend fun converse(text: String, heardWithoutName: Boolean): TurnEnd {
        sendSpoken(text)
        return TurnEnd.ANSWERED
    }
    /** The last spoken message is still being answered. */
    val busy: Boolean
    /** The chat is on screen right now: a new wake goes on in it, nothing is reopened. */
    val onScreen: Boolean get() = false
}

/**
 * What follows "Hey <name>": the recording is written down by Buddy's server (only now does anything leave the device),
 * and the words go to a chat of their own, not the panel's, through the same path as the 🎤. The chat answers out loud and
 * asks a card's question out loud; a card needs the spoken yes (or its button) as ever. When the words cannot be had,
 * Buddy says why, out loud and in the speech bubble (`bubble`).
 * Words that come back empty show "I didn't catch that." in the bubble, without a word said.
 */
class HandsFree(
    private val chat: SpokenChat,
    private val talkBack: TalkBack,
    private val transcribe: suspend (ByteArray, String) -> String,
    private val name: () -> String,
    private val bubble: (String) -> Unit = {},
    private val nameHeard: () -> Boolean = { true }, // "Hey <name>" wakes it too, besides "Hey Buddy" (for the words said back)
) {
    /** The last hands-free turn is still being answered: the wake listener waits. */
    val busy: Boolean get() = chat.busy

    /** Whether "Yes?" may be said after a bare wake: not while the chat is still answering (that gets the busy line). */
    fun canAsk(): Boolean = !chat.busy

    /** "Yes?" out loud, so the person knows Buddy heard the wake phrase. */
    suspend fun askYes() = tell(VoiceWords.WakeLines.YES)

    /**
     * `words`: the request already written down early while the person paused (voice/VoiceEarly.kt), when only quiet came
     * after them: they are used as they are and nothing is sent to be written down a second time. Else `wav`.
     * `follow`: a voice with no wake phrase in conversation mode: anything that is not clearly for Buddy (noise, "you", the
     * prompt written back, a TV) is dropped without a word, and a goodbye ends the conversation (the Mac's handle()).
     * `short`: a follow-up of little voice (FOLLOW.SHORT_MIN_MS to MIN_SPEECH_MS): after a goodbye and the hallucination check it goes on
     * only if it is an instant command (FollowShort.allowed); anything else short is dropped without a word, the window staying.
     * Every request has the wake phrase said again at its start taken off ("Hey Max, open YouTube" is "open YouTube").
     */
    suspend fun request(wav: ByteArray?, early: String? = null, follow: Boolean = false, short: Boolean = false): TurnEnd {
        // A follow-up is not told off for a busy chat: it was never called.
        if (chat.busy) {
            if (follow) return TurnEnd.NOTHING
            tell(VoiceWords.WakeLines.STILL_BUSY) // not written down: the chat would drop it
            return TurnEnd.BUSY
        }
        val ready = early?.trim().orEmpty()
        if (ready.isEmpty() && (wav == null || wav.isEmpty())) return TurnEnd.NOTHING // nothing heard: stay quiet, the person just says the wake words again
        val heard = if (ready.isNotEmpty()) ready else try {
            transcribe(wav!!, "audio/wav").trim()
        } catch (e: CancellationException) {
            throw e
        } catch (e: BuddyError) {
            tell(if (e.code == "network" || e.code == "timeout") VoiceWords.NO_INTERNET else e.message.orEmpty())
            return TurnEnd.NOTHING
        } catch (e: Exception) {
            return TurnEnd.NOTHING
        }
        // The prompt written back on near-silence was never said.
        val words = if (PromptEcho.echoesPrompt(heard)) "" else heard
        if (words.isEmpty() || !HearingRules.hasLetters(words)) { // nothing, or only a "." (what Whisper writes for a silence)
            if (!follow) bubble(VoiceWords.DIDNT_CATCH) // shown, not said: the person just says the wake words again
            return TurnEnd.NOTHING
        }
        // "Hey Buddy, stop" while a phone job runs stops it, whatever the chat is doing: not a new request.
        if (AgentJob.stopHeard(words) && AgentStop.request(AgentStop.Reason.WAKE_WORD)) return TurnEnd.STOP
        // A follow-up while a phone job runs is not for the chat: the job is still the one thing being done.
        if (follow && AgentStop.running) return TurnEnd.NOTHING
        val said = HearingRules.stripWake(words, name())
        if (said.isEmpty()) return TurnEnd.NOTHING // only the name again: no request
        // "Thanks", "nothing", "bas karo": the conversation is over, and Buddy says nothing more.
        if (HearingRules.isStopPhrase(said, name())) return TurnEnd.STOP
        // Whisper's words for near-silence ("you", "Indeed, hi.") in a follow-up: nobody spoke to Buddy.
        if (follow && HearingRules.isHallucination(said)) return TurnEnd.NOTHING
        // A short follow-up is a goodbye (above) or an instant command, nothing else: a cough that Whisper wrote words for is as short.
        if (follow && short && !FollowShort.allowed(said, listOf(name()))) return TurnEnd.NOTHING
        if (!chat.onScreen) { // on screen, the words go into the chat the person is looking at
            chat.open()
            chat.hidden()
        }
        return chat.converse(said, follow)
    }

    private suspend fun tell(line: String) {
        bubble(line)
        talkBack.say(line)
    }
}
