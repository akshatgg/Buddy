package com.akshatgg.buddy.bubble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Where Instinct's logo sits on the head's view, and when it turns (the drawing itself is checked on a phone). */
class InstinctBadgeTest {
    @Test fun theBadgeSitsInTheCornerAwayFromTheEdge() {
        val onRight = InstinctBadge.box(400, 400, headOnRight = true)
        assertEquals("the head is on the right edge: the badge is top left", BadgeBox(16f, 16f, 104f), onRight)
        val onLeft = InstinctBadge.box(400, 400, headOnRight = false)
        assertEquals("the head is on the left edge: the badge is top right", BadgeBox(280f, 16f, 104f), onLeft)
    }

    @Test fun itIsAQuarterOfTheWidthInsideTheView() {
        for (size in listOf(44, 56, 72)) for (density in listOf(2f, 2.75f, 3.5f)) {
            val w = (size * 1.5f * density).toInt() // the window is bigger than the head
            for (right in listOf(true, false)) {
                val b = InstinctBadge.box(w, w, right)
                assertEquals(0.26f * w, b.size, 0.001f)
                assertTrue("inside the view", b.left >= 0f && b.top >= 0f && b.left + b.size <= w && b.top + b.size <= w)
            }
        }
    }

    @Test fun aViewTooFlatForItNeverHasTheBadgeOutside() {
        val b = InstinctBadge.box(400, 60, true)
        assertTrue(b.top + b.size <= 60f && b.size > 0f)
        assertEquals(BadgeBox(0f, 0f, 0f), InstinctBadge.box(0, 0, true))
    }

    @Test fun itTurnsOnlyWhileWorkingShownAndAnimationsOn() {
        assertTrue(InstinctBadge.turns(working = true, shown = true, animatorsOn = true))
        assertFalse(InstinctBadge.turns(working = false, shown = true, animatorsOn = true))
        assertFalse("the screen is off, or the head is hidden", InstinctBadge.turns(working = true, shown = false, animatorsOn = true))
        assertFalse("Remove animations is on: it sits still", InstinctBadge.turns(working = true, shown = true, animatorsOn = false))
    }

    @Test fun theLogoIsTheMacsOwnFile() {
        val android = File("src/main/res/drawable-nodpi/instinct_logo.png").readBytes()
        val mac = File("../../src/renderer/common/instinct-logo.png").readBytes()
        assertTrue("it is the same picture as the Mac's", android.contentEquals(mac))
    }
}
