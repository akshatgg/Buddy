package com.akshatgg.buddy.agent

import com.akshatgg.buddy.ai.JS_SPACES
import com.akshatgg.buddy.ai.jsTrim
import com.akshatgg.buddy.ai.readJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.max
import kotlin.math.min

/**
 * What an agent step may do, and the reading of the AI's reply, a port of shared/agent/actions.js (checked against agent-cases.json
 * `parseSteps` and `stepReader`). A step is JSON: {"say": "...", "thought": "...", "risky": false, "action": {"type": ..., ...}}.
 * Nothing here throws on a reply it cannot use: it comes back with the reason in words the AI reads on its next step. The
 * phone's abilities, the limits and the batch enders come from shared.json.
 */
class Actions(private val data: AgentData) {
    private val abilities: List<String> = data.abilities
    private val limits: Map<String, Int> = data.stepLimits

    private enum class Kind { TEXT, ID, BOOL, NUM, DIR, POINT }
    private data class Field(val name: String, val kind: Kind, val limit: String = "")

    private val text = { name: String, limit: String -> Field(name, Kind.TEXT, limit) }
    private val id = Field("id", Kind.ID)

    /** The fields of every action the phone can do (the others are refused before their fields are read). */
    private val specs: Map<String, Pair<List<Field>, List<Field>>> = mapOf(
        "open_app" to (listOf(text("name", "name")) to emptyList()),
        "open_url" to (listOf(text("url", "url")) to emptyList()),
        "open_settings" to (listOf(text("page", "name")) to emptyList()),
        "type" to (listOf(text("text", "text")) to listOf(id)),
        "click" to (listOf(id) to emptyList()),
        "set_value" to (listOf(id, text("text", "text")) to emptyList()),
        "toggle" to (listOf(id, Field("on", Kind.BOOL)) to emptyList()),
        "pick" to (listOf(id, text("option", "option")) to emptyList()),
        "scroll" to (listOf(Field("dir", Kind.DIR)) to listOf(id)),
        "focus" to (listOf(id) to emptyList()),
        "click_at" to (listOf(Field("x", Kind.NUM), Field("y", Kind.NUM)) to listOf(Field("double", Kind.BOOL), Field("right", Kind.BOOL))),
        "zoom" to (listOf(Field("x", Kind.NUM), Field("y", Kind.NUM), Field("w", Kind.NUM), Field("h", Kind.NUM)) to emptyList()),
        "look" to (emptyList<Field>() to emptyList()),
        "wait" to (listOf(Field("ms", Kind.NUM)) to emptyList()),
        "handover" to (listOf(text("why", "question")) to emptyList()),
        "ask_user" to (listOf(text("question", "question")) to emptyList()),
        "done" to (listOf(text("summary", "summary")) to emptyList()),
        "stuck" to (listOf(text("reason", "summary")) to emptyList()),
        "swipe" to (listOf(Field("from", Kind.POINT), Field("to", Kind.POINT)) to emptyList()),
        "long_press" to (listOf(id) to emptyList()),
        "back" to (emptyList<Field>() to emptyList()),
        "home" to (emptyList<Field>() to emptyList()),
        "recents" to (emptyList<Field>() to emptyList()),
        "notifications_shade" to (emptyList<Field>() to emptyList()),
        "quick_settings" to (emptyList<Field>() to emptyList()),
    )

    private class FieldError(val why: String) : Exception(why, null, false, false)

    private fun cut(value: String, max: Int): String = jsTrim(value).take(max)

    /** One field read by its kind: its value (an Int, a Boolean, a String or a Point), or a FieldError. */
    private fun readField(f: Field, raw: JsonElement?): Any {
        val p = raw as? JsonPrimitive
        when (f.kind) {
            Kind.TEXT -> {
                val s = raw.asStringOrNull()
                if (s == null || jsTrim(s).isEmpty()) throw FieldError("\"${f.name}\" must be text")
                return cut(s, limits.getValue(f.limit))
            }
            Kind.ID -> {
                val s = raw.asStringOrNull()
                if (s != null && ID.matches(s)) return s
                throw FieldError("\"${f.name}\" must be an element id like e12")
            }
            Kind.BOOL -> {
                if (p != null && !p.isString && (p.content == "true" || p.content == "false")) return p.content == "true"
                throw FieldError("\"${f.name}\" must be true or false")
            }
            Kind.NUM -> return readNum(raw) ?: throw FieldError("\"${f.name}\" must be a number")
            Kind.DIR -> {
                val s = raw.asStringOrNull()
                if (s != null && s in SCROLL_DIRS) return s
                throw FieldError("\"dir\" must be one of ${SCROLL_DIRS.joinToString(", ")}")
            }
            Kind.POINT -> {
                val o = raw as? JsonObject
                val x = o?.get("x")?.let(::readNum)
                val y = o?.get("y")?.let(::readNum)
                if (x == null || y == null) throw FieldError("\"${f.name}\" must be {\"x\": number, \"y\": number}")
                return Point(x, y)
            }
        }
    }

