package com.akshatgg.buddy.agent

/**
 * Which AI a phone job would use (the choice [com.akshatgg.buddy.ai.Router.agentStep] makes), with its rank for using a phone and
 * whether it reads screenshots: for the question before a job and the job's limits. `route` is "free" (Buddy's server), "own" (the
 * person's key) or null (none: `reason` says why, the code the runner has a line for: signed_out, network, no_key, blocked).
 * `provider` is "free" for the free route; `label` is how the person's AI is named in a warning.
 */
data class BrainInfo(
    val route: String?,
    val provider: String = "",
    val model: String = "",
    val label: String = "",
    val rank: String = "weak",
    val vision: Boolean = false,
    val reason: String = "",
) {
    /** Where the AI points: Gemini (its own key, or the free route when the server's AI is Gemini) clicks on a 0-1000 grid. */
    fun coords(freeGrid: Boolean): String = when {
        route == "own" && provider == "gemini" -> "grid"
        route == "free" && freeGrid -> "grid"
        else -> "pixels"
    }
}
