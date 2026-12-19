package com.akshatgg.buddy.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Whisper writing its own prompt back (shared/prompt-echo.js) on the phone: every case in prompt-echo-cases.json. */
class PromptEchoTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/prompt-echo-cases.json").readText()).jsonObject

    @Test fun thePromptIsTheServersPrompt() {
        assertEquals(root.getValue("prompt").jsonPrimitive.content, PromptEcho.PROMPT)
    }

    @Test fun everyCaseIsAnEchoOrNotAsTheJavaScriptSays() {
        val cases = root.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 30 && cases.any { it.getValue("answer").jsonPrimitive.content == "true" })
        for (c in cases) {
            val text = c.getValue("text").jsonPrimitive.content
            assertEquals(text, c.getValue("answer").jsonPrimitive.content.toBoolean(), PromptEcho.echoesPrompt(text))
        }
    }
}
