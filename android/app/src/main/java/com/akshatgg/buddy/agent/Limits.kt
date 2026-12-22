package com.akshatgg.buddy.agent

/**
 * How well each AI can use a phone, and the limits of a job by that rank, a port of shared/agent/limits.js (checked against
 * agent-cases.json `limits`). The ranks and the acts per AI call come from shared.json.
 */
class AgentLimits(private val data: AgentData) {
    /** The rank (best, hard, ok or weak) of an AI by its provider and model id. */
    fun rankOf(provider: String?, model: String?): String {
        val m = (model ?: "").lowercase()
        return when (provider) {
            "claude-code" -> when (m) { "sonnet" -> "best"; "opus", "fable" -> "hard"; "haiku" -> "ok"; else -> "weak" }
            "anthropic" -> when {
                m.contains("sonnet") -> "best"
                m.contains("opus") || m.contains("fable") -> "hard"
                m.contains("haiku") -> "ok"
                else -> "weak"
            }
            "openai" -> when {
                OPENAI_SMALL.containsMatchIn(m) -> "weak"
                OPENAI_OK.containsMatchIn(m) -> "ok"
                else -> "weak"
            }
            "gemini" -> when {
                m.contains("lite") -> "weak"
                GEMINI_OK.containsMatchIn(m) -> "ok"
                else -> "weak"
            }
            else -> "weak"
        }
    }

    /** The limits of a rank (an unknown one is weak). A model that cannot see the screen gets no screenshots. */
    fun limitsFor(rank: String?, vision: Boolean = true): Limits {
        val base = data.ranks[rank] ?: data.ranks.getValue("weak")
        return if (vision) base else base.copy(maxShots = 0)
    }

    /** The most acts one job may run: `limits.maxActions`, else the acts per AI call times its AI calls. */
    fun maxActionsOf(limits: Limits): Int = limits.maxActions ?: (limits.maxSteps * data.actionsPerStep)

    fun atLeastOk(rank: String?): Boolean = rank == "ok" || rank == "hard" || rank == "best"

    /** The question to ask before a job with this AI, or null when it is fine. */
    fun warningFor(label: String, rank: String, vision: Boolean): String? {
        val blind = if (vision) "" else "It also can't see the screen, so some apps won't work. "
        if (rank == "weak") return "Your AI is $label. It may get confused using the computer. Claude Sonnet works best. ${blind}Continue anyway?"
        if (!vision) return "Your AI can't see the screen, so some apps won't work. Continue anyway?"
        return null
    }

    private companion object {
        val OPENAI_SMALL = Regex("(mini|nano)")
        val OPENAI_OK = Regex("^(gpt-5|gpt-4\\.1|gpt-4o|o3|o4|chatgpt-4o)")
        val GEMINI_OK = Regex("pro|flash")
    }
}
