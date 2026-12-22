package com.akshatgg.buddy.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** shared/tts-chunks.js on the phone: every text in tts-cases.json is made speakable and cut exactly as the JavaScript does. */
class TtsChunksTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/tts-cases.json").readText()).jsonObject

    @Test fun theLimitsAreTheJavaScriptOnes() {
        assertEquals(root.getValue("firstMaxWords").jsonPrimitive.content.toInt(), TtsChunks.FIRST_MAX_WORDS)
    }

    @Test fun everyTextIsSpeakableAndCutAsTheJavaScriptDoes() {
        val cases = root.getValue("cases").jsonArray
        assertTrue(cases.size >= 40)
        for (c in cases) {
            val text = c.jsonObject.getValue("text").jsonPrimitive.content
            assertEquals("speakable: $text", c.jsonObject.getValue("speakable").jsonPrimitive.content, TtsChunks.speakable(text))
            assertEquals("chunks: $text", c.jsonObject.getValue("chunks").jsonArray.map { it.jsonPrimitive.content }, TtsChunks.chunkText(text))
        }
    }

    @Test fun nothingAndANumberAreHandledAsTheJavaScriptDoes() {
        // null and undefined say nothing; 42 is spoken as "42" (the Kotlin side only ever holds a string or null).
        assertEquals("", TtsChunks.speakable(null))
        assertEquals(emptyList<String>(), TtsChunks.chunkText(null))
        assertEquals("42", TtsChunks.speakable("42"))
        val others = root.getValue("others").jsonArray.associate { it.jsonObject.getValue("kind").jsonPrimitive.content to it.jsonObject }
        assertEquals("", others.getValue("null").getValue("speakable").jsonPrimitive.content)
        assertEquals("", others.getValue("undefined").getValue("speakable").jsonPrimitive.content)
        assertEquals("42", others.getValue("42").getValue("speakable").jsonPrimitive.content)
    }

    @Test fun theFirstChunkIsShortSoTheFirstSoundComesSoon() {
        val chunks = TtsChunks.chunkText("Because you asked me earlier today, I looked at the weather for tomorrow in Pune and it will rain.")
        assertEquals("Because you asked me earlier today,", chunks[0])
        assertTrue(TtsChunks.chunkText("one two three four five six seven eight nine ten eleven twelve.")[0].split(" ").size <= TtsChunks.FIRST_MAX_WORDS)
    }
}
