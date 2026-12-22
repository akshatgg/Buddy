package com.akshatgg.buddy.agent

import com.akshatgg.buddy.TestShared
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File

/** agent-cases.json (made by tools/sync-android-shared.js from shared/agent/) and the plain data in it as the Kotlin agent's own types. */
object AgentCases {
    val root: JsonObject by lazy { Json.parseToJsonElement(File("src/test/resources/agent-cases.json").readText()).jsonObject }
    val data: AgentData get() = TestShared.shared.agent
    fun section(name: String): List<JsonObject> = root.getValue(name).jsonArray.map { it.jsonObject }
}

fun JsonElement?.str(): String? = if (this == null || this is JsonNull) null else this.jsonPrimitive.content
fun JsonObject.strOf(name: String): String? = this[name].str()
fun JsonObject.intOf(name: String): Int? = this[name]?.takeIf { it !is JsonNull }?.jsonPrimitive?.double?.toInt()
fun JsonObject.boolOf(name: String): Boolean? = this[name]?.takeIf { it !is JsonNull }?.jsonPrimitive?.boolean

fun pointOf(o: JsonObject?): Point? = o?.let { Point(it.intOf("x")!!, it.intOf("y")!!) }

/** An action as the cases write it (the numbers are whole already). */
fun actionOf(o: JsonObject): Action = Action(
    type = o.strOf("type")!!, id = o.strOf("id"), name = o.strOf("name"), url = o.strOf("url"), page = o.strOf("page"), text = o.strOf("text"),
    option = o.strOf("option"), dir = o.strOf("dir"), on = o.boolOf("on"), x = o.intOf("x"), y = o.intOf("y"), w = o.intOf("w"), h = o.intOf("h"),
    double = o.boolOf("double"), right = o.boolOf("right"), from = pointOf(o["from"] as? JsonObject), to = pointOf(o["to"] as? JsonObject), ms = o.intOf("ms"),
    why = o.strOf("why"), question = o.strOf("question"), summary = o.strOf("summary"), reason = o.strOf("reason"),
)

fun appOf(o: JsonObject?): AppRef? = o?.let { AppRef(it.strOf("name"), it.strOf("id")) }

fun elementOf(o: JsonObject): Element = Element(
    id = o.strOf("id")!!, role = o.strOf("role")!!, name = o.strOf("name") ?: "", depth = o.intOf("depth") ?: 0, value = o.strOf("value"), state = o.strOf("state"),
    frame = (o["frame"] as? JsonObject)?.let { Frame(it["x"]!!.jsonPrimitive.double, it["y"]!!.jsonPrimitive.double, it["width"]!!.jsonPrimitive.double, it["height"]!!.jsonPrimitive.double) },
    at = (o["at"] as? JsonObject)?.let { it["x"]!!.jsonPrimitive.double to it["y"]!!.jsonPrimitive.double },
    layer = o.strOf("layer"),
)

fun screenOf(o: JsonObject?): Screen? = o?.let {
    Screen(
        width = it["width"]!!.jsonPrimitive.double, height = it["height"]!!.jsonPrimitive.double,
        originX = (it["origin"] as? JsonObject)?.get("x")?.jsonPrimitive?.double ?: 0.0, originY = (it["origin"] as? JsonObject)?.get("y")?.jsonPrimitive?.double ?: 0.0,
        pointsPerPixel = it["pointsPerPixel"]?.jsonPrimitive?.double ?: 1.0, image = it.strOf("image"),
    )
}

/** An observation as formatScreen's cases write it. */
fun observationOf(o: JsonObject): Observation = Observation(
    app = appOf(o["app"] as? JsonObject), windowTitle = (o["window"] as? JsonObject)?.strOf("title") ?: "", focused = o.strOf("focused"),
    elements = (o["elements"] as? JsonArray)?.map { elementOf(it.jsonObject) } ?: emptyList(), dialog = o.strOf("dialog") ?: "", screen = screenOf(o["screen"] as? JsonObject),
)

fun riskContextOf(o: JsonObject): RiskContext = RiskContext(
    platform = o.strOf("platform") ?: "android", app = appOf(o["app"] as? JsonObject), title = o.strOf("title") ?: "",
    target = (o["target"] as? JsonObject)?.let { RiskTarget(it.strOf("role") ?: "", it.strOf("name") ?: "") }, dialog = o.strOf("dialog") ?: "",
    exists = o.boolOf("exists") ?: false, secure = o.boolOf("secure") ?: false, risky = o.boolOf("risky") ?: false,
)

fun Step.toJson(): JsonObject = buildJsonObject {
    put("ok", true); put("say", say); put("thought", thought); put("risky", risky); put("action", action.toJson())
}

fun List<ReadEvent>.toJson(): JsonArray = JsonArray(map { e ->
    when (e) {
        is ReadEvent.Found -> buildJsonObject { put("step", e.step.toJson()) }
        is ReadEvent.Bad -> buildJsonObject { put("bad", e.why) }
        ReadEvent.Dropped -> buildJsonObject { put("dropped", 1) }
    }
})

