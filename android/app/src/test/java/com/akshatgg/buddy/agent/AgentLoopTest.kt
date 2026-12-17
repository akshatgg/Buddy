package com.akshatgg.buddy.agent

import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * shared/agent/loop.js on the phone: every scripted job in agent-cases.json (`loop`, made by tools/agent-script.js) run with fakes
 * built from its data, which must do and say what the JavaScript recorded: the AI calls, the acts, the questions, the shown lines,
 * the steps and how the job ended.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AgentLoopTest {
    private val data = AgentCases.data
    private val safety = Safety(data.safety)

    private fun JsonObject.list(name: String): List<JsonElement> = (this[name] as? JsonArray) ?: emptyList()

    /** One scripted job: the fakes, and what they saw. */
    private inner class Script(val case: JsonObject) {
        val observations = case.list("observations").map { it.jsonObject }
        val actAnswers = case.list("acts").map { it.jsonObject }
        val replies = ArrayDeque(case.list("brain"))
        val gateAnswers = case.getValue("gate").jsonObject
        val ask = ArrayDeque(gateAnswers.list("ask").map { it.jsonPrimitive.content == "yes" })
        val askUser = ArrayDeque(gateAnswers.list("askUser").map { it.jsonPrimitive.content })
        val handover = ArrayDeque(gateAnswers.list("handover").map { it.jsonPrimitive.boolean })
        val picture = case.getValue("picture").jsonObject
        val platform = case.strOf("platform") ?: "android"
        var acted = 0 // acts done: the screen served is observation[acted]
        var performed = 0
        lateinit var job: AgentJob

        val turns = ArrayList<JsonObject>()
        val actedActions = ArrayList<JsonObject>()
        val asked = ArrayList<String>()
        val userAsked = ArrayList<String>()
        val handovers = ArrayList<JsonObject>()
        val shown = ArrayList<JsonObject>()
        val chunkStarts = ArrayList<Int>()

        private fun treeQuality(elements: List<Element>) = if (elements.count { it.name.isNotEmpty() } >= 5) "good" else if (elements.isNotEmpty()) "poor" else "none"

        val hands = object : Hands {
            override suspend fun observe(screenshot: Boolean): Observation {
                val o = observations[minOf(acted, observations.size - 1)]
                val elements = o.list("elements").map { elementOf(it.jsonObject) }
                return Observation(
                    app = appOf(o["app"] as? JsonObject), windowTitle = o.strOf("title") ?: "", focused = o.strOf("focused"), secureFocused = o.boolOf("secureFocused") == true,
                    elements = elements, treeQuality = treeQuality(elements), dialog = o.strOf("dialog") ?: "",
                    screen = if (screenshot) screenOf(picture)!!.copy(image = "IMG") else null,
                )
            }

            override suspend fun canonical(action: Action) = action

            override suspend fun riskContext(action: Action, observation: Observation, risky: Boolean): RiskContext {
                val e = action.id?.let { id -> observation.elements.firstOrNull { it.id == id } }
                return RiskContext(
                    platform = platform, app = observation.app, title = observation.windowTitle, target = e?.let { RiskTarget(it.role, it.name) },
                    dialog = observation.dialog, secure = observation.secureFocused, risky = risky, exists = false,
                )
            }

            override suspend fun act(action: Action, observation: Observation, options: ActOptions): ActResult {
                val r = safety.riskOf(canonical(action), riskContext(action, observation, options.risky))
                if (r.level == RiskLevel.NEVER) return ActResult(false, "refused", "I won't do that: ${r.reason}.")
                if (r.level == RiskLevel.ASK && options.approved != r.question) return ActResult(false, "needs_approval", "I need a yes first.", question = r.question)
                actedActions += action.toJson()
                val a = actAnswers.getOrNull(performed)
                performed += 1
                acted += 1
                if (case["pauseAfterAct"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content?.toInt() == performed) job.pause()
                return if (a == null) ActResult(true) else ActResult(
                    ok = a.boolOf("ok") ?: true, code = a.strOf("code"), note = a.strOf("note"), output = a.strOf("output"), question = a.strOf("question"), changed = a.boolOf("changed"),
                )
            }
        }

        val brain = object : Brain {
            override suspend fun step(input: BrainInput, onText: ((String) -> Unit)?): String {
                turns += buildJsonObject {
                    put("step", input.step); put("log", JsonArray(input.log.map { JsonPrimitive(it) })); put("note", input.note); put("lastOutput", input.lastOutput)
                    put("shot", input.observation.screen != null)
                    put("format", input.format)
                    if (input.coords == "grid") put("coords", "grid")
                }
                val next = if (replies.isNotEmpty()) replies.removeFirst() else JsonPrimitive("""{"say":"","action":{"type":"stuck","reason":"No more replies."}}""")
                if (next is JsonObject && next["fail"] != null) throw BuddyError(next.strOf("fail")!!, "the AI call failed")
                if (next is JsonObject && next["chunks"] != null) {
                    val chunks = next.list("chunks").map { it.jsonPrimitive.content }
                    for (chunk in chunks) onText?.invoke(chunk)
                    return chunks.joinToString("")
                }
                return if (next is JsonPrimitive) next.content else next.toString()
            }
        }

        val gate = object : Gate {
            override suspend fun ask(question: String): Boolean { asked += question; return if (ask.isNotEmpty()) ask.removeFirst() else false }
            override suspend fun askUser(question: String): String? { userAsked += question; return if (askUser.isNotEmpty()) askUser.removeFirst() else null }
            override suspend fun handover(text: String, tookOver: Boolean): Boolean {
                handovers += buildJsonObject { put("text", text); put("tookOver", tookOver) }
                return if (handover.isNotEmpty()) handover.removeFirst() else false
            }
        }

        suspend fun run(): AgentResult {
            val l = case.getValue("limits").jsonObject
            val limits = Limits(l.intOf("maxSteps")!!, l.getValue("maxMs").jsonPrimitive.content.toLong(), l.intOf("maxShots")!!, l.intOf("maxActions"))
            var tick = 0L
            job = AgentJob(
                goal = case.strOf("goal")!!, brain = brain, hands = hands, gate = gate, data = data, limits = limits,
                show = { shown += buildJsonObject { put("kind", it.kind); put("text", it.text) } }, vision = case.boolOf("vision") != false,
                coords = case.strOf("coords") ?: "pixels", now = { tick += 1; tick }, clock = { tick += 1; tick.toDouble() }, sleep = {},
            )
            return job.run()
        }
    }

    @Test fun everyScriptedJobDoesAndSaysWhatTheJavaScriptRecorded() = runTest {
        val cases = AgentCases.section("loop")
        assertTrue(cases.size >= 30)
        val wrong = ArrayList<String>()
        for (case in cases) {
            val script = Script(case)
            val result = script.run()
            val want = case.getValue("expect").jsonObject
            val got = buildJsonObject {
                put("turns", JsonArray(script.turns)); put("acted", JsonArray(script.actedActions))
                put("asked", JsonArray(script.asked.map { JsonPrimitive(it) })); put("userAsked", JsonArray(script.userAsked.map { JsonPrimitive(it) }))
                put("handovers", JsonArray(script.handovers)); put("shown", JsonArray(script.shown))
                put("steps", JsonArray(result.steps.map { buildJsonObject { put("say", it.say); put("line", it.line); put("result", it.result) } }))
                put("end", result.end); put("line", result.line)
            }
            for (key in want.keys) if (want[key] != got[key]) wrong += "${case.strOf("name")} [$key]:\n  want ${want[key]}\n  got  ${got[key]}"
        }
        assertTrue("${wrong.size} differences:\n" + wrong.joinToString("\n"), wrong.isEmpty())
    }

    @Test fun everyWayAJobEndsIsInTheScripts() {
        val ends = AgentCases.section("loop").map { it.getValue("expect").jsonObject.strOf("end") }.toSet()
        assertEquals(setOf("done", "error", "limit", "stopped", "stuck"), ends)
    }

    @Test fun theLoopsOwnWordsAreTheJavaScriptsOwn() {
        assertEquals("Stopped.", data.loopLines.stopped)
        assertEquals(12, data.loopNumbers.keepLog)
        assertEquals(3, data.loopNumbers.maxFails)
        assertEquals("No change on the screen after click e2. Check the target, or try another control.", data.feedback.noChange("click e2"))
        assertEquals("the person took over", data.whyDropped.getValue("pause"))
    }

    @Test fun stopAndGoOnAreHeardAsTheJavaScriptHearsThem() {
        for (t in listOf("stop", "Stop.", "please stop", "hey buddy stop it", "Buddy, stop", "ruko", "band karo", "बंद करो", "stop now please", "  stop  ", "bas")) assertTrue(t, AgentJob.stopHeard(t))
        for (t in listOf("stop the music", "don't stop", "", "go on", "stopwatch", "please", "stop it now buddy ji kar do ok")) assertEquals(t, false, AgentJob.stopHeard(t))
        for (t in listOf("go on", "Continue", "carry on please", "done", "ho gaya", "okay", "ok", "chalo", "aage badho")) assertTrue(t, AgentJob.goOnHeard(t))
        for (t in listOf("no", "", "stop", "undone", "bookmark", null)) assertEquals(t, false, AgentJob.goOnHeard(t))
    }
}