    private fun readFields(spec: Pair<List<Field>, List<Field>>, a: JsonObject): Map<String, Any> {
        val out = LinkedHashMap<String, Any>()
        for (f in spec.first) out[f.name] = readField(f, a[f.name])
        for (f in spec.second) {
            val raw = a[f.name]
            if (raw == null || raw is JsonNull || (raw is JsonPrimitive && raw.isString && raw.content.isEmpty())) continue
            out[f.name] = readField(f, raw)
        }
        return out
    }

    /** The AI's reply to one step, read. Never throws. */
    fun parseStep(text: String?): ParsedStep {
        val j = readJson((text ?: "").trim { it in JS_SPACES })
        if (j !is JsonObject) return ParsedStep(null, "Reply with one JSON object only.")
        val a = j["action"] as? JsonObject
        val type = a?.get("type").asStringOrNull()
        if (a == null || type == null) return ParsedStep(null, "The reply needs an \"action\" with a \"type\".")
        val spec = specs[type]
        if (spec == null && type !in OTHER_TYPES) return ParsedStep(null, "There is no action \"${cut(type, 40)}\".")
        if (type !in abilities || spec == null) return ParsedStep(null, "This device cannot do \"$type\".")
        val f = try { readFields(spec, a) } catch (e: FieldError) { return ParsedStep(null, "$type: ${e.why}.") }
        var action = Action(
            type = type,
            id = f["id"] as String?, name = f["name"] as String?, url = f["url"] as String?, page = f["page"] as String?,
            text = f["text"] as String?, option = f["option"] as String?, dir = f["dir"] as String?, on = f["on"] as Boolean?,
            x = f["x"] as Int?, y = f["y"] as Int?, w = f["w"] as Int?, h = f["h"] as Int?,
            double = f["double"] as Boolean?, right = f["right"] as Boolean?, from = f["from"] as Point?, to = f["to"] as Point?,
            ms = f["ms"] as Int?, why = f["why"] as String?, question = f["question"] as String?, summary = f["summary"] as String?,
            reason = f["reason"] as String?,
        )
        if (type == "wait") action = action.copy(ms = max(0, min(action.ms!!, limits.getValue("waitMs"))))
        if (type == "zoom" && (action.x!! < 0 || action.y!! < 0 || action.w!! < 1 || action.h!! < 1)) {
            return ParsedStep(null, "zoom: \"x\" and \"y\" must be 0 or more, \"w\" and \"h\" above 0.")
        }
        return ParsedStep(
            Step(
                say = j["say"].asStringOrNull()?.let { cut(it, limits.getValue("say")) } ?: "",
                thought = j["thought"].asStringOrNull()?.let { cut(it, limits.getValue("thought")) } ?: "",
                risky = isRisky(j["risky"]),
                action = action,
            ),
            null,
        )
    }

    /** One step line read by parseStep, and for a grid AI checked to be on the grid. */
    private fun readStep(text: String, grid: Boolean): ParsedStep {
        val step = parseStep(text)
        if (step.step != null && grid) {
            val why = Grid.gridError(step.step.action)
            if (why != null) return ParsedStep(null, why)
        }
        return step
    }

