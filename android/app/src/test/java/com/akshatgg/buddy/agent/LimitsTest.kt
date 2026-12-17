package com.akshatgg.buddy.agent

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** shared/agent/limits.js on the phone, against agent-cases.json `limits`. */
class LimitsTest {
    private val limits = AgentLimits(AgentCases.data)
    private val cases = AgentCases.root.getValue("limits").jsonObject

    private fun limitsOf(o: kotlinx.serialization.json.JsonObject) = Limits(
        o.intOf("maxSteps")!!, o.getValue("maxMs").jsonPrimitive.content.toLong(), o.intOf("maxShots")!!,
        // JavaScript takes only a whole number as the act limit (2.5 is not one: the default is used)
        o["maxActions"]?.jsonPrimitive?.content?.toDouble()?.takeIf { it == Math.floor(it) }?.toInt(),
    )

    @Test fun theRanksAreTheJavaScriptsRanks() {
        for ((rank, v) in cases.getValue("ranks").jsonObject) assertEquals(rank, limitsOf(v.jsonObject), AgentCases.data.ranks.getValue(rank))
        assertEquals(3, AgentCases.data.actionsPerStep)
    }

    @Test fun everyModelHasTheJavaScriptsRank() {
        val list = cases.getValue("rankOf").let { (it as kotlinx.serialization.json.JsonArray).map { e -> e.jsonObject } }
        assertTrue(list.size >= 20)
        for (c in list) assertEquals("${c["provider"]} ${c["model"]}", c.strOf("rank"), limits.rankOf(c.strOf("provider"), c.strOf("model")))
    }

    @Test fun everyRankHasTheJavaScriptsLimitsWithAndWithoutEyes() {
        val list = cases.getValue("limitsFor") as kotlinx.serialization.json.JsonArray
        assertEquals(12, list.size)
        for (e in list) {
            val c = e.jsonObject
            val want = c.getValue("limits").jsonObject
            val got = limits.limitsFor(c["rank"].let { if (it == null || it is JsonNull) null else it.jsonPrimitive.content }, c.getValue("vision").jsonPrimitive.content == "true")
            assertEquals("${c["rank"]} ${c["vision"]}", limitsOf(want), got)
        }
    }

    @Test fun everyWarningIsWordedAsTheJavaScriptWordsIt() {
        val list = cases.getValue("warningFor") as kotlinx.serialization.json.JsonArray
        assertEquals(5, list.size)
        for (e in list) {
            val c = e.jsonObject
            val info = c.getValue("info").jsonObject
            assertEquals(info.toString(), c.strOf("warning"), limits.warningFor(info.strOf("label")!!, info.strOf("rank")!!, info.boolOf("vision")!!))
        }
        assertNull(limits.warningFor("Claude", "best", true))
    }

    @Test fun theMostActsIsTheLimitOrThreePerAICall() {
        val list = cases.getValue("maxActionsOf") as kotlinx.serialization.json.JsonArray
        assertEquals(4, list.size)
        for (e in list) {
            val c = e.jsonObject
            assertEquals(c.getValue("limits").toString(), c.intOf("max"), limits.maxActionsOf(limitsOf(c.getValue("limits").jsonObject)))
        }
        assertTrue(limits.atLeastOk("ok") && limits.atLeastOk("best") && !limits.atLeastOk("weak") && !limits.atLeastOk(null))
    }
}
