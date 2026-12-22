package com.akshatgg.buddy.agent

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** shared/agent/actions.js on the phone: every reply in agent-cases.json read as the JavaScript reads it. */
class AgentActionsTest {
    private val actions = Actions(AgentCases.data)

    @Test fun theAbilitiesAreTheJavaScriptsPhoneAbilities() {
        assertEquals(AgentCases.root.getValue("abilities").jsonArray.map { it.jsonPrimitive.content }, AgentCases.data.abilities)
        assertEquals(25, AgentCases.data.abilities.size)
        assertTrue("run" !in AgentCases.data.abilities && "keys" !in AgentCases.data.abilities && "swipe" in AgentCases.data.abilities)
    }

    @Test fun everyWholeReplyIsReadAsTheJavaScriptReadsIt() {
        val cases = AgentCases.section("parseSteps")
        assertTrue(cases.size >= 35)
        for (c in cases) {
            val name = c.strOf("name")
            val got = actions.parseSteps(c.strOf("text"), grid = c.boolOf("grid") == true)
            val want = c.getValue("expect").jsonObject
            assertEquals(name, want.getValue("steps").jsonArray, JsonArray(got.steps.map { it.toJson() }))
            assertEquals(name, want.getValue("dropped").jsonPrimitive.content.toInt(), got.dropped)
            assertEquals(name, want["error"].str(), got.error)
        }
    }

    @Test fun everyReplyThatArrivesInPiecesIsReadAsTheJavaScriptReadsIt() {
        val cases = AgentCases.section("stepReader")
        assertTrue(cases.size >= 13)
        for (c in cases) {
            val reader = actions.stepReader(grid = c.boolOf("grid") == true)
            val events = c.getValue("chunks").jsonArray.flatMap { reader.push(it.jsonPrimitive.content) } + reader.end()
            assertEquals(c.strOf("name"), c.getValue("expect").jsonArray, events.toJson())
        }
    }

    @Test fun aStepIsReadWithItsFieldsCutToTheirLimits() {
        val step = actions.parseStep("""{"say": "${"x".repeat(100)}", "action": {"type": "type", "text": "${"a".repeat(5000)}"}}""").step!!
        assertEquals(60, step.say.length)
        assertEquals(4000, step.action.text!!.length)
        assertEquals(3000, actions.parseStep("""{"action": {"type": "wait", "ms": 99999}}""").step!!.action.ms)
        assertEquals(0, actions.parseStep("""{"action": {"type": "wait", "ms": -5}}""").step!!.action.ms)
    }

    @Test fun theAIsOwnRiskyFlagIsAnyTruthyValueExceptTheWordsForNo() {
        fun risky(v: String) = actions.parseStep("""{"risky": $v, "action": {"type": "back"}}""").step!!.risky
        assertTrue(risky("true") && risky("\"yes\"") && risky("1") && risky("[]") && risky("\" \""))
        assertFalse(risky("false") || risky("\"no\"") || risky("\" No \"") || risky("\"false\"") || risky("\"0\"") || risky("0") || risky("null") || risky("\"\""))
        assertFalse(actions.parseStep("""{"action": {"type": "back"}}""").step!!.risky)
    }

    @Test fun numbersAreWholeEvenWhenWrittenAsTextOrWithAFraction() {
        fun at(x: String) = actions.parseStep("""{"action": {"type": "click_at", "x": $x, "y": 5}}""").step?.action?.x
        assertEquals(11, at("10.6"))
        assertEquals(20, at("\"20\""))
        assertEquals(-2, at("-2.5"))
        assertEquals(3, at("2.5"))
        assertEquals(16, at("\"0x10\""))
        assertEquals(1000, at("\"1e3\""))
        assertEquals(null, at("\"\"") ?: null)
        assertEquals(null, at("\"abc\""))
        assertEquals(null, at("true"))
        assertEquals(null, at("\"Infinity\""))
    }

    @Test fun describeSaysTheActionInAFewWords() {
        assertEquals("click e12", actions.describe(Action("click", id = "e12")))
        assertEquals("type \"hi\" into e1", actions.describe(Action("type", text = "hi", id = "e1")))
        assertEquals("type \"hi\"", actions.describe(Action("type", text = "hi")))
        assertEquals("toggle e3 on", actions.describe(Action("toggle", id = "e3", on = true)))
        assertEquals("toggle e3 off", actions.describe(Action("toggle", id = "e3", on = false)))
        assertEquals("scroll down in e2", actions.describe(Action("scroll", dir = "down", id = "e2")))
        assertEquals("scroll up", actions.describe(Action("scroll", dir = "up")))
        assertEquals("swipe 1,2 to 3,4", actions.describe(Action("swipe", from = Point(1, 2), to = Point(3, 4))))
        assertEquals("zoom 10,20 300x200", actions.describe(Action("zoom", x = 10, y = 20, w = 300, h = 200)))
        assertEquals("wait 500 ms", actions.describe(Action("wait", ms = 500)))
        assertEquals("back", actions.describe(Action("back")))
        assertEquals("open_app \"${"x".repeat(80)}\"", actions.describe(Action("open_app", name = "x".repeat(200))))
    }

    @Test fun theLimitsAndTheBatchEndersAreTheJavaScriptsOwn() {
        assertEquals(5, AgentCases.data.maxBatch)
        assertEquals(setOf("open_app", "open_url", "open_file", "open_settings", "menu", "look", "zoom", "wait", "ask_user", "handover", "back", "home", "recents", "notifications_shade", "quick_settings"), AgentCases.data.batchEnders)
        assertEquals(3000, AgentCases.data.stepLimits.getValue("waitMs"))
    }

}
