package com.akshatgg.buddy.ai

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime

/** shared/question-rules.js on the phone: every text in question-cases.json, as the JavaScript answers it. */
class QuestionRulesTest {
    @Test fun everyTextIsJudgedAsTheJavaScriptJudgesIt() {
        val cases = Json.parseToJsonElement(File("src/test/resources/question-cases.json").readText()).jsonObject.getValue("cases").jsonArray
        val wrong = ArrayList<String>()
        for (c in cases.map { it.jsonObject }) {
            val text = c.getValue("text").let { if (it is JsonNull) null else it.jsonPrimitive.content }
            val want = c.getValue("plain").jsonPrimitive.boolean
            if (QuestionRules.isPlainQuestion(text) != want) wrong += "\"$text\": want $want"
        }
        assertTrue("${wrong.size} of ${cases.size} differ:\n" + wrong.joinToString("\n"), wrong.isEmpty())
        assertTrue(cases.size >= 100)
    }

    @Test fun theDateAndTimeLineIsTheMacsWording() {
        assertEquals("Saturday 19 December 2026 at 16:35", QuestionRules.nowLine(ZonedDateTime.of(2026, 12, 19, 16, 35, 0, 0, ZoneId.of("Asia/Kolkata"))))
    }
}