    /**
     * Reads a version 2 reply as it arrives, chunk by chunk. `push(chunk)` and `end()` answer the events found so far, in order:
     * a valid step, a bad line (a JSON line that is not a valid step: it ends the batch there) and a dropped one (a step line
     * after the batch ended: past `max` steps, or after a bad line). Blank lines, code fences and prose lines are skipped. A
     * step may run over several lines: it is read when its braces close; another line that opens with "{" cuts a broken one off.
     */
    inner class StepReader(private val max: Int = data.maxBatch, private val grid: Boolean = false) {
        private var tail = "" // the last line, until its end arrives
        private var open = "" // a step that has not closed yet
        private var depth = 0
        private var inString = false
        private var escaped = false
        private var taken = 0
        private var dead = false // a bad line came: the batch is over
        private var thinking = false // inside a <think> span

        private fun scan(text: String) {
            for (ch in text) {
                if (escaped) escaped = false
                else if (inString) {
                    if (ch == '\\') escaped = true else if (ch == '"') inString = false
                } else if (ch == '"') inString = true
                else if (ch == '{') depth += 1
                else if (ch == '}') depth -= 1
            }
        }

        private fun reset() { open = ""; depth = 0; inString = false; escaped = false }

        /** `text` is the step line, null for a step that was cut off, or [PREFIX_BAD]. */
        private fun finish(text: String?, out: MutableList<ReadEvent>, prefixBad: Boolean = false) {
            if (dead || taken >= max) { out += ReadEvent.Dropped; return }
            val step = when {
                prefixBad -> ParsedStep(null, PREFIXED)
                text == null -> ParsedStep(null, CUT_OFF)
                else -> readStep(text, grid)
            }
            if (step.step != null) { taken += 1; out += ReadEvent.Found(step.step); return }
            dead = true
            out += ReadEvent.Bad(step.error!!)
        }

        /** A line without what is inside <think>…</think> (the span may run over many lines). */
        private fun visible(raw: String): String {
            var rest = raw
            var out = ""
            while (true) {
                if (thinking) {
                    val close = rest.indexOf("</think>", ignoreCase = true)
                    if (close < 0) return out
                    rest = rest.substring(close + 8)
                    thinking = false
                }
                val openAt = rest.indexOf("<think>", ignoreCase = true)
                if (openAt < 0) return out + rest
                out += rest.substring(0, openAt) + " "
                rest = rest.substring(openAt + 7)
                thinking = true
            }
        }

        private fun onLine(line: String, out: MutableList<ReadEvent>) {
            if (open.isNotEmpty()) {
                // Inside a string a line may start with "{": it is text, not a new step.
                if (jsTrim(line).startsWith("{") && !inString) { // the broken step never closed: it is bad, and this line starts again
                    reset()
                    finish(null, out)
                } else {
                    open += "\n$line"
                    scan("\n$line")
                    if (depth <= 0) { val done = open; reset(); finish(done, out) }
                    return
                }
            }
            var text = jsTrim(visible(line))
            var n = 0
            while (n < 3 && !text.startsWith("{") && LEAD.containsMatchIn(text)) { text = text.replaceFirst(LEAD, ""); n += 1 }
            if (!text.startsWith("{")) {
                // Words before a step would hide it, and the steps after it would run without it: that is a bad line.
                if (BRACE_OR_ACTION.containsMatchIn(text)) { reset(); finish(null, out, prefixBad = true) }
                return // a blank line, a fence or prose
            }
            reset()
            scan(text)
            if (depth <= 0) finish(text, out) else open = text
        }

        fun push(chunk: String): List<ReadEvent> {
            val out = ArrayList<ReadEvent>()
            tail += chunk
            val lines = tail.split("\n")
            tail = lines.last()
            for (l in lines.dropLast(1)) onLine(l, out)
            return out
        }

        fun end(): List<ReadEvent> {
            val out = ArrayList<ReadEvent>()
            if (tail.isNotEmpty()) { val l = tail; tail = ""; onLine(l, out) }
            if (open.isNotEmpty()) { reset(); finish(null, out) }
            return out
        }
    }

    fun stepReader(max: Int = data.maxBatch, grid: Boolean = false) = StepReader(max, grid)

    /**
     * The AI's whole reply as steps: the whole text as one JSON object first (a version 1 reply, or one step written over several
     * lines), else line by line (the step reader). Answers the valid steps in order (at most `max`), how many step lines were
     * dropped, and why the batch ended early (a bad JSON line), or null. Never throws.
     */
    fun parseSteps(rawText: String?, max: Int = data.maxBatch, grid: Boolean = false): Steps {
        val text = withoutThink(rawText ?: "")
        val whole = readJson(text.trim { it in JS_SPACES })
        if (whole is JsonObject) {
            val step = readStep(text.trim { it in JS_SPACES }, grid)
            return if (step.step != null) Steps(listOf(step.step), 0, null) else Steps(emptyList(), 0, step.error)
        }
        val reader = StepReader(max, grid)
        val events = reader.push("$text\n") + reader.end()
        val steps = events.filterIsInstance<ReadEvent.Found>().map { it.step }
        val bad = events.filterIsInstance<ReadEvent.Bad>().firstOrNull()
        val dropped = events.count { it is ReadEvent.Dropped }
        val error = bad?.why ?: if (steps.isNotEmpty()) null else NO_STEPS
        return Steps(steps, dropped, error)
    }

