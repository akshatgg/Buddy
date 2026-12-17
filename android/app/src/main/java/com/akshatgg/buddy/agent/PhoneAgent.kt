package com.akshatgg.buddy.agent

import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.voice.Heard
import com.akshatgg.buddy.voice.Lock
import com.akshatgg.buddy.voice.TalkBack
import com.akshatgg.buddy.voice.VoiceWords
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The switch "Use my phone for me": `on`, and whether the person already agreed to the first-job question (`agreed`). */
interface AgentSwitch {
    val on: Boolean
    var agreed: Boolean
}

/** What a job waits for from the person. */
enum class AskKind { YES_NO, GO_ON, TYPE }

/**
 * What a job shows. The runner decides what is said and when; the app shows it: a line of progress in the chat and in the head's speech
 * bubble, a question with its buttons in the chat card and the notification (Yes / No, Go on, or "type your answer"), and the head's
 * state. `token` names the one question now waiting: a button press carries it back ([PhoneAgent.button]).
 */
interface AgentUi {
    /** What Buddy is doing now ("Opening YouTube…"). */
    fun step(text: String)

    /** A question waits for the person. */
    fun ask(kind: AskKind, text: String, token: String)

    /** The question with that token is over (answered, stopped, or timed out). */
    fun answered(token: String)

    /** The job begins (`true`) or is over (`false`): the head thinks, the notification offers Stop. */
    fun working(on: Boolean)

    /**
     * Buddy's own screen (the panel, the hands-free chat) must be out of the app's way now: the job is about to touch the phone, and a
     * tap on top of Buddy's panel is Buddy's, not the app's. Waited for. Called when the job starts and after every answer the person
     * gives (they gave it on Buddy's own screen, which came back to the front).
     */
    suspend fun stepAside() {}
}

/** How long Buddy waits for the person: a yes or no, an answer to the AI's question, a part they do themselves, and "go on" after they took over. */
data class RunnerWaits(val ask: Long = 60_000, val askUser: Long = 120_000, val handover: Long = 120_000, val tookOver: Long = 30_000)

/** The runner's own words for the phone (shared.json `agent.runnerLines`, the Mac's with the phone's wording). */
class RunnerLines(data: AgentData) {
    private val o = data.runnerLines
    private fun s(name: String) = o.getValue(name).jsonPrimitive.content
    val off = s("off")
    val consent = s("consent")
    val declined = s("declined")
    val freeWeak = s("freeWeak")
    val busy = s("busy")
    val noAccess = s("noAccess")
    val typeAnswer = s("typeAnswer")
    val tapYes = s("tapYes")
    val noRouteElse = s("noRouteElse")
    private val noRoute = o.getValue("noRoute").jsonObject.mapValues { it.value.jsonPrimitive.content }
    fun noRoute(reason: String) = noRoute[reason] ?: noRouteElse
}

private const val YES_VERB = "do" // "do it", "kar do", "haan" are a yes (voice/VoiceWords.kt)
private const val LISTEN_AGAIN_MS = 1000L // a listen that heard nothing: a short rest before the next, never a tight loop

/**
 * One phone job at a time, the Mac's `runner.js` on a phone. It checks the switch, the Accessibility permission, the first-job
 * question and the AI's rank, then runs the loop ([AgentJob]) with the phone's hands, showing each step ([AgentUi]).
 *
 *  - A risky step is asked with Yes / No (chat card, notification) and, in a spoken job, out loud too (`TalkBack`): only a yes acts.
 *    With "Only my voice" on, a spoken yes to a risky step does not count (the heard words come without the voice), so a press or a
 *    typed yes is needed. A yes or no typed in the chat answers it as well ([reply]).
 *  - The AI's own question (`ask_user`) waits for the person's typed or spoken answer; a hand-over waits for "go on" or the button.
 *  - Stop comes from [AgentStop]: the head, the notification, "Hey Buddy, stop", and the screen turning off. A touch of the person's
 *    own pauses the job and asks them to say go on ([AgentStop.Reason.TOOK_OVER]), unless Buddy is asking them something.
 *  - Nothing a job sees is logged: one timing line when it ends (`log`): route, rank, end, counts and times.
 */
