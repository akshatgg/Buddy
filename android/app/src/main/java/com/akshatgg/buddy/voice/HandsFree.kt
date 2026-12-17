package com.akshatgg.buddy.voice

import com.akshatgg.buddy.agent.AgentJob
import com.akshatgg.buddy.agent.AgentStop
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CancellationException

/** The spoken chat a hands-free request goes to (the PanelModel behind it). */
interface SpokenChat {
    /** The same chat when it was used within five minutes, so "Priya Sharma" after "Which Priya?" goes on. */
    fun open()
    /** Not on screen: nothing opens, an answer for an app waits in the chat. */
    fun hidden()
    fun sendSpoken(text: String)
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
     */
    suspend fun request(wav: ByteArray?, early: String? = null) {
        if (chat.busy) return tell(VoiceWords.WakeLines.STILL_BUSY) // not written down: the chat would drop it
        val ready = early?.trim().orEmpty()
        if (ready.isEmpty() && (wav == null || wav.isEmpty())) return // nothing heard: stay quiet, the person just says the wake words again
        val words = if (ready.isNotEmpty()) ready else try {
            transcribe(wav!!, "audio/wav").trim()
        } catch (e: CancellationException) {
            throw e
        } catch (e: BuddyError) {
            return tell(if (e.code == "network" || e.code == "timeout") VoiceWords.NO_INTERNET else e.message.orEmpty())
        } catch (e: Exception) {
            return
        }
        if (words.isEmpty()) return bubble(VoiceWords.DIDNT_CATCH) // shown, not said: the person just says the wake words again
        // "Hey Buddy, stop" while a phone job runs stops it, whatever the chat is doing: not a new request.
        if (AgentJob.stopHeard(words) && AgentStop.request(AgentStop.Reason.WAKE_WORD)) return
        if (!chat.onScreen) { // on screen, the words go into the chat the person is looking at
            chat.open()
            chat.hidden()
        }
        chat.sendSpoken(words)
    }

    private suspend fun tell(line: String) {
        bubble(line)
        talkBack.say(line)
    }
}
