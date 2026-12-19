package com.akshatgg.buddy.ai

import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.core.Shared
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/** TAG is Buddy where you type: the person's own text, tagged with "@buddy" and what to do (typing/Tag.kt). */
enum class Action(val id: String) { WRITE("write"), FIX("fix"), CHECK("check"), CHAT("chat"), TAG("tag") }

/** One message of the chat so far: `from` is "you" or "buddy". */
data class ChatTurn(val from: String, val text: String)

/**
 * What an action is asked with. write, fix and check use the first four, and a tag `text` and `instruction`; a chat (shared/prompts.js chatPrompt) uses
 * `message` and the rest, and `image` on its second step. Android never sends the desktop's `projects`.
 */
data class AskInput(
    val instruction: String? = null,
    val tone: String? = null,
    val text: String? = null,
    val image: String? = null,
    val message: String? = null,
    val selection: String? = null,
    val box: String? = null,
    val history: List<ChatTurn>? = null,
    val facts: List<String>? = null,
    val appName: String? = null,
    val userName: String? = null,
    val step: Int? = null,
    /** The chat's: this app can message people on WhatsApp (the panel's chat says so; the iPhone web app does not). */
    val canMessage: Boolean? = null,
    /** The chat's: this app can call, open apps, see the phone's calls, read its notifications (shared/prompts.js chatPrompt). */
    val canCall: Boolean? = null,
    val canOpen: Boolean? = null,
    val canSeeCalls: Boolean? = null,
    val canReadNotifs: Boolean? = null,
    /** The chat's: this app can use the phone for them (the "do" kind), when "Use my phone for me" is on and Accessibility is on. */
    val canDo: Boolean? = null,
    /** The chat's: these words were heard without "Hey <name>", so the AI may answer "ignore" for side talk (conversation mode). */
    val heardWithoutName: Boolean? = null,
    /** The chat's: the message is a plain question to answer in words, never a "do"; `now` is the date and time it may use. */
    val answerOnly: Boolean? = null,
    val now: String? = null,
)

/** A chat answer as parseChat reads it (shared/prompts.js): never null, whatever the AI wrote. */
data class ChatReply(
    val kind: String,
    val say: String,
    val text: String,
    val notes: List<String>,
    val doIt: Boolean,
    val send: Boolean,
    val remember: List<String>,
    val again: Boolean,
    /** Who a "message" is to; empty for every other kind. */
    val to: String = "",
    /** How a "call" is made: phone, whatsapp or whatsapp_video; empty for every other kind. */
    val how: String = "",
    /** The app an "open" opens, or the app a "notifs" asks about (empty for all of them); empty for every other kind. */
    val app: String = "",
    /** Which calls a "calls" asks about: now or missed; empty for every other kind. */
    val what: String = "",
    /** A "mail"'s subject line; empty for every other kind. (Its `to` is the address, or empty.) */
    val subject: String = "",
)

data class Prompt(val system: String, val user: String, val image: String?)

sealed interface CheckResult {
    data class Verdict(val good: Boolean, val problems: List<String>, val corrected: String?) : CheckResult
    data class Raw(val text: String) : CheckResult
}

/**
 * The prompts behind Buddy's three actions, from shared.json (made from shared/prompts.js), so the phone asks exactly
 * what the Mac and the server ask.
 */
class Prompts(private val shared: Shared) {
    /** The longest answer asked of an AI, in tokens (MAX_TOKENS in shared/prompts.js). */
    val maxTokens: Int get() = shared.maxTokens

    private fun requireText(value: String?, max: Int, emptyMessage: String, tooLong: String): String {
        val text = value?.trim().orEmpty()
        if (text.isEmpty()) throw BuddyError("bad_request", emptyMessage)
        if (text.length > max) throw BuddyError("bad_request", tooLong)
        return text
    }

    fun build(action: Action, input: AskInput): Prompt {
        val m = shared.messages
        return when (action) {
            Action.WRITE -> {
                val instruction = requireText(input.instruction, shared.limitInstruction, m.getValue("writeEmpty"), m.getValue("tooLongInstruction"))
                val tone = if (input.tone in shared.tones) input.tone!! else shared.defaultTone
                Prompt(shared.writeSystem.getValue(tone), instruction, null)
            }
            Action.FIX -> Prompt(shared.fixSystem, requireText(input.text, shared.limitText, m.getValue("fixEmpty"), m.getValue("tooLongText")), null)
            Action.CHAT -> chatPrompt(shared, input)
            Action.TAG -> tagPrompt(input)
            Action.CHECK -> {
                val image = input.image.orEmpty()
                if (image.isEmpty()) throw BuddyError("bad_request", m.getValue("checkEmpty"))
                if (image.length > shared.limitImageChars) throw BuddyError("bad_request", m.getValue("checkTooBig"))
                val question = input.instruction?.trim()?.take(shared.limitInstruction).orEmpty()
                Prompt(shared.checkSystem, if (question.isNotEmpty()) shared.checkQuestionPrefix + question else shared.checkDefaultQuestion, image)
            }
        }
    }

    /**
     * Buddy where you type, as shared/prompts.js buildPrompt('tag'): the instruction ("fix" when there is none), then
     * the text to rewrite. Nothing to rewrite is refused in the Mac's words.
     */
    private fun tagPrompt(input: AskInput): Prompt {
        val m = shared.messages
        val text = jsTrim(input.text.orEmpty())
        if (text.isEmpty()) throw BuddyError("bad_request", shared.tagEmpty)
        if (text.length > shared.limitText) throw BuddyError("bad_request", m.getValue("tooLongText"))
        val instruction = jsTrim(input.instruction.orEmpty())
        if (instruction.length > shared.limitInstruction) throw BuddyError("bad_request", m.getValue("tooLongInstruction"))
        return Prompt(shared.tagSystem, "Instruction: ${instruction.ifEmpty { "fix" }}\n\nTheir text:\n\"\"\"\n$text\n\"\"\"", null)
    }

    /** Read a chat answer as shared/prompts.js parseChat does. */
    fun parseChat(text: String?): ChatReply = readChat(shared, text)

    companion object {
        private val FENCE_START = Regex("^```(?:json)?\\s*", RegexOption.IGNORE_CASE)
        private val FENCE_END = Regex("\\s*```$")

        /** Read the Check-screen answer: its verdict, or the model's own text when it did not answer in the JSON shape. */
        fun parseCheck(text: String?): CheckResult {
            val raw = text.orEmpty().trim()
            val cleaned = raw.replace(FENCE_START, "").replace(FENCE_END, "")
            val j = runCatching { Json.parseToJsonElement(cleaned) as? JsonObject }.getOrNull() ?: return CheckResult.Raw(raw)
            val verdict = (j["verdict"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val problems = runCatching { j["problems"]?.jsonArray }.getOrNull()
            if ((verdict != "good" && verdict != "problems") || problems == null) return CheckResult.Raw(raw)
            val corrected = (j["corrected"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }
            return CheckResult.Verdict(
                good = verdict == "good",
                problems = problems.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.take(5),
                corrected = corrected,
            )
        }
    }
}
