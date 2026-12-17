package com.akshatgg.buddy.agent

import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** shared/agent/safety.js `riskOf` on the phone: every action and place in agent-cases.json judged as the JavaScript judges it. */
class AgentSafetyTest {
    private val safety = Safety(AgentCases.data.safety)

    @Test fun everyCaseIsJudgedAsTheJavaScriptJudgesIt() {
        val cases = AgentCases.section("riskOf")
        assertTrue(cases.size >= 90)
        val wrong = ArrayList<String>()
        for (c in cases) {
            val action = actionOf(c.getValue("action").jsonObject)
            val ctx = riskContextOf(c.getValue("ctx").jsonObject)
            val want = c.getValue("expect").jsonObject
            val got = safety.riskOf(action, ctx)
            val expected = Risk(RiskLevel.entries.first { it.id == want.strOf("risk") }, want.strOf("reason") ?: "", want.strOf("question") ?: "")
            if (expected != got) wrong += "${c.getValue("action")} ${c.getValue("ctx")}: want $expected, got $got"
        }
        assertTrue("${wrong.size} of ${cases.size} cases differ:\n" + wrong.joinToString("\n"), wrong.isEmpty())
    }

    @Test fun everyTapInAPayAppAsks() {
        for (id in listOf("com.google.android.apps.nbu.paisa.user", "net.one97.paytm", "com.phonepe.app", "in.org.npci.upiapp", "in.amazon.mShop.android.shopping")) {
            val ctx = RiskContext(app = AppRef("Pay", id))
            for (a in listOf(Action("click", id = "e1"), Action("click_at", x = 1, y = 2), Action("swipe", from = Point(1, 2), to = Point(3, 4)), Action("long_press", id = "e1"), Action("type", text = "5"))) {
                assertEquals("$id ${a.type}", RiskLevel.ASK, safety.riskOf(a, ctx.copy(target = RiskTarget("button", "Open"))).level)
            }
            assertEquals(RiskLevel.SAFE, safety.riskOf(Action("scroll", dir = "down"), ctx).level)
        }
    }

    @Test fun passwordAppsAreKnownByPackageAndByName() {
        assertTrue(safety.isPasswordApp(AppRef("x", "com.x8bit.bitwarden")))
        assertTrue(safety.isPasswordApp(AppRef("x", "COM.X8BIT.BITWARDEN")))
        assertTrue(safety.isPasswordApp(AppRef("KeePassDX", "com.example")))
        assertTrue(!safety.isPasswordApp(AppRef("Chrome", "com.android.chrome")))
        assertTrue(!safety.isPasswordApp(null))
    }

    @Test fun anAIsOwnRiskyAsksOnlyWhenTheStepWasSafe() {
        val ctx = RiskContext(app = AppRef("Chrome", "com.android.chrome"), risky = true)
        assertEquals("the AI thinks it is risky", safety.riskOf(Action("scroll", dir = "down"), ctx).reason)
        assertEquals(RiskLevel.NEVER, safety.riskOf(Action("type", text = "x", id = "e1"), ctx.copy(target = RiskTarget("password-field", "Password"))).level)
    }

    @Test fun aTerminalAsksAboutWhatIsTypedAndNeverTypesTheHarmful() {
        val ctx = RiskContext(app = AppRef("Terminal", "com.android.terminal"))
        assertEquals(RiskLevel.ASK, safety.riskOf(Action("type", text = "ls"), ctx).level)
        assertEquals(RiskLevel.NEVER, safety.riskOf(Action("type", text = "sudo rm -rf /"), ctx).level)
        assertEquals(RiskLevel.NEVER, safety.riskOf(Action("type", text = "cat ~/.ssh/id_rsa"), ctx).level)
    }

    @Test fun aStepThePhoneHasNoRuleForAsks() {
        assertEquals("this step is new to me", safety.riskOf(Action("keys"), RiskContext(app = AppRef("Chrome", "com.android.chrome"))).reason)
    }
}
