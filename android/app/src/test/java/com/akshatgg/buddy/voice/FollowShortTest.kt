package com.akshatgg.buddy.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** What a follow-up of little voice may say (shared/follow-short.js shortFollowAllowed): every case in follow-short-cases.json. */
class FollowShortTest {
    private val cases = Json.parseToJsonElement(File("src/test/resources/follow-short-cases.json").readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }

    @Test fun everyCaseIsAllowedOrDroppedAsTheJavaScriptSays() {
        assertTrue(cases.size >= 60)
        for (c in cases) {
            val names = c.getValue("names").jsonArray.map { it.jsonPrimitive.content }
            assertEquals(c.toString(), c.getValue("allowed").jsonPrimitive.boolean, FollowShort.allowed(c.getValue("words").jsonPrimitive.content, names))
        }
    }

    @Test fun theWordsTheCallerNamed() {
        for (said in listOf("thanks", "pause", "next", "mute", "louder")) assertTrue(said, FollowShort.allowed(said, listOf("Max")))
        for (said in listOf("yeah", "what", "hmm", "you")) assertTrue(said, !FollowShort.allowed(said, listOf("Max")))
        assertTrue(!FollowShort.allowed(null))
    }
}
