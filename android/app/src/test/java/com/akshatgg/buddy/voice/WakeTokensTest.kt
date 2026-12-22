package com.akshatgg.buddy.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The word pieces of a name (shared/wake-tokens.js) on the phone: every case in wake-tokens-cases.json, with the vocabulary the app ships. */
class WakeTokensTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/wake-tokens-cases.json").readText()).jsonObject
    private val vocab = WakeVocab.parse(File("src/main/assets/wake-vocab.json").readText())

    private fun cases(name: String) = root.getValue(name).jsonArray.map { it.jsonObject }
    private fun JsonObject.str(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.strOrNull(key: String) = getValue(key).takeIf { it !is JsonNull }?.jsonPrimitive?.contentOrNull
    private fun tune(o: JsonObject?) = if (o == null) KeywordTune() else KeywordTune(o["boost"]?.jsonPrimitive?.doubleOrNull, o["threshold"]?.jsonPrimitive?.doubleOrNull)

    @Test fun everyPhraseSplitsIntoTheSamePiecesAsTheJavaScript() {
        assertTrue(cases("pieces").size >= 370)
        for (c in cases("pieces")) {
            val want = c.getValue("pieces").takeIf { it !is JsonNull }?.jsonArray?.map { it.jsonPrimitive.content }
            assertEquals(c.str("text"), want, WakeTokens.piecesOf(c.str("text"), vocab))
        }
    }

    @Test fun everyKeywordLineIsTheSame() {
        for (c in cases("lines")) {
            assertEquals("${c.str("phrase")} ${c.getValue("tune")}", c.strOrNull("line"), WakeTokens.keywordLine(c.str("phrase"), vocab, tune(c.getValue("tune").jsonObject)))
        }
    }

    @Test fun everyKeywordsTextIsTheSame() {
        for (c in cases("texts")) {
            val phrases = c.getValue("phrases").jsonArray.map { it.jsonPrimitive.content }
            val tunes = c.getValue("tune").takeIf { it !is JsonNull }?.jsonObject
            val one = tunes?.get("one")?.jsonObject?.let { tune(it) }
            val many = tunes?.get("many")?.jsonObject?.let { tune(it) }
            val got = WakeTokens.keywordsText(phrases, vocab, one, many)
            assertEquals("$phrases $tunes", c.str("text"), got.text)
            assertEquals("$phrases $tunes", c.getValue("kept").jsonArray.map { it.jsonPrimitive.content }, got.kept)
        }
    }

    @Test fun everyLabelIsTheSame() {
        for (c in cases("labels")) assertEquals(c.str("phrase"), c.str("label"), WakeTokens.labelOf(c.str("phrase")))
    }

    @Test fun theBuddyKeywordsAreWhatTheSpotterReads() {
        assertEquals("▁HE Y ▁BU D D Y @hey_buddy", WakeTokens.keywordLine("hey buddy", vocab))
        assertNull(WakeTokens.keywordLine("hey ☃", vocab))
        assertNull(WakeTokens.piecesOf("   ", vocab))
    }

    @Test fun aNameCanBeHeardWhenItsLettersAreInTheVocabulary() {
        assertTrue(WakeTokens.nameHeard("Rahul", vocab))
        assertTrue(WakeTokens.nameHeard("Zoë María", vocab))
        assertTrue(!WakeTokens.nameHeard("Buddy", vocab)) // Buddy is always heard: no second phrase
        assertTrue(!WakeTokens.nameHeard("", vocab))
    }
}
