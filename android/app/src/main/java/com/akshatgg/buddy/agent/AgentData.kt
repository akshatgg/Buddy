package com.akshatgg.buddy.agent

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

/** What a job may use: its steps, time and screenshots, and (when set) the most acts. See Limits.kt. */
data class Limits(val maxSteps: Int, val maxMs: Long, val maxShots: Int, val maxActions: Int? = null)

/** AGENT_LIMITS in shared/agent/prompt.js: how much of each part of a step's user turn is kept. */
data class PromptLimits(
    val goal: Int, val logLines: Int, val logLine: Int, val lastOutput: Int, val note: Int, val screen: Int,
    val facts: Int, val factChars: Int, val nameChars: Int,
)

/** The loop's numbers (LOOP_NUMBERS in shared/agent/loop.js). */
data class LoopNumbers(val keepLog: Int, val maxFails: Int, val maxRepeats: Int, val maxBad: Int, val maxAsks: Int, val submitKeys: List<String>)

/** The words the loop says and tells the AI (LOOP_LINES, FEEDBACK in shared/agent/loop.js). `{what}` in a feedback line is the step in a few words. */
data class LoopLines(
    val stopped: String, val locked: String, val tookOver: String, val sameThing: String, val failing: String, val badReplies: String,
    val passwordApp: String,
)
data class Feedback(val stale: String, val noChange: String, val stillNoChange: String, val doneNoChange: String, val doneAfterActs: String) {
    fun noChange(what: String) = noChange.replace("{what}", what)
    fun stillNoChange(what: String) = stillNoChange.replace("{what}", what)
}

/**
 * Everything the phone's agent reads from the shared.json `agent` block (made by tools/sync-android-shared.js from
 * shared/agent/): the two system prompts whole (the AI is told exactly this), the limits, the lists and the words. Nothing
 * of it is typed again in Kotlin, so the Mac and the phone cannot drift apart.
 */
class AgentData(val root: JsonObject) {
    private fun strings(o: JsonObject) = o.mapValues { it.value.jsonPrimitive.content }
    private fun list(name: String) = root.getValue(name).jsonArray.map { it.jsonPrimitive.content }

    /** The system prompt for an AI that clicks in pixels, and for one that clicks on the 0-1000 grid. */
    val systemPixels: String = root.getValue("system").jsonObject.getValue("pixels").jsonPrimitive.content
    val systemGrid: String = root.getValue("system").jsonObject.getValue("grid").jsonPrimitive.content
    fun system(coords: String): String = if (coords == "grid") systemGrid else systemPixels

    /** The most tokens a version 2 reply may take. */
    val maxTokens: Int = root.getValue("maxTokens").jsonPrimitive.int

    val limits: PromptLimits = root.getValue("limits").jsonObject.let { l ->
        fun n(name: String) = l.getValue(name).jsonPrimitive.int
        PromptLimits(n("goal"), n("logLines"), n("logLine"), n("lastOutput"), n("note"), n("screen"), n("facts"), n("factChars"), n("nameChars"))
    }

    /** STEP_LIMITS (and `maxBatch`) in shared/agent/actions.js. */
    val stepLimits: Map<String, Int> = root.getValue("stepLimits").jsonObject.mapValues { it.value.jsonPrimitive.int }
    val maxBatch: Int = stepLimits.getValue("maxBatch")

    val ranks: Map<String, Limits> = root.getValue("ranks").jsonObject.mapValues { (_, v) ->
        val o = v.jsonObject
        Limits(o.getValue("maxSteps").jsonPrimitive.int, o.getValue("maxMs").jsonPrimitive.long, o.getValue("maxShots").jsonPrimitive.int)
    }
    val actionsPerStep: Int = root.getValue("actionsPerStep").jsonPrimitive.int

    /** What this phone can do, in the order its prompt lists it. */
    val abilities: List<String> = list("abilities")
    val batchEnders: Set<String> = list("batchEnders").toSet()
    val changeChecked: Set<String> = list("changeChecked").toSet()
    val needsPicture: Set<String> = list("needsPicture").toSet()

