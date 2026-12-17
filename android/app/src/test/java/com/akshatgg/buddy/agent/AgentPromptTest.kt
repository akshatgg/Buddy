package com.akshatgg.buddy.agent

import com.akshatgg.buddy.core.BuddyError
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** shared/agent/prompt.js on the phone: the screen as text and the user turn, as agent-cases.json has them from the JavaScript. */
class AgentPromptTest {
    private val prompt = AgentPrompt(AgentCases.data)

    @Test fun everyScreenIsWrittenAsTheJavaScriptWritesIt() {
        val cases = AgentCases.section("formatScreen")
        assertTrue(cases.size >= 40)
        for (c in cases) {
            val got = prompt.formatScreen(observationOf(c.getValue("observation").jsonObject), c.getValue("maxChars").jsonPrimitive.content.toInt(), c.strOf("coords")!!)
            assertEquals("${c.strOf("name")} (${c.strOf("coords")}, ${c.getValue("maxChars")})", c.strOf("expect"), got)
        }
    }

    private fun inputOf(o: kotlinx.serialization.json.JsonObject): AgentInput {
        val step = o["step"]?.jsonPrimitive?.content?.toDouble() ?: 1.0
        return AgentInput(
            goal = o.strOf("goal") ?: "", screen = o.strOf("screen") ?: "",
            // a step that is not a whole number cannot be built as an Int: 0 is as invalid as 1.5
            step = if (step == Math.floor(step)) step.toInt() else 0, maxSteps = o.intOf("maxSteps")!!,
            jobId = o.strOf("jobId") ?: "", platform = o.strOf("platform") ?: "android", format = o.intOf("format"), coords = o.strOf("coords") ?: "pixels",
            log = o["log"]?.jsonArray?.map { it.jsonPrimitive.content } ?: emptyList(), lastOutput = o.strOf("lastOutput") ?: "", note = o.strOf("note") ?: "",
            userName = o.strOf("userName") ?: "", facts = o["facts"]?.jsonArray?.map { it.jsonPrimitive.content } ?: emptyList(), image = o.strOf("image") ?: "",
            imageSize = (o["imageSize"] as? kotlinx.serialization.json.JsonObject)?.let { ImageSize(it.intOf("width")!!, it.intOf("height")!!) },
        )
    }

    @Test fun everyUserTurnIsBuiltAsTheJavaScriptBuildsIt() {
        val cases = AgentCases.section("agentUser")
        assertTrue(cases.size >= 15)
        for (c in cases) {
            val want = c.getValue("expect").jsonObject
            val input = inputOf(c.getValue("input").jsonObject)
            val error = want["error"]?.jsonObject
            if (error != null) {
                try {
                    prompt.user(input)
                    fail("${c.strOf("name")}: should be refused")
                } catch (e: BuddyError) {
                    assertEquals(c.strOf("name"), error.strOf("code"), e.code)
                    assertEquals(c.strOf("name"), error.strOf("message"), e.message)
                }
            } else {
                val got = prompt.user(input)
                assertEquals(c.strOf("name"), want.strOf("user"), got.user)
                assertEquals(c.strOf("name"), want.strOf("image"), got.image)
                assertTrue(c.strOf("name"), prompt.system(input).contains("Android phone"))
            }
        }
    }

    @Test fun theSystemPromptComesWholeFromSharedJsonForPixelsAndForTheGrid() {
        val data = AgentCases.data
        val pixels = prompt.system(AgentInput("x", "", 1, 5, "job-12345678"))
        val grid = prompt.system(AgentInput("x", "", 1, 5, "job-12345678", coords = "grid"))
        assertEquals(data.systemPixels, pixels)
        assertEquals(data.systemGrid, grid)
        assertTrue(pixels != grid)
        assertTrue(pixels.contains("uses an Android phone"))
        for (type in data.abilities) assertTrue(type, Regex("(?m)^- $type: ").containsMatchIn(pixels))
        assertEquals(800, data.maxTokens)
        assertNull(prompt.user(AgentInput("x", "", 1, 5, "job-12345678")).image)
    }
}
