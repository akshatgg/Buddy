package com.akshatgg.buddy.ai

import com.akshatgg.buddy.FakeHttp
import com.akshatgg.buddy.TestShared
import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.account.FirebaseAuthApi
import com.akshatgg.buddy.agent.AgentInput
import com.akshatgg.buddy.ai.providers.Providers
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.net.HttpRequest
import com.akshatgg.buddy.net.HttpResponse
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.MemoryKeyValue
import com.akshatgg.buddy.store.MemorySecrets
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Fast answers on the person's own key (the Mac's ai.js): which model a chat and a job step go to, and how much they think. */
class FastAnswersTest {
    private val signedIn = """{"idToken":"id","refreshToken":"r","expiresIn":"3600","localId":"u","email":"a@b.c","displayName":"A"}"""
    private val config = """{"freeOn":false,"limitMode":"unlimited","limit":null,"usedToday":0,"allowOwnKey":true,"blocked":false,"isAdmin":false}"""
    private val http = FakeHttp { r: HttpRequest ->
        when {
            r.url.contains("identitytoolkit") -> HttpResponse(200, signedIn)
            r.url == "https://srv/api/config" -> HttpResponse(200, config)
            r.url.startsWith("https://generativelanguage.googleapis.com") -> HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"{\"kind\":\"answer\",\"text\":\"hi\"}"}]}}]}""")
            r.url.startsWith("https://api.anthropic.com") -> HttpResponse(200, """{"content":[{"type":"text","text":"{\"kind\":\"answer\",\"text\":\"hi\"}"}]}""")
            else -> error("unexpected ${r.url}")
        }
    }
    private val kv = MemoryKeyValue()
    private val secrets = MemorySecrets()
    private val settings = AppSettings(kv)
    private val account = Account(kv, secrets, FirebaseAuthApi(http, "KEY"))
    private val cloud = CloudClient(http, "https://srv", account, settings)
    private val router = Router(account, cloud, settings, secrets, Providers(TestShared.shared, http), Prompts(TestShared.shared), TestShared.shared.agent)

    private fun gemini(model: String? = null) {
        settings.provider = "gemini"; secrets.set("gemini", "AIza-k")
        if (model != null) settings.setModel("gemini", model)
    }

    private fun lastCall() = http.requests.last { it.url.startsWith("https://generativelanguage.googleapis.com") || it.url.startsWith("https://api.anthropic.com") }

    @Test fun aChatOnAnOwnGeminiKeyGoesToFlashLiteWhateverModelIsSaved() {
        gemini("gemini-pro-latest")
        assertEquals(Pick("gemini-flash-lite-latest", "min"), router.ownPick("gemini", Action.CHAT, hasImage = false))
        assertEquals("with a picture too: flash-lite reads them", Pick("gemini-flash-lite-latest", "min"), router.ownPick("gemini", Action.CHAT, hasImage = true))
    }

    @Test fun writingFixingAndCheckingStayOnTheSavedModelWithItsOwnThinking() {
        gemini("gemini-pro-latest")
        for (a in listOf(Action.WRITE, Action.FIX, Action.CHECK)) assertEquals(Pick("gemini-pro-latest", null), router.ownPick("gemini", a, false))
    }

    @Test fun aJobStepUsesTheSavedGeminiModelWithTheLeastThinking() {
        assertEquals("default", Pick("gemini-flash-latest", "min"), router.agentPick("gemini"))
        gemini("gemini-2.5-pro")
        assertEquals(Pick("gemini-2.5-pro", "min"), router.agentPick("gemini"))
    }

    @Test fun otherProvidersKeepTheSavedModelAndAskForNoThinking() {
        settings.setModel("anthropic", "claude-sonnet-4-5")
        assertEquals(Pick("claude-sonnet-4-5", null), router.ownPick("anthropic", Action.CHAT, false))
        assertEquals(Pick("claude-sonnet-4-5", null), router.agentPick("anthropic"))
        assertEquals(Pick(router.modelFor("openai"), null), router.ownPick("openai", Action.CHAT, false))
    }

    @Test fun aChatRequestReallyGoesToFlashLiteAndAsksNoThinkingOfIt() = runTest {
        account.signIn { "g" }
        gemini("gemini-pro-latest")
        assertEquals("hi", router.ask(Action.CHAT, AskInput(message = "hello")).chat?.text)
        val req = lastCall()
        assertTrue(req.url, req.url.endsWith("/models/gemini-flash-lite-latest:generateContent"))
        assertFalse("the lite models think little by default: no setting sent", req.body!!.contains("thinkingConfig"))
    }

    @Test fun aWriteRequestStaysOnTheSavedGeminiModel() = runTest {
        account.signIn { "g" }
        gemini("gemini-pro-latest")
        router.ask(Action.WRITE, AskInput(instruction = "mail likho"))
        val req = lastCall()
        assertTrue(req.url, req.url.endsWith("/models/gemini-pro-latest:generateContent"))
        assertFalse(req.body!!.contains("thinkingConfig"))
    }

    @Test fun aJobStepReallyGoesToTheSavedModelWithThinkingLow() = runTest {
        account.signIn { "g" }
        gemini()
        router.agentStep(AgentInput(goal = "open youtube", screen = "App: Home", step = 1, maxSteps = 20, jobId = "job-12345678", coords = "pixels", userName = "Asha", facts = emptyList(), image = ""))
        val req = lastCall()
        assertTrue(req.url, req.url.endsWith("/models/gemini-flash-latest:generateContent"))
        assertTrue(req.body!!.contains("\"thinkingConfig\":{\"thinkingLevel\":\"low\"}"))
    }

    @Test fun anAnthropicChatSendsNoThinkingSetting() = runTest {
        account.signIn { "g" }
        settings.provider = "anthropic"; secrets.set("anthropic", "sk-ant-k")
        router.ask(Action.CHAT, AskInput(message = "hello"))
        assertFalse(lastCall().body!!.contains("thinking"))
    }
}
