package com.akshatgg.buddy.agent

import com.akshatgg.buddy.ai.JS_SPACES
import com.akshatgg.buddy.ai.jsTrim
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlin.math.max

// ---- What the loop works with: the AI, the hands, the person ----

/**
 * What the loop gives the AI for one reply: the job, the steps so far (`log`), the last output, a note from Buddy and what the
 * hands saw. The brain turns it into a prompt ([AgentPrompt]) and sends it; `observation.screen` carries the screenshot, if any.
 */
data class BrainInput(
    val goal: String,
    val log: List<String>,
    val lastOutput: String,
    val note: String,
    val observation: Observation,
    val step: Int,
    val maxSteps: Int,
    val format: Int = 2,
    val coords: String = "pixels",
)

/**
 * The AI. `step` answers the whole reply as text (one JSON step per line, up to 5). A brain that streams also calls `onText` with each
 * piece of text as it arrives, so the first step is acted while the rest is still coming; it then still answers the whole text. A
 * brain that does not stream never calls it. The call is cancelled (the coroutine is) when a stop or a batch ender makes the rest
 * of the reply useless. It throws on a failed call; a [BuddyError]'s `code` is told to the person in a fixed line.
 */
interface Brain {
    suspend fun step(input: BrainInput, onText: ((String) -> Unit)? = null): String
}

/** What an act is told: the AI's own "risky" and, when the person said yes to a question, that exact question. */
data class ActOptions(val risky: Boolean = false, val approved: String? = null)

/**
 * What an act answered. `code` is why it did not work: "stale_id" (the element changed: the AI is shown the new screen),
 * "needs_approval" (with `question`: ask exactly that, then act again with it as `approved`), "refused", "stopped", or any other.
 * `changed` is the hands' word on whether the screen visibly changed (null: unknown). `ms` is how long the settle took.
 */
data class ActResult(
    val ok: Boolean,
    val code: String? = null,
    val note: String? = null,
    val output: String? = null,
    val question: String? = null,
    val changed: Boolean? = null,
    val ms: Long? = null,
)

/**
 * The phone's hands. `observe` reads the screen (with a screenshot when asked); `act` does one action on what was observed, after
 * its own risk check; `canonical` is the action as the hands will do it (the loop judges the risk of that); `riskContext` is where the
 * action lands, for [Safety.riskOf].
 */
interface Hands {
    suspend fun observe(screenshot: Boolean = false): Observation
    suspend fun act(action: Action, observation: Observation, options: ActOptions): ActResult
    suspend fun canonical(action: Action): Action
    suspend fun riskContext(action: Action, observation: Observation, risky: Boolean): RiskContext
}

/**
 * The person. `ask` is a yes (true) or no to a question; `askUser` is words (null: no answer); `handover` waits for the person to do a
 * part or to say "go on" (false: they will not). `tookOver` is true when they took the phone back themselves.
 */
interface Gate {
    suspend fun ask(question: String): Boolean
    suspend fun askUser(question: String): String?
    suspend fun handover(text: String, tookOver: Boolean = false): Boolean
}

/** What the job shows the person: `step` (what Buddy is doing now) or `ask` (a question that needs a yes). */
data class Shown(val kind: String, val text: String)

/** One step of the job, as the person's log has it: what was said, the action in a few words with its result, and how it went. */
data class JobStep(val say: String, val line: String, val result: String)

/** Counts and times only: never the job, the screen or a reply. */
data class Timings(
    val turns: Int, val acts: Int, val dropped: Int, val totalMs: Long, val firstLineMs: List<Long>, val replyMs: List<Long>,
    val actMs: Long, val settleMs: Long, val end: String,
)

/** How a job ended: `end` is done, stuck, limit, stopped or error; `line` is what is said to the person. */
data class AgentResult(val end: String, val line: String, val steps: List<JobStep>, val timings: Timings, val error: Throwable? = null)

// ---- The job ----

/**
 * One agent job: look, think, check the risk, act, and again, until the AI says done or stuck, or a limit, a stop or an error ends it.
 * A faithful port of shared/agent/loop.js, protocol version 2 (the fast agent): up to 5 steps per reply acted in order on the screen the
 * AI saw, read while the reply is still coming when the brain streams (`onText`); the batch ends where the code says so, steps are
 * checked for a visible change, "done" is checked, and the result carries timings. Platform-free: the brain, the hands and the
 * person come from outside, so a test runs the same scripted jobs the JavaScript recorded (agent-cases.json `loop`).
 *
 * `stop` ends the job from anywhere (it cancels what the job is waiting for); `pause` makes the person's take-over wait for them
 * after the step in progress. `clock` is in milliseconds and only for timings; `now` is the job's own time against `limits.maxMs`.
 */
