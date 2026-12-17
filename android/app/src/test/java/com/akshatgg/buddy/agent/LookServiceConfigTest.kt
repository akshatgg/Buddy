package com.akshatgg.buddy.agent

import android.view.accessibility.AccessibilityEvent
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

    @Test fun itHearsOnlyTheTypingHelpsEventsAllTheTimeAndTheJobsOnlyWhileAJobRuns() {
        val types = attr("accessibilityEventTypes")!!.split('|').toSet()
        // always: the text box events, and the window events the head and Fix where I type need
        assertEquals(
            setOf("typeViewFocused", "typeViewTextChanged", "typeViewTextSelectionChanged", "typeWindowStateChanged", "typeWindowContentChanged"),
            types,
        )
        // the clicks, long clicks, scrolls and window changes of every app are asked for by the service only while a job runs (JobEvents)
        for (job in listOf("typeViewClicked", "typeViewLongClicked", "typeViewScrolled", "typeWindowsChanged")) assertFalse(job, job in types)
    }

    @Test fun theJobsEventsAreAddedForAJobAndTakenAwayAfterWithoutTouchingTheOthers() {
        val base = JobEvents.fromNames(attr("accessibilityEventTypes")!!.split('|'))
        val during = JobEvents.during(base)
        assertTrue(during and AccessibilityEvent.TYPE_VIEW_CLICKED != 0)
        assertTrue(during and AccessibilityEvent.TYPE_VIEW_LONG_CLICKED != 0)
        assertTrue(during and AccessibilityEvent.TYPE_VIEW_SCROLLED != 0)
        assertTrue(during and AccessibilityEvent.TYPE_WINDOWS_CHANGED != 0)
        assertEquals(base, JobEvents.after(during))
        assertEquals(during, JobEvents.during(during)) // twice is the same
        assertTrue(base and AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED != 0) // the typing help's own are never taken away
    }

    private fun description(): String =
        Regex("""<string name="look_service_description">(.*?)</string>""", RegexOption.DOT_MATCHES_ALL)
            .find(strings)!!.groupValues[1]

    @Test fun theDisclosureSaysPlainlyWhatTheAgentCanDo() {
        val text = description()
        for (words in listOf(
            "reads the screen", "takes screenshots", "taps, swipes and types in your apps", "Use my phone for me",
            "Nothing is read or sent unless you ask", "asks before sending, paying, deleting or changing settings",
            "before every tap in the banking and payment apps it knows", "never types into a password box",
            "password manager apps it knows", "stop it any time", "cleared when the job ends", "nothing is kept",
        )) {
            assertTrue("the disclosure says: $words", text.contains(words))
        }
    }

    @Test fun theDisclosureDoesNotPromiseWhatIsNotTrue() {
        val text = description()
        assertFalse("it cannot know every app", text.contains("always asks"))
        assertFalse(text.contains("never opens"))
    }

    @Test fun theServiceIsNamedForWhatItDoesNotJustTyping() {
        assertTrue(strings.contains("<string name=\"look_service_label\">Buddy can see and use your phone</string>"))
        assertFalse(strings.contains("type for you"))
    }

    @Test fun theDisclosureStillCoversTheTypingHelp() {
        val text = description()
        assertTrue(text.contains("see where the box you are typing in is"))
        assertTrue(text.contains("@buddy"))
        assertFalse("it must not claim to be an accessibility tool for disabled people", text.contains("disabilit"))
    }
}
