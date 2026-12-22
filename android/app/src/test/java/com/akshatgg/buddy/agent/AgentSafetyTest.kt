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
            assertEquals(RiskLevel.ASK, safety.riskOf(Action("scroll", dir = "down"), ctx).level) // a slider, or a swipe, may pay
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

    @Test fun aTouchWithNoAppReadIsNeverAllowedBecauseNothingSaysWhatItWouldHit() {
        val nothing = listOf(RiskContext(), RiskContext(app = AppRef("", "")), RiskContext(app = AppRef(null, null)))
        for (ctx in nothing) {
            for (a in listOf(Action("click_at", x = 1, y = 1), Action("swipe", from = Point(1, 1), to = Point(9, 1)), Action("drag", from = Point(1, 1), to = Point(9, 1)))) {
                assertEquals("${a.type} $ctx", RiskLevel.NEVER, safety.riskOf(a, ctx).level)
            }
        }
        // a step by id has an element in a look, and so an app; the rule is only for touches
        assertEquals(RiskLevel.SAFE, safety.riskOf(Action("scroll", dir = "down"), RiskContext(app = AppRef("Chrome", "com.android.chrome"))).level)
    }

    @Test fun inAPayAppAScrollAndAFocusAskToo() {
        val ctx = RiskContext(app = AppRef("Google Pay", "com.google.android.apps.nbu.paisa.user"))
        val scroll = safety.riskOf(Action("scroll", dir = "right", id = "e9"), ctx.copy(target = RiskTarget("slider", "Slide to pay")))
        assertEquals(RiskLevel.ASK, scroll.level)
        assertEquals("Scroll in Google Pay? It may pay.", scroll.question)
        assertEquals(RiskLevel.ASK, safety.riskOf(Action("focus", id = "e9"), ctx.copy(target = RiskTarget("textfield", "Amount"))).level)
    }

    @Test fun theCommonIndianBankAndPaymentAppsAreAllPayApps() {
        for (id in listOf("com.sbi.lotusintouch", "com.snapwork.hdfc", "com.csam.icici.bank.imobile", "com.axis.mobile", "com.msf.kbank.mobile", "com.paytmmoney", "com.dreamplug.androidapp", "in.org.npci.upiapp", "com.mobikwik_new", "in.amazon.mShop.android.shopping")) {
            assertTrue(id, id in AgentCases.data.safety.payApps)
            assertEquals(id, RiskLevel.ASK, safety.riskOf(Action("click", id = "e1"), RiskContext(app = AppRef("Bank", id), target = RiskTarget("button", "Open"))).level)
        }
    }

    @Test fun termuxAndOtherAndroidTerminalsAreTerminals() {
        for (id in listOf("com.termux", "jackpal.androidterm", "com.offsec.nhterm", "org.connectbot")) {
            assertEquals(id, RiskLevel.ASK, safety.riskOf(Action("type", text = "ls"), RiskContext(app = AppRef("Something", id))).level)
            assertEquals(id, RiskLevel.NEVER, safety.riskOf(Action("type", text = "sudo rm -rf /"), RiskContext(app = AppRef("Something", id))).level)
        }
    }
}
