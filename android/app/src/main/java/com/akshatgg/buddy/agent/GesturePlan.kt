package com.akshatgg.buddy.agent

import kotlin.math.max
import kotlin.math.min

/** One finger's path: from `from` to `to` (the same point for a tap), starting `startMs` after the gesture begins. */
data class Stroke(val from: ScreenPoint, val to: ScreenPoint, val startMs: Long, val durationMs: Long)

/** What `dispatchGesture` is asked for: one or more strokes. The Android path objects are made from it in ServiceHands. */
data class GesturePlan(val strokes: List<Stroke>) {
    val totalMs: Long get() = strokes.maxOfOrNull { it.startMs + it.durationMs } ?: 0L
}

/** How a tap, a double tap, a long press and a swipe are drawn, and where a scroll's swipe goes. Pure. */
object GesturePaths {
    const val TAP_MS = 50L
    const val DOUBLE_TAP_GAP_MS = 100L
    const val LONG_PRESS_MS = 600L
    const val SWIPE_MS = 300L

    /** A swipe shorter than this (pixels) is not one. */
    const val MIN_SWIPE_PX = 8f

    /**
     * The strokes for `kind` at `from` (and `to`, for a swipe), kept inside a screen of `screenW` x `screenH`. A swipe
     * with no `to`, or one that goes nowhere, has no plan (null).
     */
    fun plan(kind: GestureKind, from: ScreenPoint, to: ScreenPoint?, screenW: Int, screenH: Int): GesturePlan? {
        val a = clamp(from, screenW, screenH)
        return when (kind) {
            GestureKind.TAP -> GesturePlan(listOf(Stroke(a, a, 0, TAP_MS)))
            GestureKind.DOUBLE_TAP -> GesturePlan(
                listOf(Stroke(a, a, 0, TAP_MS), Stroke(a, a, TAP_MS + DOUBLE_TAP_GAP_MS, TAP_MS)),
            )
            GestureKind.LONG_PRESS -> GesturePlan(listOf(Stroke(a, a, 0, LONG_PRESS_MS)))
            GestureKind.SWIPE -> {
                val b = clamp(to ?: return null, screenW, screenH)
                if (distance(a, b) < MIN_SWIPE_PX) null else GesturePlan(listOf(Stroke(a, b, 0, SWIPE_MS)))
            }
        }
    }

    /**
     * The swipe that scrolls `dir` (up, down, left, right) in `frame`, the way a finger does: scrolling down moves the
     * finger up. Starts and ends at 70% and 30% of the frame, so that it stays off the edges (the back gesture).
     */
    fun scrollSwipe(dir: String, frame: PxRect): Pair<ScreenPoint, ScreenPoint>? {
        if (frame.isEmpty) return null
        val cx = frame.centerX.toFloat()
        val cy = frame.centerY.toFloat()
        val near = 0.3f
        val far = 0.7f
        fun x(k: Float) = frame.left + frame.width * k
        fun y(k: Float) = frame.top + frame.height * k
        return when (dir.trim().lowercase()) {
            "down" -> ScreenPoint(cx, y(far)) to ScreenPoint(cx, y(near))
            "up" -> ScreenPoint(cx, y(near)) to ScreenPoint(cx, y(far))
            "right" -> ScreenPoint(x(far), cy) to ScreenPoint(x(near), cy)
            "left" -> ScreenPoint(x(near), cy) to ScreenPoint(x(far), cy)
            else -> null
        }
    }

    fun clamp(p: ScreenPoint, screenW: Int, screenH: Int) = ScreenPoint(
        min(max(p.x, 0f), max(screenW - 1, 0).toFloat()),
        min(max(p.y, 0f), max(screenH - 1, 0).toFloat()),
    )

    private fun distance(a: ScreenPoint, b: ScreenPoint): Float {
        val dx = a.x - b.x
        val dy = a.y - b.y
        return kotlin.math.sqrt(dx * dx + dy * dy)
    }
}
