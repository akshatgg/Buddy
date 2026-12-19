package com.akshatgg.buddy.ai

import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.account.signedOut
import com.akshatgg.buddy.agent.AgentData
import com.akshatgg.buddy.agent.AgentInput
import com.akshatgg.buddy.agent.AgentLimits
import com.akshatgg.buddy.agent.AgentPrompt
import com.akshatgg.buddy.agent.BrainInfo
import com.akshatgg.buddy.ai.providers.Providers
import com.akshatgg.buddy.ai.providers.THINKING_MIN
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.cloud.FreeSettings
import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.Secrets

/** One answer to a panel action, by either route; `check` is set for a Check only, and `chat` for a chat only. */
data class Answer(val text: String, val model: String, val check: CheckResult? = null, val chat: ChatReply? = null)

// What the server says when it will not answer for free; the settings are fetched again after each.
private val FREE_REFUSALS = listOf("free_limit", "free_off", "blocked", "free_no_agent")

// Fast answers (the Mac's ai.js, measured by tools/measure-ai.js): Gemini flash-lite answers a chat in ~0.6 s to the first text and
// Gemini flash with the least thinking in ~3.2 s, but flash-lite ranks 'weak' for using a computer. So with the person's own Gemini
// key a chat goes to flash-lite and a job step to their saved Gemini model (default gemini-flash-latest), both with the least thinking.
internal const val GEMINI_CHAT_MODEL = "gemini-flash-lite-latest"

/** The model a request goes to and its `thinking` (null: the model's own default). */
internal data class Pick(val model: String, val thinking: String?)

/**
 * Answers one panel action, by one of two routes (Phase 2 spec §5, "Routing"), as the Mac's ai.js does:
 *   free -- Buddy's server answers with the admin's key (CloudClient);
 *   own  -- the person's own key, straight to the provider they picked (Phase 1).
 * Which one comes from the server's free-mode settings for this person. Nobody uses either without signing in.
 */