class AgentJob(
    private val goal: String,
    private val brain: Brain,
    private val hands: Hands,
    private val gate: Gate,
    private val data: AgentData,
    private val limits: Limits,
    private val show: (Shown) -> Unit = {},
    private val vision: Boolean = true,
    private val coords: String = "pixels",
    private val now: () -> Long = System::currentTimeMillis,
    private val clock: () -> Double = { System.nanoTime() / 1_000_000.0 },
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    private val actions = Actions(data)
    private val safety = Safety(data.safety)
    private val lines = data.loopLines
    private val numbers = data.loopNumbers
    private val feedback = data.feedback
    private val grid = coords == "grid"
    private val maxActions = AgentLimits(data).maxActionsOf(limits)

    private class Rec(val say: String = "", val result: String = "", val line: String = "", val aside: String? = null)

    private val steps = ArrayList<Rec>() // the steps of the job, and between them the lines only the log shows (asides)
    @Volatile private var stopped: String? = null
    @Volatile private var pauseAsked = false
    private val stopSignal = CompletableDeferred<Unit>()

    // The job's state; run() is the only writer.
    private var started = 0L
    private var startedAt: Double? = null
    private var calls = 0
    private var acts = 0
    private var shots = 0
    private var fails = 0
    private var bad = 0
    private var wantShot = false
    private var note = ""
    private var lastOutput = ""
    private var lastNoChange: String? = null // what the last act that changed nothing was on; null once an act did change something
    private var doneRefused = false
    private val repeats = HashMap<String, Int>()
    private var dropped = 0
    private val firstLineMs = ArrayList<Long>()
    private val replyMs = ArrayList<Long>()
    private var actMs = 0.0
    private var settleMs = 0.0

    /** Ends the job (the first reason counts). What it is waiting for is cancelled; `run` then answers "stopped". */
    fun stop(reason: String = "person") {
        if (stopped != null) return
        stopped = reason
        stopSignal.complete(Unit)
    }

    /** The person took over: after the step in progress the job waits for them to say go on. */
    fun pause() { pauseAsked = true }

    /** The steps taken so far. */
    val taken: List<JobStep> get() = takenSteps().map { JobStep(it.say, it.line, it.result) }

    private fun takenSteps() = steps.filter { it.aside == null }

    private fun logLines(): List<String> {
        var n = 0
        val all = steps.map { it.aside ?: "${++n}. ${it.line}" }
        if (all.size <= numbers.keepLog) return all
        return listOf("(${all.size - numbers.keepLog} earlier steps not shown)") + all.takeLast(numbers.keepLog)
    }

    private fun sofar(): String {
        val done = takenSteps().filter { it.result == "ok" && it.say.isNotEmpty() }.takeLast(3).map { it.say.replace(TRAILING_DOTS, "") }
        return if (done.isNotEmpty()) " I got as far as: ${done.joinToString(", ")}." else ""
    }

    private fun snapshot(kind: String): Timings = Timings(
        turns = calls, acts = acts, dropped = dropped, totalMs = startedAt?.let { jsRound(clock() - it).toLong() } ?: 0L,
        firstLineMs = firstLineMs.toList(), replyMs = replyMs.toList(), actMs = jsRound(actMs).toLong(), settleMs = jsRound(settleMs).toLong(), end = kind,
    )

    private fun end(kind: String, text: String = ""): AgentResult {
        var line = text
        if (kind == "stuck") line = "I couldn't finish. $text${sofar()}"
        if (kind == "limit") line = "I couldn't finish in ${limits.maxSteps} steps.${sofar()}"
        if (kind == "stopped") line = if (stopped == "locked") lines.locked else lines.stopped
        return AgentResult(kind, line, taken, snapshot(kind))
    }

    /** What an operation answered, or null when a stop came first (the operation is cancelled). */
    private class Done<T>(val value: T)

    private suspend fun <T> abortable(block: suspend () -> T): Done<T>? {
        if (stopped != null) return null
        return coroutineScope {
            val op = async { block() }
            select {
                stopSignal.onAwait { op.cancel(); null }
                op.onAwait { Done(it) }
            }
        }
    }

    // ---- Comparing screens ----

    /** A length rounded to 8 px, so that a sub-pixel or a few-pixel shift is the same place (the hands' own "moved" is 8 px). */
    private fun r8(v: Double): Long = Math.round(v / 8.0) * 8

    private fun frameKey(e: Element): String = e.frame?.let { "${r8(it.x)},${r8(it.y)},${r8(it.width)},${r8(it.height)}" }.orEmpty()

    /**
     * What a screen is, to tell whether it changed: the app, the window, the display's size, and each element with its place (rounded).
     * (The Mac's loop leaves places and the display out: a scroll or a turn of the phone that moves things but renames none is not seen.)
     */
    private fun sig(o: Observation): String =
        (listOf(o.app?.id.orEmpty(), o.windowTitle, "${o.displayW}x${o.displayH}") + o.elements.map { "${it.role}|${it.name}|${it.value.orEmpty()}|${it.state.orEmpty()}|${frameKey(it)}" }).joinToString("\n")

    /** The points of the screen a touch lands on (a click_at's, a swipe's two ends), from the picture the AI saw, or empty. */
    private fun touchPoints(action: Action, screen: Screen?): List<Pair<Double, Double>> {
        if (screen == null || action.type !in TOUCHES) return emptyList()
        fun at(x: Int, y: Int) = (screen.originX + x * screen.pointsPerPixel) to (screen.originY + y * screen.pointsPerPixel)
        return when (action.type) {
            "click_at" -> listOfNotNull(if (action.x != null && action.y != null) at(action.x, action.y) else null)
            else -> listOfNotNull(action.from?.let { at(it.x, it.y) }, action.to?.let { at(it.x, it.y) })
        }
    }

    /** What is under a point: each element holding it, by kind, name and (rounded) place. */
    private fun underPoint(o: Observation, p: Pair<Double, Double>): List<String> =
        o.elements.filter { e -> e.frame?.let { p.first >= it.x && p.first < it.x + it.width && p.second >= it.y && p.second < it.y + it.height } == true }
            .map { "${it.role}|${it.name}|${frameKey(it)}" }.sorted()

    /** Whether anything under a touch's points is another thing than when the AI looked (or moved): the touch would land elsewhere. */
    private fun movedUnder(action: Action, seen: Observation, now: Observation): Boolean =
        touchPoints(action, seen.screen).any { underPoint(seen, it) != underPoint(now, it) }

    private fun appKey(o: Observation) = o.app?.id?.takeIf { it.isNotEmpty() } ?: o.app?.name.orEmpty()

    /** The picture's size when it has a usable one, else null. */
    private fun pictureSize(screen: Screen?): Size? =
        if (screen != null && screen.width.isFinite() && screen.height.isFinite() && screen.width > 0 && screen.height > 0) Size(screen.width, screen.height) else null

    /** Why a step's point or box cannot be used on the picture, or null (a step with no picture is refused by tryAct). */
    private fun pointProblem(action: Action, size: Size?): String? {
        if (action.type !in data.needsPicture) return null
        if (size == null) return "failed: needs a screenshot first; use look"
        fun inside(x: Int, y: Int) = x >= 0 && y >= 0 && x <= size.width && y <= size.height
        val ok = when (action.type) {
            "click_at" -> inside(action.x ?: -1, action.y ?: -1)
            "drag", "swipe" -> inside(action.from?.x ?: -1, action.from?.y ?: -1) && inside(action.to?.x ?: -1, action.to?.y ?: -1)
            else -> inside(action.x ?: -1, action.y ?: -1) && inside((action.x ?: 0) + (action.w ?: 0), (action.y ?: 0) + (action.h ?: 0))
        }
        return if (ok) null else "failed: that is outside the picture"
    }

    /** Did the screen change a lot: another app or window, a dialog that came or went, or over a third of the elements? */
    private fun bigChange(seen: Observation, fresh: Observation): Boolean {
        if (appKey(seen) != appKey(fresh)) return true
        if (seen.windowTitle != fresh.windowTitle) return true
        if (seen.dialog.isNotEmpty() != fresh.dialog.isNotEmpty()) return true
        fun count(o: Observation): Map<String, Int> {
            val m = HashMap<String, Int>()
            for (e in o.elements) m.merge("${e.role}|${e.name}", 1, Int::plus)
            return m
        }
        val a = count(seen)
        val b = count(fresh)
        var common = 0
        for ((key, n) in a) common += minOf(n, b[key] ?: 0)
        val total = max(seen.elements.size, fresh.elements.size)
        return total > 0 && (total - common) * 3 > total
    }

    // ---- One act ----

    private class Tried(val result: String, val text: String = "", val output: String? = null, val asked: Boolean = false, val changed: Boolean? = null)

    private fun cut(text: String, max: Int) = text.take(max)

    /**
     * One acting step: checked against the screen and its risk, asked about when it must be, then done (a stop cancels it). Risk is
     * decided here before every act, from the hands' canonical view of the action and their risk context; the hands decide it again and
     * want the exact question approved ("needs_approval" otherwise). Approval is for this one step only.
     */
    private suspend fun tryAct(action: Action, seen: Observation, risky: Boolean): Tried {
        var observation = seen
        var asks = 0
        val touches = action.type in TOUCHES
        // A click at a point, a swipe, or typing with no target, does what is under it NOW: the screen may have changed since the AI looked,
        // so read it again and judge the risk (and act) on what is really there. A touch whose point holds something else now is stale: the
        // AI is shown the new screen. Steps by id go to the hands with the look the AI saw; the hands check the element is still the same one.
        val readsNow = action.type == "keys" || touches || ((action.type == "type" || action.type == "set_value") && action.id == null)
        fun merged(fresh: Observation) = if (seen.screen != null) fresh.copy(screen = seen.screen) else fresh
        if (readsNow) {
            val fresh = (abortable { hands.observe(false) } ?: return Tried("stopped")).value
            if (stopped != null) return Tried("stopped")
            if (sig(fresh) != sig(seen) || fresh.focused != seen.focused) {
                observation = merged(fresh)
                if (safety.isPasswordApp(observation.app)) return Tried("refused", "not allowed: ${lines.passwordApp}")
                if (touches && movedUnder(action, seen, observation)) return Tried("stale", STALE_POINT)
            }
        }
        if (action.id != null && observation.elements.none { it.id == action.id }) {
            return Tried("failed", "failed: ${action.id} is not on the screen now; look again")
        }
        if (action.type in data.needsPicture && observation.screen == null) return Tried("failed", "failed: needs a screenshot first; use look")
        var approved: String? = null
        // 'stopped', 'yes' or 'no'
        suspend fun askPerson(question: String): String {
            asks += 1
            show(Shown("ask", question))
            val answer = abortable { gate.ask(question) } ?: return "stopped"
            if (stopped != null) return "stopped"
            return if (answer.value) "yes" else "no"
        }
        // Judge, ask, and after every yes read the screen again: a yes is for the screen it was asked about, and for that question only.
        while (true) {
            val risk = safety.riskOf(hands.canonical(action), hands.riskContext(action, observation, risky))
            if (risk.level == RiskLevel.NEVER) return Tried("refused", "not allowed: ${risk.reason}")
            if (risk.level == RiskLevel.SAFE || risk.question == approved) break
            if (asks >= numbers.maxAsks) return Tried("refused", "not allowed: ${risk.reason}", asked = asks > 0)
            val answer = askPerson(risk.question)
            if (answer == "stopped") return Tried("stopped")
            if (answer != "yes") return Tried("declined", "the person said no", asked = true)
            approved = risk.question
            val fresh = (abortable { hands.observe(false) } ?: return Tried("stopped")).value
            if (stopped != null) return Tried("stopped")
            if (safety.isPasswordApp(fresh.app)) return Tried("refused", "not allowed: ${lines.passwordApp}", asked = true)
            if (readsNow) {
                val now = merged(fresh)
                if (touches && movedUnder(action, observation, now)) return Tried("stale", STALE_POINT, asked = true)
                observation = now // judged again on what is there now: another question is asked again
            } else if (appKey(fresh) != appKey(observation) || fresh.windowTitle != observation.windowTitle || fresh.dialog.isNotEmpty() != observation.dialog.isNotEmpty()) {
                return Tried("stale", feedback.stale, asked = true) // another app, window or dialog came while the question was open
            }
        }
        while (true) {
            if (stopped != null) return Tried("stopped")
            val options = ActOptions(risky = risky, approved = approved)
            val t0 = clock()
            val done = (abortable { hands.act(action, observation, options) } ?: return Tried("stopped")).value
            val settle = done.ms?.takeIf { it > 0 }?.toDouble() ?: 0.0
            settleMs += settle
            actMs += max(0.0, clock() - t0 - settle)
            if (stopped != null) return Tried("stopped")
            if (done.ok) {
                return Tried("ok", if (!done.note.isNullOrEmpty()) "ok: ${cut(done.note, 200)}" else "ok", done.output, asks > 0, done.changed)
            }
            val question = done.question
            if (done.code == "needs_approval" && !question.isNullOrEmpty() && asks < numbers.maxAsks) {
                val answer = askPerson(question)
                if (answer == "stopped") return Tried("stopped")
                if (answer != "yes") return Tried("declined", "the person said no", asked = true)
                approved = question
                continue
            }
            val why = cut(done.note?.takeIf { it.isNotEmpty() } ?: done.code?.takeIf { it.isNotEmpty() } ?: "it did not work", 200)
            val asked = asks > 0
            if (done.code == "needs_approval") return Tried("refused", "not allowed: $why", asked = asked)
            if (done.code == "refused") return Tried("refused", "not allowed: $why", asked = asked)
            if (done.code == "stopped") return Tried("stopped")
            if (done.code == "stale_id") return Tried("stale", feedback.stale, asked = asked)
            return Tried("failed", "failed: $why", asked = asked)
        }
    }

    /** The screen read again after a click, pick or toggle: did it change a lot against what the AI saw? */
    private suspend fun screenChanged(seen: Observation): Boolean {
        val fresh = try { hands.observe(false) } catch (e: Exception) { currentCoroutineContext().ensureActive(); return true }
        if (stopped != null) return false
        return safety.isPasswordApp(fresh.app) || bigChange(seen, fresh)
    }

    /** This reply's state: what the AI saw, how many steps were acted, why the batch ended, and what the steps that ran made of it. */
    private class Turn(val observation: Observation) {
        var acted = 0
        @Volatile var over: String? = null
        @Volatile var final: AgentResult? = null
        @Volatile var fatal: Throwable? = null
        var valid = 0
        var bad: String? = null
        var dropped = 0
        var stopHook: (() -> Unit)? = null

        /** The batch ends here: the steps after this one are dropped, and the rest of the reply is not waited for. */
        fun stop(why: String) {
            if (over == null) over = why
            stopHook?.invoke()
        }
    }

    /**
     * One step of a reply, in order: the limits, the show, then look, wait, ask, hand over or act, and what the result means for the
     * rest of the batch. Answers a result that ends the job, or null to go on.
     */
    private suspend fun execStep(step: Step, turn: Turn): AgentResult? {
        val action = step.action
        val isEnd = action.type == "done" || action.type == "stuck"
        if (!isEnd && now() - started > limits.maxMs) return end("limit")
        if (!isEnd && acts >= maxActions) return end("limit")
        fun record(result: String, text: String? = null) {
            steps += Rec(step.say, result, "${actions.describe(action)} → ${text?.takeIf { it.isNotEmpty() } ?: result}")
        }
        if (step.say.isNotEmpty() && !isEnd) show(Shown("step", step.say))
        if (action.type == "done") {
            if (turn.acted > 0) { // after acts in the same reply: the screen is looked at before it is believed
                note = joinNotes(note, feedback.doneAfterActs)
                turn.stop("done")
                return null
            }
            if (lastNoChange != null && !doneRefused) {
                doneRefused = true
                note = joinNotes(note, feedback.doneNoChange)
                turn.stop("done")
                return null
            }
            return end("done", action.summary.orEmpty())
        }
        if (action.type == "stuck") return end("stuck", action.reason.orEmpty())

        val pos = turn.acted // where in the reply this step is: the same step twice in one reply is not a repeat
        turn.acted += 1
        acts += 1
        if (action.type in data.batchEnders) turn.stop("screen")
        else if (step.risky) turn.stop("asked")
        if (action.type in WAITING) lastNoChange = null // the person or the AI looked again
        if (action.type == "look") { wantShot = true; record("ok"); return null }
        if (action.type == "wait") {
            abortable { sleep(action.ms!!.toLong()) }
            if (stopped != null) return end("stopped")
            record("ok")
            return null
        }
        if (action.type == "ask_user") {
            val answer = abortable { gate.askUser(action.question.orEmpty()) }
            if (stopped != null || answer == null) return end("stopped")
            record("ok", answer.value?.takeIf { it.isNotEmpty() }?.let { "they said: ${cut(it, 200)}" } ?: "no answer")
            return null
        }
        if (action.type == "handover") {
            val go = abortable { gate.handover(action.why.orEmpty()) }
            if (stopped != null || go == null) return end("stopped")
            if (!go.value) { stop("person"); return end("stopped") }
            record("ok", "the person did it")
            return null
        }

        // A grid AI wrote points on 0-1000: the risk check, the stale check and the hands read the picture's pixels.
        val size = pictureSize(turn.observation.screen)
        val toAct = if (grid && size != null && Grid.isGridAction(action)) Grid.gridToPixels(action, size) else action
        val refusal = pointProblem(toAct, size)
        if (action.type == "zoom" && shots >= limits.maxShots) { // its picture would be one more than the job may take
            record("failed", "failed: no screenshots left for this job")
            fails += 1
            return if (fails >= numbers.maxFails) end("stuck", lines.failing) else null
        }
        val tried = if (refusal != null) Tried("failed", refusal) else tryAct(toAct, turn.observation, step.risky)
        if (stopped != null || tried.result == "stopped") return end("stopped")
        var result = tried.result
        var text = tried.text
        var noChangeLine = ""
        if (result == "ok") {
            val key = action.id ?: actions.describe(action)
            if (tried.changed != false || action.type !in data.changeChecked) {
                lastNoChange = null
            } else if (lastNoChange == key) { // twice in a row on the same element: it does not work
                result = "failed"
                text = feedback.stillNoChange(actions.describe(action))
            } else {
                text = "$text, no change"
                noChangeLine = feedback.noChange(actions.describe(action))
                lastNoChange = key
                doneRefused = false
            }
        }
        record(result, text)
        if (noChangeLine.isNotEmpty()) steps += Rec(aside = noChangeLine)
        if (result == "ok") lastOutput = tried.output?.takeIf { it.isNotEmpty() }?.let { cut(it, 2000) } ?: lastOutput
        if (action.type in data.needsPicture || result == "failed" || result == "stale") wantShot = true
        // Three failures in a row (a refusal is one too), or the same step on the same screen three times (a "no" too).
        if (result == "ok") fails = 0 else if (result != "declined") fails += 1
        val key = "${sig(turn.observation)}\n$pos\n${action.toJson()}"
        val seen = (repeats[key] ?: 0) + 1
        repeats[key] = seen
        if (now() - started > limits.maxMs) return end("limit")
        if (fails >= numbers.maxFails) return end("stuck", lines.failing)
        if (seen >= numbers.maxRepeats) return end("stuck", lines.sameThing)

        // what this step means for the steps after it
        if (tried.asked || step.risky) turn.stop("asked")
        else if (result != "ok") turn.stop(if (result == "stale") "screen" else "failed")
        else if (noChangeLine.isNotEmpty()) turn.stop("nochange")
        else if (!tried.output.isNullOrEmpty()) turn.stop("output")
        else if (action.type in data.changeChecked && tried.changed != false && screenChanged(turn.observation)) turn.stop("screen")
        if (stopped != null) return end("stopped")
        if (pauseAsked) turn.stop("pause")
        return null
    }

    /**
     * One reply, from the brain to its last step. Lines are read as they arrive (when the brain calls `onText`), each valid one is
     * queued, and one worker acts them strictly in order, the first while the reply is still coming. A batch ender cancels the rest
     * of the brain's call (a stop cancels it too). Answers the turn: `final` is a result that ends the job; else `valid`, `bad`,
     * `dropped` and `over` for the loop to go on from.
     */
    private suspend fun runBatch(input: BrainInput, observation: Observation): Turn = coroutineScope {
        val turn = Turn(observation)
        val t0 = clock()
        var firstLine: Double? = null
        var streamed = false
        var closed = false // the reply ended: a late piece of text is not part of it
        var events = 0
        var ownAborted = false
        val reader = actions.stepReader(grid = grid)
        val queue = Channel<suspend () -> Unit>(Channel.UNLIMITED)
        // Never throws; anything that fails inside is kept in turn.fatal.
        val worker = launch {
            for (work in queue) {
                if (turn.final != null || turn.fatal != null || stopped != null) continue
                work()
            }
        }
        val outcome = CompletableDeferred<Result<String>>()
        val brainJob = launch(start = CoroutineStart.LAZY) {
            outcome.complete(runCatching { brain.step(input) { chunk -> if (!closed && chunk.isNotEmpty()) { streamed = true; takeEvents(turn, queue, reader.push(chunk), { events += 1 }) { if (firstLine == null) firstLine = clock() - t0 } } } })
        }
        brainJob.invokeOnCompletion { outcome.complete(Result.failure(CancellationException("the reply was cut off"))) }
        turn.stopHook = { ownAborted = true; brainJob.cancel() }
        val onStop = stopSignal.invokeOnCompletion { turn.stopHook?.invoke() }
        brainJob.start()

        val result = outcome.await()
        closed = true
        val replyTook = clock() - t0
        val brainErr = result.exceptionOrNull()
        if (brainErr == null) {
            val raw = result.getOrThrow()
            if (streamed) takeEvents(turn, queue, reader.end(), { events += 1 }) { if (firstLine == null) firstLine = clock() - t0 }
            if (!streamed || (events == 0 && jsTrim(raw).isNotEmpty())) { // a brain that does not stream, or nothing came as steps: the whole reply is read at once
                val parsed = actions.parseSteps(raw, grid = grid)
                takeEvents(turn, queue, parsed.steps.map { ReadEvent.Found(it) }, { events += 1 }) { if (firstLine == null) firstLine = clock() - t0 }
                if (parsed.error != null) takeEvents(turn, queue, listOf(ReadEvent.Bad(parsed.error)), { events += 1 }) { if (firstLine == null) firstLine = clock() - t0 }
                takeEvents(turn, queue, List(parsed.dropped) { ReadEvent.Dropped }, { events += 1 }) { }
            }
        } else if (!ownAborted) {
            turn.stop("final") // a real AI error: only the step in progress is finished
        }
        queue.close()
        worker.join()
        onStop.dispose()
        replyMs += jsRound(replyTook).toLong()
        firstLineMs += jsRound(firstLine ?: replyTook).toLong()
        dropped += turn.dropped
        if (stopped != null) { turn.final = end("stopped"); return@coroutineScope turn }
        turn.fatal?.let { throw it }
        turn.final?.let { f -> // it was made while the reply was still coming: its timings miss this reply
            turn.final = f.copy(timings = snapshot(f.timings.end))
            return@coroutineScope turn
        }
        if (brainErr != null && turn.over == "final") throw brainErr
        turn
    }

    /** Queues what the reader found: a valid step is acted in its turn, a bad line or a dropped one ends the batch. */
    private fun takeEvents(
        turn: Turn, queue: Channel<suspend () -> Unit>, found: List<ReadEvent>, counted: () -> Unit, first: () -> Unit,
    ) {
        for (e in found) {
            counted()
            when (e) {
                is ReadEvent.Found -> {
                    first()
                    turn.valid += 1
                    queue.trySend {
                        if (pauseAsked) turn.stop("pause") // the person took over: no step starts after that
                        if (turn.over != null) { turn.dropped += 1; return@trySend }
                        try {
                            turn.final = execStep(e.step, turn)
                        } catch (err: Throwable) {
                            currentCoroutineContext().ensureActive()
                            turn.fatal = err
                        }
                        if (turn.final != null || turn.fatal != null) turn.stop("final")
                    }
                }
                is ReadEvent.Bad -> {
                    first()
                    queue.trySend {
                        if (turn.over != null) { turn.dropped += 1; return@trySend }
                        turn.bad = e.why
                        turn.stop("bad")
                    }
                }
                ReadEvent.Dropped -> queue.trySend { turn.dropped += 1; turn.stop("cap") }
            }
        }
    }

    /** Runs the job to its end. Never throws except when the coroutine itself is cancelled: a failure ends it as "error". */
    suspend fun run(): AgentResult {
        started = now()
        startedAt = clock()
        try {
            while (true) {
                if (stopped != null) return end("stopped")
                if (pauseAsked) {
                    pauseAsked = false
                    val go = abortable { gate.handover(lines.tookOver, tookOver = true) }
                    if (stopped != null || go == null) return end("stopped")
                    if (!go.value) { stop("person"); return end("stopped") }
                }
                if (calls >= limits.maxSteps || now() - started > limits.maxMs) return end("limit")
                // Look without a screenshot first: a password app is found before any picture of it is taken.
                var observation = hands.observe(false)
                // A password app: the job stops here, and the AI never sees what is in it.
                if (safety.isPasswordApp(observation.app)) return end("stuck").copy(line = lines.passwordApp)
                val canShot = vision && shots < limits.maxShots && !observation.secureFocused
                if (canShot && (wantShot || observation.treeQuality != "good")) {
                    observation = hands.observe(true)
                    if (safety.isPasswordApp(observation.app)) return end("stuck").copy(line = lines.passwordApp)
                }
                if (observation.screen != null) { shots += 1; lastNoChange = null } // a fresh picture: the AI sees the result itself
                // A picture was asked for and cannot be had (a protected screen, an old Android): the AI is told, once.
                if (observation.screen == null && observation.pictureNote.isNotEmpty() && (wantShot || observation.treeQuality != "good")) note = joinNotes(note, observation.pictureNote)
                wantShot = false
                if (stopped != null) return end("stopped")
                calls += 1
                val input = BrainInput(
                    goal = goal, log = logLines(), lastOutput = lastOutput, note = note, observation = observation, step = calls,
                    maxSteps = limits.maxSteps, format = 2, coords = if (grid) "grid" else "pixels",
                )
                note = ""
                lastOutput = ""

                val turn = runBatch(input, observation)
                turn.final?.let { return it }
                if (turn.valid == 0) { // nothing in the reply could be used
                    bad += 1
                    if (bad >= numbers.maxBad) return end("stuck", lines.badReplies)
                    note = turn.bad ?: Actions.NO_STEPS
                    continue
                }
                bad = 0
                if (!turn.bad.isNullOrEmpty()) note = joinNotes(note, turn.bad!!)
                if (turn.dropped > 0) {
                    val n = turn.dropped
                    steps += Rec(aside = "($n more step${if (n == 1) "" else "s"} not run: ${data.whyDropped[turn.over] ?: data.whyDropped.getValue("screen")})")
                }
            }
        } catch (err: CancellationException) {
            if (stopped != null) return end("stopped")
            throw err
        } catch (err: Throwable) {
            if (stopped != null) return end("stopped")
            // A fixed plain line and the error code; the error's own message is never shown.
            val code = (err as? BuddyError)?.code?.takeIf { CODE.matches(it) }.orEmpty()
            return end("error", if (code.isNotEmpty()) "Something went wrong ($code)." else "Something went wrong.").copy(error = err)
        }
    }

    private fun joinNotes(vararg parts: String) = parts.filter { it.isNotEmpty() }.joinToString(" ")

    companion object {
        private val WAITING = setOf("look", "wait", "ask_user", "handover")
        private val TOUCHES = setOf("click_at", "swipe", "drag")
        private const val STALE_POINT = "stale: The screen changed under that point; here is the screen now."
        private val TRAILING_DOTS = Regex("(…|\\.\\.\\.)$")
        private val CODE = Regex("^[a-z_]{2,30}$", RegexOption.IGNORE_CASE)
        private val GO_ON = Regex("\\b(go on|continue|carry on|done|ho gaya|okay|ok|chalo|aage)\\b", RegexOption.IGNORE_CASE)
        private val STOP = Regex(
            "^(please |buddy |hey buddy )?(stop|cancel|ruko|rukiye|ruk jao|band karo|band kar do|bas|बंद करो|बंद कर दो|रुको|रुकिए|रुक जाओ)( it| please| now| karo| buddy| ji| kar do|\\s)*$",
            RegexOption.IGNORE_CASE,
        )
        private val PUNCT = Regex("[.!?,।]+")
        private val SPACES = Regex("[$JS_SPACES]+")

        /** Whether the words mean "go on" (after the person took over). */
        fun goOnHeard(text: String?): Boolean = GO_ON.containsMatchIn(text.orEmpty())

        /** Whether the words are only a "stop" and nothing else (said or typed): "stop the music" is not one. */
        fun stopHeard(text: String?): Boolean =
            STOP.matches(jsTrim(jsTrim(text.orEmpty()).replace(PUNCT, " ").replace(SPACES, " ")))
    }
}
