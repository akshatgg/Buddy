package com.akshatgg.buddy.quick

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.long
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The instant-command parser (shared/quick-parse.js) on the phone: every case in quick-cases.json. */
class QuickParseTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/quick-cases.json").readText()).jsonObject

    /** A command as the JavaScript writes it, so each case compares the whole thing (the keys too: `play` is absent for Google). */
    private fun Quick.json(): JsonObject = buildJsonObject {
        when (this@json) {
            is Quick.Open -> { put("kind", "open"); put("target", target); if (orPlay) put("orPlay", true); browser?.let { put("browser", it) } }
            is Quick.Quit -> { put("kind", "quit"); put("target", target) }
            is Quick.Search -> {
                put("kind", "search"); put("where", where); put("query", query)
                play?.let { put("play", it) }
                browser?.let { put("browser", it) }
            }
            is Quick.Volume -> { put("kind", "volume"); put("change", change); level?.let { put("level", it) } }
            is Quick.Media -> { put("kind", "media"); put("change", change) }
            is Quick.Again -> { put("kind", "again"); put("half", half) }
            is Quick.Now -> { put("kind", "now"); put("what", what) }
            is Quick.Ui.Keys -> {
                put("kind", "ui"); put("act", "keys"); put("combo", combo)
                if (browser) put("browser", true)
                if (pressed) put("pressed", true)
                if (refused) put("refused", true)
            }
            is Quick.Ui.Scroll -> { put("kind", "ui"); put("act", "scroll"); put("dir", dir); put("amount", amount) }
            is Quick.Ui.Find -> { put("kind", "ui"); put("act", "find"); put("query", query); put("browser", true) }
            is Quick.Ui.Click -> { put("kind", "ui"); put("act", "click"); put("button", button); put("count", count) }
            is Quick.Ui.Type -> { put("kind", "ui"); put("act", "type"); put("text", text) }
        }
    }

    @Test fun everyCaseIsParsedAsTheJavaScriptParsesIt() {
        val cases = root.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 600)
        val wrong = ArrayList<String>()
        for (c in cases) {
            val text = c.getValue("text").jsonPrimitive.content
            val names = c.getValue("names").jsonArray.map { it.jsonPrimitive.content }
            val want: JsonElement = c.getValue("expected")
            val got: JsonElement = QuickParse.parse(text, names)?.json() ?: JsonNull
            if (want != got) wrong += "[${c.getValue("family").jsonPrimitive.content}] \"$text\" $names: want $want, got $got"
        }
        assertTrue("${wrong.size} of ${cases.size} cases differ:\n" + wrong.take(40).joinToString("\n"), wrong.isEmpty())
    }

    @Test fun everyChainIsSplitAsTheJavaScriptSplitsIt() {
        val chains = root.getValue("chains").jsonArray.map { it.jsonObject }
        assertTrue(chains.size >= 30 && chains.any { it.getValue("expected") is JsonNull })
        val wrong = ArrayList<String>()
        for (c in chains) {
            val text = c.getValue("text").jsonPrimitive.content
            val names = c.getValue("names").jsonArray.map { it.jsonPrimitive.content }
            val want: JsonElement = c.getValue("expected")
            val got: JsonElement = QuickParse.parseCommands(text, names)?.let { list -> JsonArray(list.map { it.json() }) } ?: JsonNull
            if (want != got) wrong += "\"$text\" $names: want $want, got $got"
        }
        assertTrue("${wrong.size} of ${chains.size} chains differ:\n" + wrong.take(40).joinToString("\n"), wrong.isEmpty())
        assertEquals(root.getValue("maxChain").jsonPrimitive.int, QuickParse.MAX_CHAIN)
        assertEquals(root.getValue("againMs").jsonPrimitive.long, QuickParse.AGAIN_MS)
    }

    @Test fun theSitesAreTheJavaScriptsSites() {
        val sites = root.getValue("sites").jsonObject
        assertEquals(sites.keys, QuickParse.SITES.keys)
        for ((key, v) in sites) {
            val site = QuickParse.SITES.getValue(key)
            val o = v.jsonObject
            assertEquals(key, o.getValue("name").jsonPrimitive.content, site.name)
            assertEquals(key, o.getValue("url").jsonPrimitive.content, site.url)
            assertEquals(key, o["app"]?.jsonPrimitive?.content, site.app)
        }
    }

    @Test fun theKeysAndTheChainRulesAreTheJavaScriptsToo() {
        val keys = root.getValue("keys").jsonObject
        assertEquals(keys.getValue("names").jsonArray.map { it.jsonPrimitive.content }, QuickParse.KEY_NAMES)
        assertEquals(keys.getValue("modifiers").jsonArray.map { it.jsonPrimitive.content }, QuickParse.KEY_MODIFIERS)
        assertEquals(root.getValue("multiSplit").jsonObject.getValue("source").jsonPrimitive.content, QuickParse.MULTI_SPLIT_SOURCE)
        assertEquals(root.getValue("notInAChain").jsonArray.map { it.jsonPrimitive.content }.toSet(), QuickParse.NOT_IN_A_CHAIN)
        assertTrue(QuickParse.inAChain(Quick.Open("x")) && !QuickParse.inAChain(Quick.Again(false)) && !QuickParse.inAChain(Quick.Now("time")) && !QuickParse.inAChain(Quick.Ui.Scroll("up", 1)))
    }

    @Test fun siteForKnowsNamesAndDomains() {
        assertEquals("Instagram", QuickParse.siteFor(" Insta ")?.name)
        assertEquals("https://example.com", QuickParse.siteFor("example dot com")?.url)
        assertEquals("https://github.com", QuickParse.siteFor("github.com")?.url)
        assertNull(QuickParse.siteFor("kesariya"))
        assertNull(QuickParse.siteFor(""))
    }

    @Test fun searchUrlEncodesLikeEncodeURIComponent() {
        assertEquals("https://www.youtube.com/results?search_query=arijit%20singh%20%26%20co", QuickParse.searchUrl("youtube", "arijit singh & co"))
        assertEquals("https://open.spotify.com/search/kesariya%20(brahmastra)!", QuickParse.searchUrl("spotify", "kesariya (brahmastra)!"))
        assertEquals("https://www.google.com/search?q=weather%20in%20delhi", QuickParse.searchUrl("google", "weather in delhi"))
        assertEquals("https://www.google.com/search?q=%E0%A4%97%E0%A4%BE%E0%A4%A8%E0%A4%BE", QuickParse.searchUrl("google", "गाना"))
    }

    @Test fun mummyKoPhoneLagaoIsNotMusic() {
        assertNull("it goes to the AI and its call card", QuickParse.parse("mummy ko phone lagao"))
        assertNull(QuickParse.parse("Mummy ko phone lagao"))
        assertNull(QuickParse.parse("papa ko call lagao"))
        assertNull(QuickParse.parse("alarm lagao"))
    }
}