class Router(
    private val account: Account,
    private val cloud: CloudClient,
    private val settings: AppSettings,
    private val secrets: Secrets,
    private val providers: Providers,
    private val prompts: Prompts,
    /** The phone's agent data (shared.json `agent`): its prompts, ranks and limits. Without it the phone has no jobs. */
    private val agent: AgentData? = null,
) {
    fun modelFor(providerId: String): String {
        val provider = providers.get(providerId)
        return settings.model(providerId)?.ifEmpty { null } ?: provider.facts.fallbackModels[0]
    }

    private fun hasOwnKey() = secrets.has(settings.provider)

    /**
     * The model for a panel action on the person's own key. Gemini is the fast route: a chat goes to [GEMINI_CHAT_MODEL] (a
     * chat with a picture too, when that model reads pictures), with the least thinking; writing, fixing and checking stay on the saved
     * model with its own thinking, as on the Mac. Every other provider: the saved model.
     */
    internal fun ownPick(providerId: String, action: Action, hasImage: Boolean): Pick {
        val saved = modelFor(providerId)
        if (providerId != "gemini" || action != Action.CHAT) return Pick(saved, null)
        if (hasImage && !providers.get(providerId).isVisionModel(GEMINI_CHAT_MODEL)) return Pick(saved, THINKING_MIN)
        return Pick(GEMINI_CHAT_MODEL, THINKING_MIN)
    }

    /** The model for one step of a job on the person's own key: the saved one; with Gemini, with the least thinking. */
    internal fun agentPick(providerId: String): Pick = Pick(modelFor(providerId), if (providerId == "gemini") THINKING_MIN else null)

    /** The person's own key, straight to their provider: Phase 1's route. */
    private suspend fun askOwn(action: Action, input: AskInput): Answer {
        val providerId = settings.provider
        val provider = providers.get(providerId)
        val apiKey = secrets.get(providerId)?.ifEmpty { null } ?: throw BuddyError("no_key", "Add your API key in Settings first.")
        val prompt = prompts.build(action, input)
        val (model, thinking) = ownPick(providerId, action, prompt.image != null)
        if (prompt.image != null && !provider.isVisionModel(model)) {
            throw BuddyError("no_vision", "This model can't read screenshots. Pick another in Settings.")
        }
        val out = provider.complete(apiKey, model, prompt, prompts.maxTokens, thinking)
        return Answer(out.text, out.model, if (action == Action.CHECK) Prompts.parseCheck(out.text) else null)
    }

    /**
     * The server would not answer for free: carry on with the person's own key where the admin allows it. When the
     * settings cannot be fetched again, the ones from before the request decide, unless the person has been signed out
     * meanwhile.
     */
    private suspend fun afterRefusal(err: BuddyError, before: FreeSettings, own: suspend () -> Answer): Answer {
        val fresh = try {
            cloud.settings(force = true)
        } catch (fetchErr: BuddyError) {
            if (fetchErr.code == "signed_out") throw fetchErr
            null
        }
        // Signed out while the settings were being fetched again, which then comes back with none (signing out forgets
        // them): nobody uses either route without signing in, and the settings from before the request must not decide.
        if (!account.isSignedIn()) throw signedOut()
        val now = fresh ?: before
        if (err.code == "free_off") {
            if (!now.freeOn) return own()
            throw err
        }
        if (now.allowOwnKey && hasOwnKey()) return own()
        if (err.code == "free_limit" && now.allowOwnKey) {
            val limit = now.limit ?: before.limit
            val used = if (limit != null && limit != 0) "today's $limit free requests" else "today's free requests"
            throw BuddyError("need_key", "You've used $used. Add your own key in Settings to keep going, or wait until midnight.")
        }
        throw err
    }

    /** One answer by whichever route; a chat answer is read here with parseChat, whichever route it came by. */
    suspend fun ask(action: Action, input: AskInput): Answer {
        val answer = route(action, input)
        return if (action == Action.CHAT) answer.copy(chat = prompts.parseChat(answer.text)) else answer
    }

    private suspend fun route(action: Action, input: AskInput): Answer = routeVia(
        agentStep = false,
        own = { askOwn(action, input) },
        free = { cloud.ask(action, input) },
        validate = { prompts.build(action, input) }, // input that is not valid is refused here, without a call to the server
    )

    /**
     * The routing table of the Mac's ai.js ask(), for a panel action or for one step of a job (`agentStep`): free-mode settings
     * decide between the server (`free`) and the person's key (`own`).
     */
    private suspend fun routeVia(agentStep: Boolean, own: suspend () -> Answer, free: suspend () -> Answer, validate: () -> Unit): Answer {
        if (!account.isSignedIn()) throw signedOut()
        val settingsNow = cloud.settings()
        // Signed out while the settings were being fetched: signing out forgets them, so the fetch comes back with none,
        // which is not "the server was never reached" (nor a reason to use either route).
        if (!account.isSignedIn()) throw signedOut()
        if (settingsNow == null) {
            // The server has never been reached: the person's own key, when there is one.
            if (hasOwnKey()) return own()
            throw BuddyError("network", "Couldn't reach Buddy's server. Check your internet.")
        }
        if (!settingsNow.freeOn) return own()
        if (settingsNow.blocked) {
            if (settingsNow.allowOwnKey && hasOwnKey()) return own()
            throw BuddyError("blocked", "Your free access is paused.")
        }
        // Today's free requests are used up and the admin lets this person go on with their own key: the server would
        // only refuse (and the settings be fetched again), so the own key answers at once.
        val usedUp = settingsNow.limitMode == "daily" && settingsNow.limit != null && settingsNow.usedToday >= settingsNow.limit
        if (usedUp && settingsNow.allowOwnKey && hasOwnKey()) return own()
        // Free mode's AI ranks too low to use a phone (the server would answer free_no_agent): the person's own AI does the job
        // when the admin allows it, without the round trip.
        if (agentStep && !limits().atLeastOk(settingsNow.agentRank) && settingsNow.allowOwnKey && hasOwnKey()) return own()
        validate()
        return try {
            free()
        } catch (err: BuddyError) {
            // A job's free AI that cannot read the screenshot is let go too: the own key may.
            if (err.code !in FREE_REFUSALS && !(agentStep && err.code == "free_no_vision")) throw err
            afterRefusal(err, settingsNow, own)
        }
    }

    private fun agentData(): AgentData = agent ?: throw BuddyError("bad_request", "Buddy can't use your phone in this build.")
    private fun limits() = AgentLimits(agentData())

    /**
     * Which AI a job would use (the same choice [agentStep] makes), with its rank for using a phone and whether it reads
     * screenshots, as the Mac's ai.js brainInfo: for the warning before a job and the job's limits. Where [agentStep] would throw,
     * there is no route (`reason`). A person with their own key and no free access gets `own`; an own AI that is too weak is still
     * returned, with its rank (the runner warns).
     */
    suspend fun brainInfo(): BrainInfo {
        if (!account.isSignedIn()) return BrainInfo(null, reason = "signed_out")
        val free = cloud.settings()
        if (!account.isSignedIn()) return BrainInfo(null, reason = "signed_out")
        val own = hasOwnKey()
        fun ownInfo(): BrainInfo {
            val providerId = settings.provider
            val provider = providers.get(providerId)
            val model = modelFor(providerId)
            return BrainInfo("own", providerId, model, provider.facts.label.ifEmpty { providerId }, limits().rankOf(providerId, model), provider.isVisionModel(model))
        }
        if (free == null) return if (own) ownInfo() else BrainInfo(null, reason = "network")
        if (!free.freeOn) return if (own) ownInfo() else BrainInfo(null, reason = "no_key")
        val ownAllowed = free.allowOwnKey && own
        if (free.blocked) return if (ownAllowed) ownInfo() else BrainInfo(null, reason = "blocked")
        val usedUp = free.limitMode == "daily" && free.limit != null && free.usedToday >= free.limit
        if ((usedUp || !limits().atLeastOk(free.agentRank)) && ownAllowed) return ownInfo()
        return BrainInfo("free", "free", "", "Buddy's free AI", free.agentRank, free.agentVision)
    }

    /**
     * One reply of the AI for a phone job (up to five steps, one JSON per line), by whichever route [brainInfo] names. Free: the
     * server's `/api/ask` with the job (CloudClient.agent). Own key: the prompt of [AgentPrompt] and the system text of
     * shared.json for `input.coords`, straight to the provider. `onText` is for a streaming provider (none yet). The call is cancelled
     * with its coroutine.
     */
    suspend fun agentStep(input: AgentInput, @Suppress("UNUSED_PARAMETER") onText: ((String) -> Unit)? = null): String {
        val data = agentData()
        val prompt = AgentPrompt(data)
        val answer = routeVia(
            agentStep = true,
            own = { agentOwn(data, prompt, input) },
            free = { cloud.agent(input) },
            validate = { prompt.user(input) }, // an input that is not valid is refused here, without a call
        )
        return answer.text
    }

    private suspend fun agentOwn(data: AgentData, prompt: AgentPrompt, input: AgentInput): Answer {
        val providerId = settings.provider
        val provider = providers.get(providerId)
        val apiKey = secrets.get(providerId)?.ifEmpty { null } ?: throw BuddyError("no_key", "Add your API key in Settings first.")
        val (model, thinking) = agentPick(providerId)
        val user = prompt.user(input)
        if (user.image != null && !provider.isVisionModel(model)) {
            throw BuddyError("no_vision", "This model can't read screenshots. Pick another in Settings.")
        }
        val out = provider.complete(apiKey, model, Prompt(prompt.system(input), user.user, user.image), data.maxTokens, thinking)
        return Answer(out.text, out.model)
    }

    /** Models for a provider: the live list for the saved key, else the fallback list. */
    suspend fun listModels(providerId: String): List<String> {
        val provider = providers.get(providerId)
        val apiKey = secrets.get(providerId)?.ifEmpty { null } ?: return provider.facts.fallbackModels
        val live = provider.listModels(apiKey)
        return live.ifEmpty { provider.facts.fallbackModels }
    }
}