class PhoneAgent(
    private val data: AgentData,
    private val switch: AgentSwitch,
    private val lookOn: () -> Boolean,
    private val brainInfo: suspend () -> BrainInfo,
    private val brain: (BrainInfo, String) -> Brain,
    private val hands: () -> Hands,
    private val ui: AgentUi,
    private val lock: Lock = Lock.OPEN,
    private val talkBack: TalkBack = TalkBack.SILENT,
    private val myVoiceOn: () -> Boolean = { false },
    private val freeGrid: () -> Boolean = { false },
    /** Android 8 to 10 only: asks for the screenshot agreement once (Android's own dialog). False: the job goes on without pictures. Null: not needed. */
    private val projection: (suspend () -> Boolean)? = null,
    private val projectionDone: () -> Unit = {},
    private val log: (String) -> Unit = {},
    private val waits: RunnerWaits = RunnerWaits(),
    private val randomId: () -> String = { java.util.UUID.randomUUID().toString() },
    private val newToken: () -> String = { java.util.UUID.randomUUID().toString() },
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    private val lines = RunnerLines(data)
    private val limits = AgentLimits(data)

    private class Job {
        @Volatile var loop: AgentJob? = null
        @Volatile var stopped: String? = null
        @Volatile var gateOpen = false
    }

    private class Waiting(val kind: AskKind, val text: String, val token: String, val risky: Boolean = false) {
        val done = CompletableDeferred<String?>()
    }

    @Volatile private var job: Job? = null
    @Volatile private var waiting: Waiting? = null

    /** A job is on. */
    val running: Boolean get() = job != null

    /** A stop (or a locked phone) so far: checked after every await before anything more is asked or said. */
    private fun halted(): String? {
        val j = job ?: return null
        if (j.stopped == null && lock.locked()) stop("locked")
        return j.stopped
    }

    private fun stoppedEnd(): AgentResult =
        result("stopped", if (job?.stopped == "locked") data.loopLines.locked else data.loopLines.stopped)

    private fun result(end: String, line: String) =
        AgentResult(end, line, emptyList(), Timings(0, 0, 0, 0, emptyList(), emptyList(), 0, 0, end))

    /** Ends the job from anywhere ("person" is the default). What it waits for ends as a no, and the voice stops. */
    fun stop(reason: String = "person") {
        val j = job ?: return
        if (j.stopped == null) j.stopped = reason
        j.loop?.stop(reason)
        waiting?.done?.complete(null)
        talkBack.stop()
    }

    /** The person touched or typed on their own: the job pauses after the step in progress, unless Buddy is asking them. */
    fun tookOver() {
        val j = job ?: return
        if (!j.gateOpen) j.loop?.pause()
    }

    /**
     * A chat card's, bubble's or notification's button: `stop` always; `yes` / `no` for a risky step; `go-on` for a hand-over. A press
     * must carry the token of the question now waiting: a press of an older card (or with nothing waiting) is dropped.
     */
    fun button(name: String, token: String?) {
        if (name == "stop") return stop("person")
        val w = waiting ?: return
        if (token != w.token) return
        if (w.kind == AskKind.YES_NO && (name == "yes" || name == "no")) w.done.complete(name)
        else if (w.kind == AskKind.GO_ON && name == "go-on") w.done.complete("go-on")
    }

    /**
     * Words typed or said in the chat during a job: the answer to what it waits on, or a stop. True when they were taken. `spoken`: they were
     * said, not typed: with "Only my voice" on, a said yes to a risky question is not an answer (a tap, or a typed yes, is needed).
     */
    fun reply(text: String, spoken: Boolean = false): Boolean {
        val words = text.trim()
        if (job != null && words.isNotEmpty() && AgentJob.stopHeard(words)) { stop("person"); return true }
        val w = waiting ?: return false
        if (words.isEmpty()) return false
        when (w.kind) {
            AskKind.YES_NO -> {
                val yes = VoiceWords.heard(words, YES_VERB) == Heard.YES
                // With "Only my voice" on, a yes that was said cannot be checked as the owner's: a risky step needs a tap, or a typed yes.
                if (yes && spoken && w.risky && myVoiceOn()) { ui.step(lines.tapYes); return true }
                w.done.complete(if (yes) "yes" else "no")
            }
            AskKind.TYPE -> w.done.complete(words)
            AskKind.GO_ON -> if (AgentJob.goOnHeard(words)) w.done.complete("go-on") else return false
        }
        return true
    }

    /** The question now waiting, for a card that is shown again (a chat that was closed and opened). */
    fun pending(): Pair<AskKind, String>? = waiting?.let { it.kind to it.text }

    // ---- asking the person ----

    private suspend fun <T> gated(work: suspend () -> T): T {
        job?.gateOpen = true
        try {
            return work()
        } finally {
            job?.gateOpen = false
        }
    }

    private fun open(kind: AskKind, text: String, risky: Boolean = false): Waiting {
        val w = Waiting(kind, text, newToken(), risky)
        waiting = w
        ui.ask(kind, text, w.token)
        return w
    }

    private suspend fun await(w: Waiting, ms: Long): String? {
        try {
            return withTimeoutOrNull(ms) { w.done.await() }
        } finally {
            if (waiting === w) waiting = null
            ui.answered(w.token)
        }
    }

    /**
     * A yes or no: the buttons or a typed answer, and in a spoken job the voice too (what is heard once: an unclear answer is a no,
     * never a yes). `risky`: with "Only my voice" on a spoken yes cannot be checked as the owner's, so only a press or a typed yes counts.
     */
    private suspend fun askYesNo(question: String, spoken: Boolean, risky: Boolean): String = gated {
        if (halted() != null) return@gated "no"
        val voiceOk = spoken && !(risky && myVoiceOn())
        val line = if (spoken && !voiceOk) "$question ${lines.tapYes}" else question
        val w = open(AskKind.YES_NO, line, risky)
        val answer = coroutineScope {
            val listener = if (spoken) launch(start = CoroutineStart.UNDISPATCHED) {
                talkBack.say(line)
                if (voiceOk && !w.done.isCompleted && halted() == null) {
                    val heard = talkBack.hearWords(YES_VERB)
                    // "Stop" is a stop, not just a no: it ends the job.
                    if (heard.words != null && AgentJob.stopHeard(heard.words)) stop("person")
                    else w.done.complete(if (heard.heard == Heard.YES) "yes" else "no")
                }
            } else null
            val r = await(w, waits.ask)
            if (spoken) talkBack.stop() // whoever answered: stop speaking and listening, before the listener is let go of
            listener?.cancel()
            r
        }
        if (answer == "yes") { asideAfterAnswer(); "yes" } else "no"
    }

    /** The person answered on Buddy's own screen: it steps back, so that the next touch lands on the app. Never ends a job by failing. */
    private suspend fun asideAfterAnswer() {
        try { ui.stepAside() } catch (e: CancellationException) { throw e } catch (e: Exception) { /* the screen is gone: nothing to move */ }
    }

    /** The person does a part themselves, then says or types "go on", or presses Go on. False: stop. */
    private suspend fun handover(text: String, spoken: Boolean, byThemselves: Boolean): Boolean = gated {
        if (halted() != null) return@gated false
        val line = if (Regex("go on", RegexOption.IGNORE_CASE).containsMatchIn(text)) text else "$text Then say \"go on\", or press Go on."
        val w = open(AskKind.GO_ON, line)
        val go = coroutineScope {
            val listener = if (spoken) launch(start = CoroutineStart.UNDISPATCHED) {
                talkBack.say(line)
                while (!w.done.isCompleted && halted() == null) {
                    val words = talkBack.listen()
                    if (words != null && AgentJob.stopHeard(words)) { stop("person"); return@launch }
                    if (words != null && AgentJob.goOnHeard(words)) { w.done.complete("go-on"); return@launch }
                    if (words == null) sleep(LISTEN_AGAIN_MS)
                }
            } else null
            val r = await(w, if (byThemselves) waits.tookOver else waits.handover)
            if (spoken) talkBack.stop()
            listener?.cancel()
            r
        }
        (go == "go-on").also { if (it) asideAfterAnswer() }
    }

    /** The AI's question for the person: typed in the chat, or said in a spoken job. Null: no answer in time. */
    private suspend fun askUser(question: String, spoken: Boolean): String? = gated {
        if (halted() != null) return@gated null
        val w = open(AskKind.TYPE, "$question ${lines.typeAnswer}")
        val answer = coroutineScope {
            val listener = if (spoken) launch(start = CoroutineStart.UNDISPATCHED) {
                talkBack.say(question)
                if (!w.done.isCompleted && halted() == null) {
                    val words = talkBack.listen()
                    if (words != null && AgentJob.stopHeard(words)) stop("person") else if (words != null) w.done.complete(words)
                }
            } else null
            val r = await(w, waits.askUser)
            if (spoken) talkBack.stop()
            listener?.cancel()
            r
        }
        if (answer != null) asideAfterAnswer()
        answer
    }

    // ---- the job ----

    /** The timing line (counts and times only): the route, the rank and what the loop measured. Never the goal, the screen or a reply. */
    private fun logTimings(info: BrainInfo, r: AgentResult) {
        val t = r.timings
        try {
            log("[buddy] agent job: route=${info.route} rank=${info.rank} end=${t.end} turns=${t.turns} acts=${t.acts} dropped=${t.dropped} totalMs=${t.totalMs} " +
                "firstLineMs=[${t.firstLineMs.joinToString(",")}] replyMs=[${t.replyMs.joinToString(",")}] actMs=${t.actMs} settleMs=${t.settleMs}")
        } catch (e: Exception) { /* a log that fails never ends a job */ }
    }

    /**
     * Runs one job: `goal` is what the AI wrote as the job; `spoken` is whether the person asked out loud (Buddy then asks out loud too).
     * Always answers a line to show (never throws except for the coroutine's own cancellation): a refusal, a decline or the job's end.
     */
    suspend fun start(goal: String, spoken: Boolean = false): AgentResult {
        if (job != null) return result("busy", lines.busy)
        val mine = Job()
        job = mine
        AgentStop.jobStarted()
        try {
            return coroutineScope {
                // Stop comes from anywhere (head, notification, the wake words, the screen turning off); a touch pauses.
                val watcher = launch(start = CoroutineStart.UNDISPATCHED) {
                    AgentStop.requests.collect { why ->
                        when (why) {
                            AgentStop.Reason.TOOK_OVER -> tookOver()
                            AgentStop.Reason.SCREEN_OFF -> stop("locked")
                            AgentStop.Reason.ACCESSIBILITY_OFF -> stop("accessibility")
                            else -> stop("person")
                        }
                    }
                }
                try {
                    run(goal, spoken, mine)
                } finally {
                    watcher.cancel()
                }
            }
        } finally {
            projectionDone() // the screenshot agreement was for this job only
            job = null
            waiting = null
            AgentStop.jobEnded()
            ui.working(false)
        }
    }

    private suspend fun run(goal: String, spoken: Boolean, mine: Job): AgentResult {
        if (!switch.on) return result("off", lines.off)
        if (!lookOn()) return result("off", lines.noAccess)
        if (lock.locked()) { mine.stopped = "locked"; return stoppedEnd() }
        // The AI is chosen once, here, and its rank, limits and vision hold for the whole job.
        val info = try { brainInfo() } catch (e: BuddyError) { return result("error", e.message.orEmpty().ifEmpty { lines.noRouteElse }) }
        if (halted() != null) return stoppedEnd()
        val route = info.route ?: return result("error", lines.noRoute(info.reason))
        if (route == "free" && info.rank == "weak") return result("error", lines.freeWeak)
        if (!switch.agreed) {
            val agreed = askYesNo(lines.consent, spoken, risky = true) // a spoken yes cannot be checked as the owner's
            if (halted() != null) return stoppedEnd()
            if (agreed != "yes") return result("declined", lines.declined)
            switch.agreed = true
        }
        // Pictures below Android 11 need the person's agreement, asked once for the whole job. No: the job goes on without pictures.
        var vision = info.vision
        if (vision && projection != null) {
            vision = projection.invoke()
            if (halted() != null) return stoppedEnd()
        }
        val warning = limits.warningFor(info.label, info.rank, vision)
        if (warning != null) {
            val go = askYesNo(warning, spoken, risky = false)
            if (halted() != null) return stoppedEnd()
            if (go != "yes") return result("declined", lines.declined)
        }
        val jobId = randomId()
        if (halted() != null) return stoppedEnd()
        ui.working(true)
        asideAfterAnswer() // the request was typed or said on Buddy's own screen: it must be out of the way before the first look
        val coords = info.coords(freeGrid())
        val real = hands()
        // Every look and every act first checks that the job may still go on: the switch, Accessibility and the lock, as at the start.
        fun mustEnd(): String? = when {
            !switch.on -> "off"
            !lookOn() -> "accessibility"
            lock.locked() -> "locked"
            else -> null
        }
        val guarded = object : Hands {
            override suspend fun observe(screenshot: Boolean): Observation {
                mustEnd()?.let { stop(it); return Observation() } // nothing is read; the loop sees the stop and ends
                return real.observe(screenshot)
            }
            override suspend fun canonical(action: Action) = real.canonical(action)
            override suspend fun riskContext(action: Action, observation: Observation, risky: Boolean) = real.riskContext(action, observation, risky)
            override suspend fun act(action: Action, observation: Observation, options: ActOptions): ActResult {
                mustEnd()?.let { stop(it); return ActResult(false, "stopped", "The job ended.") }
                return real.act(action, observation, options)
            }
        }
        val gate = object : Gate {
            override suspend fun ask(question: String) = askYesNo(question, spoken, risky = true) == "yes"
            override suspend fun askUser(question: String) = askUser(question, spoken)
            override suspend fun handover(text: String, tookOver: Boolean) = handover(text, spoken, tookOver)
        }
        val loop = AgentJob(
            goal = goal, brain = brain(info, jobId), hands = guarded, gate = gate, data = data,
            limits = limits.limitsFor(info.rank, vision),
            show = { if (it.kind == "step") ui.step(it.text) },
            vision = vision, coords = coords,
        )
        mine.loop = loop
        mine.stopped?.let { loop.stop(it) }
        val r = loop.run()
        logTimings(info, r)
        // Accessibility went off in the middle of the job: its own line, with the way to turn it on.
        if (r.end == "error" && (r.error as? BuddyError)?.code == "no_accessibility") return r.copy(line = lines.noAccess)
        if (r.end == "stopped") when (mine.stopped) {
            "accessibility" -> return r.copy(line = lines.noAccess)
            "off" -> return r.copy(line = lines.off)
        }
        return r
    }
}
