package com.akshatgg.buddy.agent

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** The size of a picture in pixels. */
data class Size(val width: Double, val height: Double)

/** JavaScript's Math.round: halves go up. */
internal fun jsRound(v: Double): Double = floor(v + 0.5)

/**
 * The 0-1000 grid some AIs (Gemini) click on, a port of shared/agent/grid.js (checked against agent-cases.json `grid`): x from 0
 * (left) to 1000 (right), y from 0 (top) to 1000 (bottom), over the picture. The loop turns every point of a step into the
 * picture's pixels before the risk check, the stale check or the hands see it.
 */
object Grid {
    const val GRID = 1000
    val GRID_TYPES = listOf("click_at", "drag", "zoom", "swipe")

    fun isGridAction(action: Action?): Boolean = action != null && action.type in GRID_TYPES

    private fun onGrid(n: Int?) = n != null && n in 0..GRID
    private fun why(type: String) = "$type: points must be on the 0-1000 grid."
    private fun onGrid(p: Point?) = p != null && onGrid(p.x) && onGrid(p.y)

    /** Why a step's numbers are not on the grid, or null. Values outside 0-1000 are a bad reply. */
    fun gridError(action: Action): String? = when (action.type) {
        "click_at" -> if (onGrid(action.x) && onGrid(action.y)) null else why("click_at")
        "drag", "swipe" -> if (onGrid(action.from) && onGrid(action.to)) null else why(action.type)
        "zoom" -> {
            val x = action.x
            val y = action.y
            val w = action.w
            val h = action.h
            val ok = onGrid(x) && onGrid(y) && w != null && h != null && w > 0 && h > 0 && onGrid(x!! + w) && onGrid(y!! + h)
            if (ok) null else why("zoom")
        }
        else -> null
    }

    private fun toPx(value: Int, size: Double): Int = min(size - 1, max(0.0, jsRound(value * size / GRID))).toInt()
    private fun point(x: Int, y: Int, size: Size) = Point(toPx(x, size.width), toPx(y, size.height))

    /** The step with its grid numbers turned into pixels of a picture. Other steps come back as they are. */
    fun gridToPixels(action: Action, size: Size): Action = when (action.type) {
        "click_at" -> point(action.x ?: 0, action.y ?: 0, size).let { action.copy(x = it.x, y = it.y) }
        "drag", "swipe" -> {
            val from = action.from ?: return action
            val to = action.to ?: return action
            action.copy(from = point(from.x, from.y, size), to = point(to.x, to.y, size))
        }
        "zoom" -> {
            val at = point(action.x ?: 0, action.y ?: 0, size)
            action.copy(
                x = at.x, y = at.y,
                w = max(1.0, min(size.width - at.x, jsRound((action.w ?: 0) * size.width / GRID))).toInt(),
                h = max(1.0, min(size.height - at.y, jsRound((action.h ?: 0) * size.height / GRID))).toInt(),
            )
        }
        else -> action
    }

    /** A pixel of the picture as a grid point, for the screen list of a grid AI. */
    fun pixelsToGrid(x: Double, y: Double, size: Size): Point {
        fun to(v: Double, edge: Double) = min(GRID.toDouble(), max(0.0, jsRound(v / edge * GRID))).toInt()
        return Point(to(x, size.width), to(y, size.height))
    }
}
