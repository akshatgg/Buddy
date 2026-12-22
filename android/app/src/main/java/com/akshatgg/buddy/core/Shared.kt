package com.akshatgg.buddy.core

import android.content.Context
import com.akshatgg.buddy.agent.AgentData
import com.akshatgg.buddy.ai.providers.ProviderFacts
import com.akshatgg.buddy.voice.ModelSpec
import com.akshatgg.buddy.voice.HearingModelSpec
import com.akshatgg.buddy.voice.SpeakerModelSpec
import com.akshatgg.buddy.voice.TtsModelSpec
import com.akshatgg.buddy.voice.TtsVoice
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

/** CHAT_LIMITS in shared/prompts.js: how much of the chat, of the facts and of an answer's lists is kept. */
data class ChatLimits(
    val history: Int, val historyChars: Int, val facts: Int, val factChars: Int, val nameChars: Int,
    val notes: Int, val remember: Int, val rememberChars: Int,
)

/**
 * What the Mac and the phone must say the same way: prompts, limits, messages and provider facts. It is read from
 * shared.json, which tools/sync-android-shared.js makes from shared/, so the two apps cannot drift apart.
 */
class Shared(json: String) {
    private val root = Json.parseToJsonElement(json).jsonObject

    private fun strings(name: String): Map<String, String> =
        root.getValue(name).jsonObject.mapValues { it.value.jsonPrimitive.content }

    val maxTokens: Int = root.getValue("maxTokens").jsonPrimitive.int

    private val limits = root.getValue("limits").jsonObject
    val limitInstruction: Int = limits.getValue("instruction").jsonPrimitive.int
    val limitText: Int = limits.getValue("text").jsonPrimitive.int
    val limitImageChars: Int = limits.getValue("imageChars").jsonPrimitive.int

    val tones: List<String> = root.getValue("tones").jsonArray.map { it.jsonPrimitive.content }
    val defaultTone: String = root.getValue("defaultTone").jsonPrimitive.content

    private val system = root.getValue("system").jsonObject
    val writeSystem: Map<String, String> = system.getValue("write").jsonObject.mapValues { it.value.jsonPrimitive.content }
    val fixSystem: String = system.getValue("fix").jsonPrimitive.content
    val checkSystem: String = system.getValue("check").jsonPrimitive.content

    private val check = root.getValue("check").jsonObject
    val checkDefaultQuestion: String = check.getValue("defaultQuestion").jsonPrimitive.content
    val checkQuestionPrefix: String = check.getValue("questionPrefix").jsonPrimitive.content

    val messages: Map<String, String> = strings("messages")

    // Buddy where you type (shared/tag.js): its system prompt, a user turn as the Mac builds it, and its refusal.
    private val tag = root.getValue("tag").jsonObject
    val tagSystem: String = tag.getValue("system").jsonPrimitive.content
    val tagUserExample: String = tag.getValue("userExample").jsonPrimitive.content
    val tagEmpty: String = tag.getValue("empty").jsonPrimitive.content

    // The chat (the panel's one request): its system prompt, the kinds of answer, its limits and refusals.
    private val chat = root.getValue("chat").jsonObject
    val chatSystem: String = chat.getValue("system").jsonPrimitive.content
    val chatKinds: List<String> = chat.getValue("kinds").jsonArray.map { it.jsonPrimitive.content }
    val chatLimits: ChatLimits = chat.getValue("limits").jsonObject.let { l ->
        fun int(name: String) = l.getValue(name).jsonPrimitive.int
        ChatLimits(
            history = int("history"), historyChars = int("historyChars"), facts = int("facts"), factChars = int("factChars"),
            nameChars = int("nameChars"), notes = int("notes"), remember = int("remember"), rememberChars = int("rememberChars"),
        )
    }
    val chatMessages: Map<String, String> = chat.getValue("messages").jsonObject.mapValues { it.value.jsonPrimitive.content }
    /** What Buddy may remember: cleanFact's limits and patterns, read by ai/MemoryRules.kt. */
    val memoryRules: JsonObject = root.getValue("memoryRules").jsonObject

    // What Buddy knows, kept with the account (shared/memory-sync.js): the most changes one sync sends (and an outbox
    // keeps), and the most forgotten ids a record remembers. Read by store/MemorySync.kt.
    private val memorySync = root.getValue("memorySync").jsonObject
    val memoryMaxOps: Int = memorySync.getValue("maxOps").jsonPrimitive.int
    val memoryMaxGone: Int = memorySync.getValue("maxGone").jsonPrimitive.int

    // Buddy's ears (shared/voice-model.js): the Vosk model's name and its zip, which Android downloads.
    val voiceModel: ModelSpec = root.getValue("voiceModel").jsonObject.let { v ->
        val zip = v.getValue("zip").jsonObject
        ModelSpec(
            name = v.getValue("name").jsonPrimitive.content, url = zip.getValue("url").jsonPrimitive.content,
            sha256 = zip.getValue("sha256").jsonPrimitive.content, bytes = zip.getValue("bytes").jsonPrimitive.long,
        )
    }

