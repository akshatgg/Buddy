package com.akshatgg.buddy.agent

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A point in pixels of a picture (or on the 0-1000 grid, for an AI that clicks on it). */
data class Point(val x: Int, val y: Int)

/**
 * One thing an agent step does, as shared/agent/actions.js reads it. Only the fields of its `type` are set: an id for
 * click, long_press, toggle, pick, set_value, focus (and scroll, type when given), a point pair for swipe, x and y for click_at,
 * x y w h for zoom, and so on. The types the phone can do are `AgentData.abilities`.
 */
data class Action(
    val type: String,
    val id: String? = null,
    val name: String? = null,
    val url: String? = null,
    val page: String? = null,
    val text: String? = null,
    val option: String? = null,
    val dir: String? = null,
    val on: Boolean? = null,
    val x: Int? = null,
    val y: Int? = null,
    val w: Int? = null,
    val h: Int? = null,
    val double: Boolean? = null,
    val right: Boolean? = null,
    val from: Point? = null,
    val to: Point? = null,
    val ms: Int? = null,
    val why: String? = null,
    val question: String? = null,
    val summary: String? = null,
    val reason: String? = null,
) {
    /** The action as the JavaScript writes it (only the fields it has), for the log's key and for the tests. */
    fun toJson(): JsonObject = buildJsonObject {
        put("type", type)
        id?.let { put("id", it) }
        name?.let { put("name", it) }
        url?.let { put("url", it) }
        page?.let { put("page", it) }
        text?.let { put("text", it) }
        option?.let { put("option", it) }
        dir?.let { put("dir", it) }
        on?.let { put("on", it) }
        x?.let { put("x", it) }
        y?.let { put("y", it) }
        w?.let { put("w", it) }
        h?.let { put("h", it) }
        double?.let { put("double", it) }
        right?.let { put("right", it) }
        from?.let { put("from", buildJsonObject { put("x", it.x); put("y", it.y) }) }
        to?.let { put("to", buildJsonObject { put("x", it.x); put("y", it.y) }) }
        ms?.let { put("ms", it) }
        why?.let { put("why", it) }
        question?.let { put("question", it) }
        summary?.let { put("summary", it) }
        reason?.let { put("reason", it) }
    }
}

/** One valid step of the AI's reply: what to say while doing it, its thought, the AI's own "risky", and the action. */
data class Step(val say: String, val thought: String, val risky: Boolean, val action: Action)

/** `parseStep`'s answer: the step, or why it cannot be used (in words the AI reads on its next step). */
data class ParsedStep(val step: Step?, val error: String?) {
    val ok: Boolean get() = step != null
}

/** `parseSteps`' answer: the valid steps in order, how many step lines were dropped, and why the batch ended early (a bad line), or null. */
data class Steps(val steps: List<Step>, val dropped: Int, val error: String?)

/** What the step reader found in the reply so far. */
sealed interface ReadEvent {
    /** A valid step. */
    data class Found(val step: Step) : ReadEvent
    /** A JSON line that is not a valid step: it ends the batch there. */
    data class Bad(val why: String) : ReadEvent
    /** A step line after the batch ended (past the most steps, or after a bad line). */
    data object Dropped : ReadEvent
}

/** An app, as the hands name it: `name` for people, `id` the package. */
data class AppRef(val name: String? = null, val id: String? = null)

/** A rectangle in screen pixels. */
data class Frame(val x: Double, val y: Double, val width: Double, val height: Double)

/** One thing on the screen: `id` "e<n>", its `role`, its `name`, how deep in the tree, and what the AI may read of it. */
data class Element(
    val id: String,
    val role: String,
    val name: String = "",
    val depth: Int = 0,
    val value: String? = null,
    val state: String? = null,
    val frame: Frame? = null,
    /** The control's centre in the picture's own pixels, when the hands know it (else it is worked out from `frame`). */
    val at: Pair<Double, Double>? = null,
    /** "dialog", "open menu" or "popover" when the hands know the element is inside one. */
    val layer: String? = null,
    /** The element can be pressed itself (the phone's hands know; the Mac's do not say). */
    val clickable: Boolean = false,
    /** The id of the element a press on this one reaches: itself, or the clickable parent the hands climb to; null when none. */
    val via: String? = null,
    /** The app the element belongs to ("" when the hands do not say). Under the notification shade it is System UI. */
    val pkg: String = "",
)

/** The picture of the screen that came with an observation: its size, where its top-left is on the screen, and screen pixels per picture pixel. */
data class Screen(
    val width: Double,
    val height: Double,
    val originX: Double = 0.0,
    val originY: Double = 0.0,
    val pointsPerPixel: Double = 1.0,
    /** The picture itself (base64 JPEG); the loop never reads it. */
    val image: String? = null,
)

/** What the hands saw (an observation): the app, the window, what has focus, the dialog's text, the controls, maybe a picture. */
data class Observation(
    val app: AppRef? = null,
    val windowTitle: String = "",
    val focused: String? = null,
    val secureFocused: Boolean = false,
    val elements: List<Element> = emptyList(),
    /** "good" when the tree names enough to work from; anything else asks for a picture. */
    val treeQuality: String? = null,
    val dialog: String = "",
    val screen: Screen? = null,
    /** The look the elements' ids belong to (the hands' own number; the loop never reads it). */
    val gen: Int = 0,
    /** The display's size in pixels (0: the hands do not say). A turn of the phone changes it. */
    val displayW: Int = 0,
    val displayH: Int = 0,
    /** Why there is no picture when one was asked for (a protected screen, a password box, an old Android): told to the AI once, in the loop's note. */
    val pictureNote: String = "",
)

/** What riskOf is told of where an action lands (the hands' `riskContext`). */
data class RiskTarget(val role: String = "", val name: String = "", val subrole: String = "", val description: String = "")
data class RiskContext(
    val platform: String = "android",
    val app: AppRef? = null,
    val title: String = "",
    val target: RiskTarget? = null,
    val dialog: String = "",
    val exists: Boolean = false,
    val secure: Boolean = false,
    val risky: Boolean = false,
    val line: String? = null,
)

enum class RiskLevel(val id: String) { SAFE("safe"), ASK("ask"), NEVER("never") }

/** riskOf's answer: safe (go), ask (the person says yes to exactly `question` first) or never (`reason` is said). */
data class Risk(val level: RiskLevel, val reason: String = "", val question: String = "") {
    val risk: String get() = level.id
}

internal fun JsonElement?.isNullish() = this == null || this is JsonNull
internal fun JsonElement?.asStringOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
