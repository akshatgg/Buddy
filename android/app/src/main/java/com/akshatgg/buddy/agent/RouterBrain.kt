package com.akshatgg.buddy.agent

/**
 * The AI of a phone job: turns what the loop gives ([BrainInput]) into what a step is asked with ([AgentInput]: the screen as the AI
 * reads it, the job id, the person's first name and what Buddy knows of them), and sends it where `send` goes (Router.agentStep: the
 * server's free AI, or the person's own key). It is the Mac runner's `agentInput` and `brain`. Cancelled with the loop's coroutine: a
 * stop or a batch ender ends the call in flight.
 */
class RouterBrain(
    private val send: suspend (AgentInput, ((String) -> Unit)?) -> String,
    private val prompt: AgentPrompt,
    private val jobId: String,
    private val userName: () -> String = { "" },
    private val facts: () -> List<String> = { emptyList() },
) : Brain {
    override suspend fun step(input: BrainInput, onText: ((String) -> Unit)?): String = send(agentInput(input), onText)

    /** What a step is asked with: the same keys the Mac's runner sends. */
    fun agentInput(input: BrainInput): AgentInput {
        val shot = input.observation.screen?.takeIf { !it.image.isNullOrEmpty() }
        return AgentInput(
            goal = input.goal,
            screen = prompt.formatScreen(input.observation, coords = input.coords),
            step = input.step,
            maxSteps = input.maxSteps,
            jobId = jobId,
            platform = "android",
            format = 2,
            coords = input.coords,
            log = input.log,
            lastOutput = input.lastOutput,
            note = input.note,
            userName = userName(),
            facts = facts(),
            image = shot?.image.orEmpty(),
            imageSize = shot?.let { ImageSize(it.width.toInt(), it.height.toInt()) },
        )
    }
}
