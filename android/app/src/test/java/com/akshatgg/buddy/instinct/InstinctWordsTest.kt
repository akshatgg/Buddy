package com.akshatgg.buddy.instinct

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** What Buddy says of Instinct's answers (src/main/instinct-messages.js) on the phone: every case in instinct-cases.json. */
class InstinctWordsTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/instinct-cases.json").readText()).jsonObject

    @Test fun underWayCasesMatchTheJavaScript() {
        val cases = root.getValue("underWay").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 30 && cases.any { it.getValue("expected").jsonPrimitive.content == "true" } && cases.any { it.getValue("expected").jsonPrimitive.content == "false" })
        val wrong = cases.filter { InstinctWords.looksUnderWay(it.getValue("text").jsonPrimitive.content) != it.getValue("expected").jsonPrimitive.content.toBoolean() }
            .map { it.getValue("text").toString() }
        assertTrue("${wrong.size} of ${cases.size} differ: $wrong", wrong.isEmpty())
    }

    @Test fun closingCasesMatchTheJavaScript() {
        val cases = root.getValue("closing").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 30 && cases.any { it.getValue("expected").jsonPrimitive.content == "true" } && cases.any { it.getValue("expected").jsonPrimitive.content == "false" })
        val wrong = cases.filter { InstinctWords.isClosing(it.getValue("text").jsonPrimitive.content) != it.getValue("expected").jsonPrimitive.content.toBoolean() }
            .map { it.getValue("text").toString() }
        assertTrue("${wrong.size} of ${cases.size} differ: $wrong", wrong.isEmpty())
    }

    @Test fun spokenCasesMatchTheJavaScript() {
        val cases = root.getValue("spoken").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 30 && cases.any { it.getValue("expected").jsonPrimitive.content.endsWith("The rest is in the chat.") })
        val wrong = ArrayList<String>()
        for (c in cases) {
            val text = c.getValue("text").jsonPrimitive.content
            val want = c.getValue("expected").jsonPrimitive.content
            val got = InstinctWords.spokenReply(text)
            if (want != got) wrong += "${text.take(80)}: want ${want.take(80)} (${want.length}), got ${got.take(80)} (${got.length})"
        }
        assertTrue("${wrong.size} of ${cases.size} differ:\n" + wrong.take(20).joinToString("\n"), wrong.isEmpty())
    }

    @Test fun anythingThatIsNotTextIsNotUnderWayAndSaysNothing() {
        assertFalse(InstinctWords.looksUnderWay(null))
        assertEquals("", InstinctWords.spokenReply(null))
    }

    @Test fun aLongAnswerIsCutAtASentenceOrASpaceAndTellsWhereTheRestIs() {
        val sentence = "This is a sentence of about forty chars. "
        val said = InstinctWords.spokenReply(sentence.repeat(15))
        assertTrue(said.length <= 430)
        assertTrue(said, said.endsWith("chars. The rest is in the chat."))
        assertEquals("a".repeat(400), InstinctWords.spokenReply("a".repeat(400)))
        assertEquals("a".repeat(399) + "… The rest is in the chat.", InstinctWords.spokenReply("a".repeat(401)))
    }

    @Test fun linksAreALinkAndTheirSentenceEndsStay() {
        assertEquals("Booked! See a link for details.", InstinctWords.spokenReply("Booked! See https://opentable.com/r/123 for details."))
        assertEquals("(see a link)", InstinctWords.spokenReply("(see https://x.example/f)"))
        assertEquals("a link is it", InstinctWords.spokenReply("https://en.wikipedia.org/wiki/Foo_(bar) is it"))
        assertEquals("Open a link now", InstinctWords.spokenReply("Open HTTPS://X.EXAMPLE now"))
        assertEquals("Done — table for 2", InstinctWords.spokenReply("**Done** —  table   for 2"))
    }

    @Test fun theFileLineSaysWhereTheFileIs() {
        assertEquals("Sent a picture or a file. It's in Telegram.", InstinctWords.fileLine("Telegram"))
    }

    @Test fun theFixedLinesAreTheMacsWordsWhereTheyAreTheSame() {
        assertEquals("What should I ask Instinct?", InstinctWords.WHAT)
        assertEquals("Send that to Instinct?", InstinctWords.CONFIRM)
        assertEquals("✅ Sent to Instinct", InstinctWords.SENT)
        assertEquals("✅ Instinct mode is on. What you type goes to Instinct.", InstinctWords.MODE_ON)
        assertEquals("✅ Instinct mode is off.", InstinctWords.MODE_OFF)
        assertEquals("I'm not sure it went. Check Messages.", InstinctWords.notSure("Messages"))
    }

    @Test fun aLineForTheBubbleHasInstinctsNameAndIsSaidAsInAChat() {
        val line = InstinctWords.aloneLine("Booked: https://x.com/t.")
        assertEquals("Instinct: Booked: https://x.com/t.", line)
        assertEquals("Instinct says: Booked: a link.", InstinctWords.spokenAlone(line))
    }
}
