package com.akshatgg.buddy.instinct

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** "Ask Instinct" words (shared/instinct-parse.js) on the phone: every case in instinct-cases.json, made from the JavaScript's own answers. */
class InstinctParseTest {
    private val root: JsonObject = Json.parseToJsonElement(File("src/test/resources/instinct-cases.json").readText()).jsonObject

    private fun JsonObject.textOrNull(): String? = getValue("text").let { if (it is JsonNull) null else it.jsonPrimitive.content }
    private fun JsonObject.names(): List<String> = getValue("names").jsonArray.map { it.jsonPrimitive.content }

    /**
     * The JVM's regex engine recurses once for each repeat of a group, so the 2000-character rows need more than a 1 MB
     * thread stack (parse answers null when it runs out). On a phone java.util.regex is ICU, which keeps its backtracking
     * on the heap, so the rows run here on a thread with room, as they would there.
     */
    private fun <T> roomy(block: () -> T): T {
        var out: Result<T>? = null
        val t = Thread(null, { out = runCatching(block) }, "roomy", 64L shl 20)
        t.start()
        t.join()
        return out!!.getOrThrow()
    }

    @Test fun everyParseCaseIsAnsweredAsTheJavaScriptAnswersIt() {
        assertEquals(InstinctParse.MAX_LENGTH, root.getValue("maxLength").jsonPrimitive.int)
        val cases = root.getValue("parse").jsonArray.map { it.jsonObject }
        assertTrue("${cases.size} cases", cases.size >= 60 && cases.any { it.textOrNull() == null })
        val wrong = ArrayList<String>()
        for (c in cases) {
            val want = c.getValue("expected").let { if (it is JsonNull) null else it.jsonObject.getValue("text").jsonPrimitive.content }
            val got = roomy { InstinctParse.parse(c.textOrNull(), c.names()) }
            if (want != got) wrong += "${c.getValue("text")} ${c.names()}: want ${want?.let { "\"$it\"" }}, got ${got?.let { "\"$it\"" }}"
        }
        assertTrue("${wrong.size} of ${cases.size} cases differ:\n" + wrong.take(40).joinToString("\n"), wrong.isEmpty())
    }

    @Test fun everyModeCaseIsAnsweredAsTheJavaScriptAnswersIt() {
        val cases = root.getValue("mode").jsonArray.map { it.jsonObject }
        assertTrue("${cases.size} cases", cases.size >= 60 && cases.any { it.getValue("expected").jsonPrimitive.content == "off" })
        val wrong = ArrayList<String>()
        for (c in cases) {
            val want = c.getValue("expected").let { if (it is JsonNull) null else it.jsonPrimitive.content }
            val got = roomy { InstinctParse.mode(c.textOrNull(), c.names())?.name?.lowercase() }
            if (want != got) wrong += "${c.getValue("text")} ${c.names()}: want $want, got $got"
        }
        assertTrue("${wrong.size} of ${cases.size} cases differ:\n" + wrong.take(40).joinToString("\n"), wrong.isEmpty())
    }

    @Test fun aLineBreakAtTheEndIsNotTheEndOfInput() {
        // JavaScript's "$" is the very end. Java's "$" also matches before a final line terminator, and \u0085 is one of
        // those terminators that JavaScript's trim() leaves in the text, so a "." before it is not followed by the end.
        assertEquals("", InstinctParse.parse("ask instinct.\n"))
        assertNull(InstinctParse.parse("ask instinct.\u0085"))
        assertNull(InstinctParse.parse("kal ka weather instinct se pucho\u0085"))
        assertEquals("Book a table", InstinctParse.parse("ask instinct to book a table"))
        assertEquals("", InstinctParse.parse("ask instinct\n"))
        assertEquals("Book a table$", InstinctParse.parse("Ask Instinct to book a table$"))
        assertNull(InstinctParse.mode("instinct mode\u0085"))
    }

    @Test fun aNonAsciiNameIsStrippedWhateverItsCase() {
        assertEquals("X", InstinctParse.parse("ZOË, ask instinct to x", listOf("Zoë")))
        assertEquals("X", InstinctParse.parse("zoë, ask instinct to x", listOf("ZOË")))
        assertEquals(InstinctMode.OFF, InstinctParse.mode("back to ZOË", listOf("Zoë")))
    }

    @Test fun aLetterOutsideAsciiIsNeverAnAsciiLetterAsJavaScriptHasIt() {
        // Java's UNICODE_CASE would make the Kelvin sign a "k" and the long s an "s"; JavaScript's flag does not.
        assertNull(InstinctParse.parse("Kim, ask instinct to x", listOf("Kim")))
        assertNull(InstinctParse.parse("ſam, ask instinct to x", listOf("Sam")))
        assertEquals("X", InstinctParse.parse("KIM, ask instinct to x", listOf("kim")))
    }

    @Test fun theBuddysNameAndHeyBuddyAreLeftOut() {
        assertEquals("Order milk", InstinctParse.parse("Hey Buddy, ask Instinct to order milk", listOf("Aarav")))
        assertEquals("Yes please", InstinctParse.parse("Aarav, tell Instinct yes please", listOf("Aarav")))
        assertEquals("Call mom", InstinctParse.parse("ok aarav ask instinct to call mom", listOf("Aarav")))
        assertEquals(InstinctMode.OFF, InstinctParse.mode("back to Aarav", listOf("Aarav")))
        assertNull(InstinctParse.mode("back to Aarav"))
    }

    @Test fun aNameWithRegexMarksIsOnlyItself() {
        assertEquals("Book", InstinctParse.parse("C++, ask instinct to book", listOf("C++")))
        assertEquals("Book", InstinctParse.parse("a|b, ask instinct to book", listOf("a|b")))
        assertNull(InstinctParse.parse("a, ask instinct to book", listOf("a|b")))
    }

    @Test fun capitalizeIsJavaScriptsCapitalize() {
        assertEquals("Book a table", InstinctParse.capitalize("book a table"))
        assertEquals("Book A Table", InstinctParse.capitalize("Book A Table"))
        assertEquals("3 tickets", InstinctParse.capitalize("3 tickets"))
        assertEquals("", InstinctParse.capitalize(""))
        assertEquals("SS", InstinctParse.capitalize("ß"))
    }

    @Test fun longRunsOfSeparatorsAreAnsweredAtOnceAndNeverCrash() {
        val started = System.nanoTime()
        InstinctParse.parse("ask instinct " + ",".repeat(1900) + " book")
        InstinctParse.parse("a, ".repeat(660) + "instinct se pucho")
        InstinctParse.mode("instinct mode on" + " .".repeat(900))
        assertTrue("took ${(System.nanoTime() - started) / 1_000_000} ms", (System.nanoTime() - started) / 1_000_000 < 2000)
    }

    @Test fun textThatIsNotTextIsNotARequest() {
        assertNull(InstinctParse.parse(null))
        assertNull(InstinctParse.mode(null))
        assertEquals(2000, ("ask instinct " + "x".repeat(1987)).length)
        assertTrue(InstinctParse.parse("ask instinct " + "x".repeat(1987)) != null)
        assertNull(InstinctParse.parse("ask instinct " + "x".repeat(1988)))
    }
}
