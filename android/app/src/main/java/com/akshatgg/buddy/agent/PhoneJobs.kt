package com.akshatgg.buddy.agent

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** What the chat that started a job shows of it (the PanelModel): a line of progress, a question card and its end. */
interface AgentChat {
    fun step(text: String)
    fun ask(kind: AskKind, text: String, token: String)
    fun answered(token: String)

    /** Buddy's own screen steps out of the app's way and the job waits for it (see [AgentUi.stepAside]). */
    suspend fun stepAside() {}
}

/**
 * What the chat asks of the phone's jobs. `ready` is whether a job can start now ("Use my phone for me" is on and Accessibility is on);
 * `unavailable` says what to turn on when it is not. `reply` takes typed or said words during a job (an answer or "stop"); `button`
 * is a card's press.
 */
interface AgentRunning {
    val ready: Boolean
    val unavailable: String
    val running: Boolean
    suspend fun start(goal: String, spoken: Boolean, chat: AgentChat): AgentResult
    fun reply(text: String, spoken: Boolean = false): Boolean
    fun button(name: String, token: String)
    fun stop()
}

/** The question a job waits on, for the notification (Yes / No, Go on) and the head's speech bubble. */
data class PendingQuestion(val kind: AskKind, val text: String, val token: String)

/** What a job looks like from outside the chat: is it on, what it is doing now, and what it asks. */
data class JobView(val running: Boolean = false, val line: String = "", val question: PendingQuestion? = null)

/**
 * Where a job's progress goes: the chat that started it (`chat`, while it has one), the head's speech bubble (`say`), the head's
 * thinking (`working`), and `view`, which the notification follows (it offers Stop, and Yes / No or Go on for a question). Nothing here
 * keeps the goal or what the screen showed.
 */
class AgentBridge(
    private val say: (String) -> Unit = {},
    private val thinking: (Boolean) -> Unit = {},
    private val sayQuestion: (String) -> Unit = say,
) : AgentUi {
    @Volatile var chat: AgentChat? = null

    private val current = MutableStateFlow(JobView())
    val view: StateFlow<JobView> = current.asStateFlow()

    override fun step(text: String) {
        current.value = current.value.copy(running = true, line = text, question = null)
        chat?.step(text)
        say(text)
    }

    override fun ask(kind: AskKind, text: String, token: String) {
        current.value = current.value.copy(running = true, question = PendingQuestion(kind, text, token))
        chat?.ask(kind, text, token)
        sayQuestion(text)
    }

    override fun answered(token: String) {
        if (current.value.question?.token == token) current.value = current.value.copy(question = null)
        chat?.answered(token)
    }

    override fun working(on: Boolean) {
        current.value = if (on) JobView(running = true) else JobView()
        thinking(on)
    }

    override suspend fun stepAside() {
        chat?.stepAside()
    }
}

/** The phone's jobs as the chat sees them: the runner, with the bridge that carries its lines to the chat that started it. */
class PhoneJobs(
    private val agent: PhoneAgent,
    private val bridge: AgentBridge,
    private val switchOn: () -> Boolean,
    private val lookOn: () -> Boolean,
    private val lines: RunnerLines,
    /** The floating buddy is on: its head, bubble and notification are how the person watches a job and stops it. */
    private val buddyOn: () -> Boolean = { true },
) : AgentRunning {
    override val ready: Boolean get() = switchOn() && lookOn() && buddyOn()
    override val unavailable: String get() = when {
        !switchOn() -> TURN_ON
        !lookOn() -> lines.noAccess
        else -> TURN_BUDDY_ON
    }
    override val running: Boolean get() = agent.running

    override suspend fun start(goal: String, spoken: Boolean, chat: AgentChat): AgentResult {
        if (agent.running) return AgentResult("busy", lines.busy, emptyList(), Timings(0, 0, 0, 0, emptyList(), emptyList(), 0, 0, "busy"))
        bridge.chat = chat
        try {
            return agent.start(goal, spoken)
        } finally {
            bridge.chat = null
        }
    }

    override fun reply(text: String, spoken: Boolean) = agent.reply(text, spoken)
    override fun button(name: String, token: String) = agent.button(name, token)
    override fun stop() = agent.stop()

    companion object {
        const val TURN_ON = "Turn on \"Use my phone for me\" in Settings."
        const val TURN_BUDDY_ON = "Turn Buddy on first, so you can stop me with the head or the notification while I work."
    }
}