    /** The action in a few words, for the log the AI reads on its next step. */
    fun describe(action: Action): String {
        fun q(s: String?) = "\"${(s ?: "").take(80)}\""
        return when (action.type) {
            "open_app" -> "open_app ${q(action.name)}"
            "open_url" -> "open_url ${q(action.url)}"
            "open_settings" -> "open_settings ${q(action.page)}"
            "type" -> "type ${q(action.text)}${action.id?.let { " into $it" } ?: ""}"
            "set_value" -> "set_value ${action.id} ${q(action.text)}"
            "toggle" -> "toggle ${action.id} ${if (action.on == true) "on" else "off"}"
            "pick" -> "pick ${action.id} ${q(action.option)}"
            "scroll" -> "scroll ${action.dir}${action.id?.let { " in $it" } ?: ""}"
            "click_at" -> "click_at ${action.x},${action.y}"
            "drag" -> "drag ${action.from!!.x},${action.from.y} to ${action.to!!.x},${action.to.y}"
            "swipe" -> "swipe ${action.from!!.x},${action.from.y} to ${action.to!!.x},${action.to.y}"
            "zoom" -> "zoom ${action.x},${action.y} ${action.w}x${action.h}"
            "wait" -> "wait ${action.ms} ms"
            "handover" -> "handover ${q(action.why)}"
            "ask_user" -> "ask_user ${q(action.question)}"
            else -> action.id?.let { "${action.type} $it" } ?: action.type
        }
    }

    companion object {
        const val NO_STEPS = "Reply with one JSON object per line, and nothing else."
        private const val CUT_OFF = "A step was cut off or is not valid JSON."
        private const val PREFIXED = "Each step line must start with {, with no words before it."
        val SCROLL_DIRS = listOf("up", "down", "left", "right")

        // The actions the Mac and Windows can do and a phone cannot: they are refused ("This device cannot do X"), not unknown.
        private val OTHER_TYPES = setOf("open_file", "menu", "keys", "run", "files", "drag")
        private val ID = Regex("^e\\d{1,5}$")

        // A list marker or a fence in front of a step: "- ", "* ", "1. ", "2) ", "```json ".
        private val LEAD = Regex("^(?:```[A-Za-z]*|[-*•]|\\d{1,2}[.)])(?:[$JS_SPACES]+|(?=\\{))")
        private val BRACE_OR_ACTION = Regex("\\{[$JS_SPACES]*\"|\"action\"")
        private val THINK_SPAN = Regex("<think>[\\s\\S]*?</think>", RegexOption.IGNORE_CASE)
        private val THINK_OPEN = Regex("<think>[\\s\\S]*$", RegexOption.IGNORE_CASE)

        /** The reply without its <think>…</think> spans (a reasoning model's thoughts are never steps); an open one runs to the end. */
        fun withoutThink(text: String): String = text.replace(THINK_SPAN, " ").replace(THINK_OPEN, "")

        /** The AI's own flag can only raise risk, so any truthy value counts (except the words for no). */
        fun isRisky(v: JsonElement?): Boolean = when (v) {
            null, is JsonNull -> false
            is JsonArray, is JsonObject -> true
            is JsonPrimitive ->
                if (v.isString) v.content.isNotEmpty() && jsTrim(v.content).lowercase() !in listOf("false", "no", "0")
                else when (v.content) {
                    "true" -> true
                    "false" -> false
                    else -> v.content.toDoubleOrNull()?.let { it != 0.0 && !it.isNaN() } ?: true
                }
        }

        /** JavaScript's `isNum` then `Math.round(Number(v))`: a finite number, or a string that is one; else null. */
        fun readNum(raw: JsonElement?): Int? {
            val p = raw as? JsonPrimitive ?: return null
            val d: Double = if (p.isString) numberOfString(p.content) ?: return null else p.content.toDoubleOrNull() ?: return null
            if (!d.isFinite()) return null
            return jsRound(d).coerceIn(Int.MIN_VALUE.toDouble(), Int.MAX_VALUE.toDouble()).toInt()
        }

        private val DECIMAL = Regex("^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?$")
        private val RADIX = Regex("^0([xXoObB])([0-9a-fA-F]+)$")

        /** JavaScript's Number("...") for a string: its trimmed text as a decimal, hex (0x), octal (0o) or binary (0b) number; else null. */
        private fun numberOfString(s: String): Double? {
            val t = jsTrim(s)
            if (t.isEmpty()) return null
            if (DECIMAL.matches(t)) return t.toDoubleOrNull()
            val m = RADIX.matchEntire(t) ?: return null
            val radix = when (m.groupValues[1].lowercase()) { "x" -> 16; "o" -> 8; else -> 2 }
            return m.groupValues[2].toBigIntegerOrNull(radix)?.toDouble()
        }
    }
}