    val loopLines: LoopLines = strings(root.getValue("loopLines").jsonObject).let {
        LoopLines(it.getValue("stopped"), it.getValue("locked"), it.getValue("tookOver"), it.getValue("sameThing"), it.getValue("failing"),
            it.getValue("badReplies"), it.getValue("passwordApp"))
    }
    val loopNumbers: LoopNumbers = root.getValue("loopNumbers").jsonObject.let { n ->
        fun i(name: String) = n.getValue(name).jsonPrimitive.int
        LoopNumbers(i("keepLog"), i("maxFails"), i("maxRepeats"), i("maxBad"), i("maxAsks"), n.getValue("submitKeys").jsonArray.map { it.jsonPrimitive.content })
    }
    val feedback: Feedback = strings(root.getValue("feedback").jsonObject).let {
        Feedback(it.getValue("stale"), it.getValue("noChange"), it.getValue("stillNoChange"), it.getValue("doneNoChange"), it.getValue("doneAfterActs"))
    }
    val whyDropped: Map<String, String> = strings(root.getValue("whyDropped").jsonObject)

    /** The runner's own lines for the phone (the "off" and "consent" lines, the reasons there is no route, ...): read by the runner. */
    val runnerLines: JsonObject = root.getValue("runnerLines").jsonObject
    val settingsPages: List<String> = list("settingsPages")

    val safety: SafetyData = SafetyData(root.getValue("safety").jsonObject)
}

/** A JavaScript regular expression, given as its source and flags in shared.json, as a Kotlin one (only the `i` flag is used). */
internal fun jsRegex(o: JsonObject): Regex =
    Regex(o.getValue("source").jsonPrimitive.content, if (o.getValue("flags").jsonPrimitive.content.contains('i')) setOf(RegexOption.IGNORE_CASE) else emptySet())

/** The lists and patterns riskOf reads (SAFETY_DATA in shared/agent/safety.js), with the phone's own lists under `android`. */
class SafetyData(root: JsonObject) {
    private fun list(o: JsonObject, name: String) = o.getValue(name).jsonArray.map { it.jsonPrimitive.content }

    val riskWords = list(root, "riskWords")
    val comfortWords = list(root, "comfortWords")
    val comfortNames = list(root, "comfortNames")
    val comfortRoles = list(root, "comfortRoles")
    val changeRoles = list(root, "changeRoles")
    val buttonRoles = list(root, "buttonRoles")
    val messagingTitles = list(root, "messagingTitles")
    val payTitles = list(root, "payTitles")
    val lookalikes: Map<Char, String> = root.getValue("lookalikes").jsonObject.entries.associate { (k, v) -> k[0] to v.jsonPrimitive.content }
    val questionMax: Int = root.getValue("questionMax").jsonPrimitive.int
    val safeTypes = list(root, "safeTypes")
    val payActs = list(root, "payActs")
    val acting = list(root, "acting")
    val passwordNames = jsRegex(root.getValue("passwordNames").jsonObject)
    val passwordPages = jsRegex(root.getValue("passwordPages").jsonObject)
    val secretPaths = jsRegex(root.getValue("secretPaths").jsonObject)
    val messagingNames = jsRegex(root.getValue("messagingNames").jsonObject)
    val downloadLinks = jsRegex(root.getValue("downloadLinks").jsonObject)

    /** Settings Buddy never changes: the words (with spaces round them) a name is matched against, and why. */
    val settingsNever: List<Pair<String, String>> =
        (root.getValue("settingsNever") as JsonArray).map { it.jsonObject.getValue("words").jsonPrimitive.content to it.jsonObject.getValue("why").jsonPrimitive.content }

    private val android = root.getValue("android").jsonObject
    val passwordApps: Set<String> = list(android, "passwordApps").toSet()
    val terminalApps: Set<String> = list(android, "terminalApps").toSet()
    val messagingApps: Set<String> = list(android, "messagingApps").toSet()
    val settingsApps: Set<String> = list(android, "settingsApps").toSet()
    val installApps: Set<String> = list(android, "installApps").toSet()
    val payApps: Set<String> = list(android, "payApps").toSet()
    val safeSchemes: List<String> = list(android, "safeSchemes")
    val installerFiles = jsRegex(android.getValue("installerFiles").jsonObject)
}