    val voiceModelMissing: Set<String> =
        root.getValue("voiceModel").jsonObject.getValue("missing").jsonArray.map { it.jsonPrimitive.content }.toSet()

    // "Only my voice" (shared/my-voice.js): the speaker model Android downloads, a single .onnx file.
    val speakerModel: SpeakerModelSpec = root.getValue("speakerModel").jsonObject.let { v ->
        SpeakerModelSpec(
            name = v.getValue("name").jsonPrimitive.content, file = v.getValue("file").jsonPrimitive.content,
            url = v.getValue("url").jsonPrimitive.content, sha256 = v.getValue("sha256").jsonPrimitive.content,
            bytes = v.getValue("bytes").jsonPrimitive.long, dim = v.getValue("dim").jsonPrimitive.int,
        )
    }

    // Buddy's sharper ears (shared/hearing-model.js): the .tar.gz Android downloads when the wake switch is on.
    val hearingModel: HearingModelSpec = root.getValue("hearingModel").jsonObject.let { v ->
        val files = v.getValue("files").jsonObject
        fun file(key: String) = files.getValue(key).jsonPrimitive.content
        HearingModelSpec(
            name = v.getValue("name").jsonPrimitive.content, url = v.getValue("url").jsonPrimitive.content,
            sha256 = v.getValue("sha256").jsonPrimitive.content, bytes = v.getValue("bytes").jsonPrimitive.long,
            encoder = file("encoder"), decoder = file("decoder"), joiner = file("joiner"), tokens = file("tokens"), vad = file("vad"),
        )
    }
    // The natural voice (shared/tts-model.js): the model Android downloads when it is switched on, the voices to choose from,
    // and the short fixed lines whose sound is kept (src/main/fixed-lines.js).
    val ttsModel: TtsModelSpec = root.getValue("ttsModel").jsonObject.let { v ->
        fun list(name: String) = v.getValue(name).jsonArray.map { it.jsonPrimitive.content }
        val files = v.getValue("files").jsonObject.mapValues { it.value.jsonPrimitive.content }
        TtsModelSpec(
            name = v.getValue("name").jsonPrimitive.content, file = v.getValue("file").jsonPrimitive.content,
            url = v.getValue("url").jsonPrimitive.content, sha256 = v.getValue("sha256").jsonPrimitive.content,
            bytes = v.getValue("bytes").jsonPrimitive.long, keep = list("keep").toSet(), keepSuffixes = list("keepSuffixes"),
            model = files.getValue("model"), voices = files.getValue("voices"), tokens = files.getValue("tokens"),
            dataDir = files.getValue("dataDir"), lexiconUs = files.getValue("lexiconUs"), lexiconZh = files.getValue("lexiconZh"),
            sampleRate = v.getValue("sampleRate").jsonPrimitive.int,
        )
    }
    val ttsVoices: List<TtsVoice> = root.getValue("ttsVoices").jsonArray.map { element ->
        val v = element.jsonObject
        TtsVoice(
            id = v.getValue("id").jsonPrimitive.content, sid = v.getValue("sid").jsonPrimitive.int,
            name = v.getValue("name").jsonPrimitive.content, label = v.getValue("label").jsonPrimitive.content,
        )
    }
    /** The model's size in megabytes, to the nearest ten: what Settings says it costs. */
    val ttsModelMb: Int get() = ((ttsModel.bytes + 5_000_000) / 10_000_000 * 10).toInt()
    val defaultTtsVoice: String = root.getValue("defaultTtsVoice").jsonPrimitive.content
    val ttsFixedLines: List<String> = root.getValue("ttsFixedLines").jsonArray.map { it.jsonPrimitive.content }

    /** The phone's agent (shared/agent/): its prompts whole, its limits, lists and words, read by agent/. */
    val agent: AgentData = AgentData(root.getValue("agent").jsonObject)

    val providers: List<ProviderFacts> = root.getValue("providers").jsonArray.map { element ->
        val p = element.jsonObject
        ProviderFacts(
            id = p.getValue("id").jsonPrimitive.content,
            label = p.getValue("label").jsonPrimitive.content,
            keyUrl = p.getValue("keyUrl").jsonPrimitive.content,
            keyPrefixes = p.getValue("keyPrefixes").jsonArray.map { it.jsonPrimitive.content },
            fallbackModels = p.getValue("fallbackModels").jsonArray.map { it.jsonPrimitive.content },
        )
    }

    companion object {
        fun load(context: Context): Shared =
            Shared(context.assets.open("shared.json").bufferedReader().use { it.readText() })
    }
}
