package com.akshatgg.buddy.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class GesturePlanTest {
    private val w = 1080
    private val h = 2400
    private fun p(x: Float, y: Float) = ScreenPoint(x, y)

    @Test fun aTapIsOneFiftyMillisecondStrokeThatGoesNowhere() {
        val plan = GesturePaths.plan(GestureKind.TAP, p(100f, 200f), null, w, h)!!
        assertEquals(listOf(Stroke(p(100f, 200f), p(100f, 200f), 0, 50)), plan.strokes)
        assertEquals(50, plan.totalMs)
    }

    @Test fun aDoubleTapIsTwoTapsAHundredMillisecondsApart() {
        val plan = GesturePaths.plan(GestureKind.DOUBLE_TAP, p(5f, 5f), null, w, h)!!
        assertEquals(2, plan.strokes.size)
        assertEquals(0, plan.strokes[0].startMs)
        assertEquals(150, plan.strokes[1].startMs) // 50 ms tap, 100 ms gap
        assertEquals(50, plan.strokes[1].durationMs)
        assertEquals(200, plan.totalMs)
    }

    @Test fun aLongPressHoldsSixHundredMilliseconds() {
        val plan = GesturePaths.plan(GestureKind.LONG_PRESS, p(5f, 5f), null, w, h)!!
        assertEquals(600, plan.strokes.single().durationMs)
    }

    @Test fun aSwipeGoesFromOnePointToTheOtherInThreeHundredMilliseconds() {
        val plan = GesturePaths.plan(GestureKind.SWIPE, p(500f, 1800f), p(500f, 600f), w, h)!!
        assertEquals(Stroke(p(500f, 1800f), p(500f, 600f), 0, 300), plan.strokes.single())
    }

    @Test fun aSwipeWithNoEndOrThatGoesNowhereHasNoPlan() {
        assertNull(GesturePaths.plan(GestureKind.SWIPE, p(1f, 1f), null, w, h))
        assertNull(GesturePaths.plan(GestureKind.SWIPE, p(100f, 100f), p(103f, 102f), w, h))
    }

    @Test fun pointsOffTheScreenAreBroughtBackOnIt() {
        val plan = GesturePaths.plan(GestureKind.SWIPE, p(-30f, 5000f), p(2000f, -1f), w, h)!!
        assertEquals(p(0f, (h - 1).toFloat()), plan.strokes[0].from)
        assertEquals(p((w - 1).toFloat(), 0f), plan.strokes[0].to)
        assertEquals(p((w - 1).toFloat(), 0f), GesturePaths.plan(GestureKind.TAP, p(9999f, -4f), null, w, h)!!.strokes[0].from)
    }

    @Test fun scrollingDownMovesTheFingerUpAndStaysOffTheEdges() {
        val frame = PxRect(0, 100, 1000, 1100)
        val (from, to) = GesturePaths.scrollSwipe("down", frame)!!
        assertEquals(500f, from.x, 0.01f)
        assertEquals(800f, from.y, 0.01f) // 70% down the frame
        assertEquals(400f, to.y, 0.01f) // 30%
        val (upFrom, upTo) = GesturePaths.scrollSwipe("up", frame)!!
        assertEquals(400f, upFrom.y, 0.01f)
        assertEquals(800f, upTo.y, 0.01f)
    }

    @Test fun scrollingSidewaysMovesTheFingerSideways() {
        val frame = PxRect(0, 0, 1000, 1000)
        val (rFrom, rTo) = GesturePaths.scrollSwipe("right", frame)!!
        assertEquals(700f, rFrom.x, 0.01f)
        assertEquals(300f, rTo.x, 0.01f)
        assertEquals(500f, rFrom.y, 0.01f)
        val (lFrom, lTo) = GesturePaths.scrollSwipe("left", frame)!!
        assertEquals(300f, lFrom.x, 0.01f)
        assertEquals(700f, lTo.x, 0.01f)
    }

    @Test fun noDirectionOrNoFrameIsNoSwipe() {
        assertNull(GesturePaths.scrollSwipe("diagonal", PxRect(0, 0, 10, 10)))
        assertNull(GesturePaths.scrollSwipe("down", PxRect.NONE))
        assertNotNull(GesturePaths.scrollSwipe(" Down ", PxRect(0, 0, 10, 10)))
    }
}
