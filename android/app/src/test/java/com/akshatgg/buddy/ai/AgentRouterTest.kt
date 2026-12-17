package com.akshatgg.buddy.ai

import com.akshatgg.buddy.FakeHttp
import com.akshatgg.buddy.TestShared
import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.account.FirebaseAuthApi
import com.akshatgg.buddy.agent.AgentInput
import com.akshatgg.buddy.agent.AgentPrompt
import com.akshatgg.buddy.agent.AppRef
import com.akshatgg.buddy.agent.BrainInput
import com.akshatgg.buddy.agent.Element
import com.akshatgg.buddy.agent.Observation
import com.akshatgg.buddy.agent.RouterBrain
import com.akshatgg.buddy.agent.Screen
import com.akshatgg.buddy.ai.providers.Providers
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.net.HttpRequest
import com.akshatgg.buddy.net.HttpResponse
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.MemoryKeyValue
import com.akshatgg.buddy.store.MemorySecrets
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The phone's job brain: the free route through the server's /api/ask (format 2), the own keys through the providers, and the choice between them. */
class AgentRouterTest {
    private val signedIn = """{"idToken":"id","refreshToken":"r","expiresIn":"3600","localId":"u","email":"a@b.c","displayName":"A"}"""
    private var config = """{"freeOn":true,"limitMode":"unlimited","limit":null,"usedToday":0,"allowOwnKey":true,"blocked":false,"isAdmin":false,"agentVision":true,"agentRank":"best"}"""
    private var askAnswer = HttpResponse(200, """{"text":"{\"say\":\"x\",\"action\":{\"type\":\"done\",\"summary\":\"ok\"}}","model":"m"}""")
    private val http = FakeHttp { r: HttpRequest ->
        when {
            r.url.contains("identitytoolkit") -> HttpResponse(200, signedIn)
            r.url == "https://srv/api/config" -> HttpResponse(200, config)
            r.url == "https://srv/api/ask" -> askAnswer
            r.url.startsWith("https://api.anthropic.com") -> HttpResponse(200, """{"content":[{"type":"text","text":"own reply"}]}""")
            r.url.startsWith("https://generativelanguage.googleapis.com") ->
                HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"gemini reply"}]}}]}""")
            else -> error("unexpected ${r.url}")
        }
    }
    private val kv = MemoryKeyValue()
    private val secrets = MemorySecrets()
    private val settings = AppSettings(kv)
    private val account = Account(kv, secrets, FirebaseAuthApi(http, "KEY"))
    private val cloud = CloudClient(http, "https://srv", account, settings)
    private val data = TestShared.shared.agent
    private val router = Router(account, cloud, settings, secrets, Providers(TestShared.shared, http), Prompts(TestShared.shared), data)
    private val prompt = AgentPrompt(data)

    private fun input(coords: String = "pixels", image: String = "") = AgentInput(
        goal = "open youtube", screen = "App: Home", step = 1, maxSteps = 20, jobId = "job-12345678", coords = coords,
        userName = "Asha", facts = listOf("likes lofi"), image = image,
    )

    private fun askBody() = Json.parseToJsonElement(http.requests.last { it.url.endsWith("/api/ask") }.body!!).jsonObject

    // ---- brainInfo ----

    @Test fun signedOutHasNoRoute() = runTest {
        val info = router.brainInfo()
        assertNull(info.route)
        assertEquals("signed_out", info.reason)
    }

    @Test fun theFreeRouteTakesItsRankAndVisionFromTheServer() = runTest {
        account.signIn { "g" }
        val info = router.brainInfo()
        assertEquals("free", info.route)
        assertEquals("best", info.rank)
        assertTrue(info.vision)
        assertEquals("pixels", info.coords(freeGrid = false))
        assertEquals("grid", info.coords(freeGrid = true))
    }

    @Test fun aFreeAiThatIsTooWeakGivesWayToTheOwnKeyWhenAllowed() = runTest {
        account.signIn { "g" }
        config = config.replace("\"agentRank\":\"best\"", "\"agentRank\":\"weak\"")
        assertEquals("weak", router.brainInfo().rank) // no own key: still the free route (the runner says it cannot)
        secrets.set("anthropic", "sk-ant-k")
        settings.setModel("anthropic", "claude-sonnet-4-5")
        val info = router.brainInfo()
        assertEquals("own", info.route)
        assertEquals("anthropic", info.provider)
        assertEquals("best", info.rank)
        assertTrue(info.vision)
    }

    @Test fun anOwnGeminiClicksOnTheGrid() = runTest {
        account.signIn { "g" }
        config = config.replace("\"freeOn\":true", "\"freeOn\":false")
        settings.provider = "gemini"; settings.setModel("gemini", "gemini-2.5-pro"); secrets.set("gemini", "AIza-k")
        val info = router.brainInfo()
        assertEquals("own", info.route)
        assertEquals("ok", info.rank)
        assertEquals("grid", info.coords(freeGrid = false))
    }

    @Test fun noKeyAndNoFreeAccessIsNoRoute() = runTest {
        account.signIn { "g" }
        config = config.replace("\"freeOn\":true", "\"freeOn\":false")
        assertEquals("no_key", router.brainInfo().reason)
        config = """{"freeOn":true,"blocked":true,"allowOwnKey":false}"""
        cloud.settings(force = true)
        assertEquals("blocked", router.brainInfo().reason)
    }

    // ---- the free route ----

    @Test fun theFreeRouteAsksTheServerWithTheMacsKeysAndFormatTwo() = runTest {
        account.signIn { "g" }
        val reply = router.agentStep(input(image = "IMG").copy(log = listOf("1. clicked"), lastOutput = "out", note = "n"))
        assertTrue(reply.contains("done"))
        val body = askBody()
        assertEquals("agent", body["action"]!!.jsonPrimitive.content)
        assertEquals("android", body["platform"]!!.jsonPrimitive.content)
        assertEquals(2, body["format"]!!.jsonPrimitive.content.toInt())
        assertEquals("pixels", body["coords"]!!.jsonPrimitive.content)
        assertEquals("open youtube", body["goal"]!!.jsonPrimitive.content)
        assertEquals("job-12345678", body["jobId"]!!.jsonPrimitive.content)
        assertEquals("App: Home", body["screen"]!!.jsonPrimitive.content)
        assertEquals("IMG", body["image"]!!.jsonPrimitive.content)
        assertEquals("Asha", body["userName"]!!.jsonPrimitive.content)
        assertEquals("likes lofi", body["facts"]!!.jsonArray[0].jsonPrimitive.content)
        assertEquals("1. clicked", body["log"]!!.jsonArray[0].jsonPrimitive.content)
        assertEquals("out", body["lastOutput"]!!.jsonPrimitive.content)
    }

    @Test fun theFreeRoutePassesTheGridWhenTheInputSaysSo() = runTest {
        account.signIn { "g" }
        router.agentStep(input(coords = "grid"))
        assertEquals("grid", askBody()["coords"]!!.jsonPrimitive.content)
    }

    @Test fun aFreeStepWithNoPictureSendsNoImageKey() = runTest {
        account.signIn { "g" }
        router.agentStep(input())
        assertFalse(askBody().containsKey("image"))
        assertFalse(askBody().containsKey("imageSize"))
    }

    @Test fun aBadInputIsRefusedWithoutACall() = runTest {
        account.signIn { "g" }
        val e = try { router.agentStep(input().copy(jobId = "x")); null } catch (e: BuddyError) { e }
        assertEquals("bad_request", e!!.code)
        assertTrue(http.requests.none { it.url.endsWith("/api/ask") })
    }

    @Test fun aFreeAiThatCannotSeeGoesToTheOwnKey() = runTest {
        account.signIn { "g" }
        askAnswer = HttpResponse(400, """{"error":{"code":"free_no_vision","message":"The free AI can't read screenshots right now."}}""")
        secrets.set("anthropic", "sk-ant-k")
        assertEquals("own reply", router.agentStep(input(image = "IMG")))
    }

    @Test fun aFreeAiThatCannotUseAPhoneIsSaidWhenThereIsNoOwnKey() = runTest {
        account.signIn { "g" }
        askAnswer = HttpResponse(403, """{"error":{"code":"free_no_agent","message":"The free AI can't use your computer. Add your own key in Settings."}}""")
        val e = try { router.agentStep(input()); null } catch (e: BuddyError) { e }
        assertEquals("free_no_agent", e!!.code)
    }

    @Test fun aFreeAiThatCannotUseAPhoneGoesToTheOwnKeyWhenThereIsOne() = runTest {
        account.signIn { "g" }
        askAnswer = HttpResponse(403, """{"error":{"code":"free_no_agent","message":"The free AI can't use your computer. Add your own key in Settings."}}""")
        secrets.set("anthropic", "sk-ant-k")
        assertEquals("own reply", router.agentStep(input())) // as the Mac's ai.js: free_no_agent is a refusal the own key may answer
    }

    @Test fun aFreeAiThatCannotUseAPhoneIsNotLetGoOfWhenTheAdminDoesNotAllowTheOwnKey() = runTest {
        account.signIn { "g" }
        config = config.replace("\"allowOwnKey\":true", "\"allowOwnKey\":false")
        askAnswer = HttpResponse(403, """{"error":{"code":"free_no_agent","message":"The free AI can't use your computer."}}""")
        secrets.set("anthropic", "sk-ant-k")
        val e = try { router.agentStep(input()); null } catch (e: BuddyError) { e }
        assertEquals("free_no_agent", e!!.code)
    }

    // ---- the own keys ----

    @Test fun anOwnAnthropicKeyGetsTheSharedSystemPromptAndTheUserTurn() = runTest {
        account.signIn { "g" }
        config = config.replace("\"freeOn\":true", "\"freeOn\":false")
        secrets.set("anthropic", "sk-ant-k")
        assertEquals("own reply", router.agentStep(input(image = "IMG")))
        val body = Json.parseToJsonElement(http.requests.last().body!!).jsonObject
        assertEquals(data.system("pixels"), body["system"]!!.jsonPrimitive.content)
        val content = body["messages"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals(prompt.user(input(image = "IMG")).user, content[1].jsonObject["text"]!!.jsonPrimitive.content)
        assertEquals(data.maxTokens, body["max_tokens"]!!.jsonPrimitive.content.toInt())
    }

    @Test fun anOwnGeminiKeyGetsTheGridSystemPrompt() = runTest {
        account.signIn { "g" }
        config = config.replace("\"freeOn\":true", "\"freeOn\":false")
        settings.provider = "gemini"; settings.setModel("gemini", "gemini-2.5-pro"); secrets.set("gemini", "AIza-k")
        assertEquals("gemini reply", router.agentStep(input(coords = "grid")))
        val body = http.requests.last().body!!
        assertTrue(body.contains(data.systemGrid.take(60).replace("\"", "\\\"").replace("\n", "\\n")))
    }

    // ---- the brain adapter ----

    private fun observation(image: String? = null) = Observation(
        app = AppRef("Settings", "com.android.settings"), windowTitle = "Settings", focused = null,
        elements = listOf(Element("e1", "button", "Wi-Fi", frame = com.akshatgg.buddy.agent.Frame(0.0, 0.0, 100.0, 50.0))),
        treeQuality = "poor", screen = image?.let { Screen(1000.0, 2000.0, 0.0, 0.0, 1.0, it) },
    )

    @Test fun theAdapterBuildsTheAgentInputTheMacBuilds() = runTest {
        var seen: AgentInput? = null
        val brain = RouterBrain({ i, _ -> seen = i; "reply" }, prompt, "job-12345678", { "Asha" }, { listOf("a fact") })
        val reply = brain.step(BrainInput("open settings", listOf("1. x"), "out", "note", observation("IMG"), 2, 15, 2, "pixels"))
        assertEquals("reply", reply)
        val i = seen!!
        assertEquals("android", i.platform)
        assertEquals(2, i.format)
        assertEquals("job-12345678", i.jobId)
        assertEquals(2, i.step)
        assertEquals(15, i.maxSteps)
        assertEquals("Asha", i.userName)
        assertEquals(listOf("a fact"), i.facts)
        assertEquals("IMG", i.image)
        assertEquals(1000, i.imageSize!!.width)
        assertEquals(prompt.formatScreen(observation("IMG"), coords = "pixels"), i.screen)
        assertTrue(i.screen.contains("e1 button \"Wi-Fi\""))
    }

    @Test fun theAdapterPutsGridPointsOnTheScreenAndNoPictureMeansNoImage() = runTest {
        var seen: AgentInput? = null
        val brain = RouterBrain({ i, _ -> seen = i; "r" }, prompt, "job-12345678")
        brain.step(BrainInput("g", emptyList(), "", "", observation("IMG"), 1, 10, 2, "grid"))
        assertEquals("grid", seen!!.coords)
        assertTrue(seen!!.screen.contains("@")) // the grid points
        brain.step(BrainInput("g", emptyList(), "", "", observation(null), 1, 10, 2, "pixels"))
        assertEquals("", seen!!.image)
        assertNull(seen!!.imageSize)
    }
}
