package com.akshatgg.buddy.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * look_service.xml and its disclosure are what Android and the person see before the agent's hands are allowed: they must
 * say what the service can do (and not claim it is an accessibility tool). Read from the files, as they ship.
 */
class LookServiceConfigTest {
    private val xml = File("src/main/res/xml/look_service.xml").readText()
    private val strings = File("src/main/res/values/strings.xml").readText()

    private fun attr(name: String) = Regex("""android:$name="([^"]*)"""").find(xml)?.groupValues?.get(1)

    @Test fun theServiceCanReadGesturesAndScreenshots() {
        assertEquals("true", attr("canRetrieveWindowContent"))
        assertEquals("true", attr("canPerformGestures"))
        assertEquals("true", attr("canTakeScreenshot"))
    }

    @Test fun itIsStillNotAnAccessibilityTool() {
        assertEquals("false", attr("isAccessibilityTool"))
    }

    @Test fun itSeesMoreThanOneWindowAndKnowsViewIds() {
        val flags = attr("accessibilityFlags")!!.split('|')
        assertTrue("flagRetrieveInteractiveWindows" in flags)
        assertTrue("flagReportViewIds" in flags)
    }

    @Test fun itHearsWhatSettlingAndTheTookOverGuessNeed() {
        val types = attr("accessibilityEventTypes")!!.split('|').toSet()
        val need = setOf(
            "typeViewFocused", "typeViewTextChanged", "typeViewTextSelectionChanged", "typeWindowStateChanged",
            "typeWindowContentChanged", "typeViewClicked", "typeViewLongClicked", "typeViewScrolled", "typeWindowsChanged",
        )
        assertEquals(need, types)
    }

    private fun description(): String =
        Regex("""<string name="look_service_description">(.*?)</string>""", RegexOption.DOT_MATCHES_ALL)
            .find(strings)!!.groupValues[1]

    @Test fun theDisclosureSaysPlainlyWhatTheAgentCanDo() {
        val text = description()
        for (words in listOf(
            "reads the screen", "takes screenshots", "taps, swipes and types in your apps", "Use my phone for me",
            "Nothing is read or sent unless you ask", "asks before sending, paying, deleting or changing settings",
            "never types passwords or opens password apps", "nothing is kept",
        )) {
            assertTrue("the disclosure says: $words", text.contains(words))
        }
    }

    @Test fun theDisclosureStillCoversTheTypingHelp() {
        val text = description()
        assertTrue(text.contains("see where the box you are typing in is"))
        assertTrue(text.contains("@buddy"))
        assertFalse("it must not claim to be an accessibility tool for disabled people", text.contains("disabilit"))
    }
}
