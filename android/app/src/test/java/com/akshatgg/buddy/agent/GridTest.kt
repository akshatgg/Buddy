package com.akshatgg.buddy.agent

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** shared/agent/grid.js on the phone, against agent-cases.json `grid`. */
class GridTest {
    private val grid = AgentCases.root.getValue("grid").jsonObject
    private fun sizeOf(o: kotlinx.serialization.json.JsonObject) = Size(o.getValue("width").jsonPrimitive.content.toDouble(), o.getValue("height").jsonPrimitive.content.toDouble())

    @Test fun everyActionIsCheckedAndMovedToPixelsAsTheJavaScriptDoesIt() {
        val size = sizeOf(grid.getValue("size").jsonObject)
        val list = (grid.getValue("actions") as JsonArray).map { it.jsonObject }
        assertTrue(list.size >= 15)
        for (c in list) {
            val action = actionOf(c.getValue("action").jsonObject)
            assertEquals(action.toString(), c.getValue("isGrid").jsonPrimitive.content == "true", Grid.isGridAction(action))
            assertEquals(action.toString(), c["error"].str(), Grid.gridError(action))
            assertEquals(action.toString(), c.getValue("pixels").jsonObject, Grid.gridToPixels(action, size).toJson())
        }
    }

    @Test fun everyPixelIsTurnedIntoAGridPointAsTheJavaScriptDoesIt() {
        val size = sizeOf(grid.getValue("size").jsonObject)
        for (c in (grid.getValue("pixelsToGrid") as JsonArray).map { it.jsonObject }) {
            val got = Grid.pixelsToGrid(c.getValue("x").jsonPrimitive.content.toDouble(), c.getValue("y").jsonPrimitive.content.toDouble(), size)
            assertEquals(c.toString(), c.intOf("x").let { c.getValue("grid").jsonObject.intOf("x") }, got.x)
            assertEquals(c.toString(), c.getValue("grid").jsonObject.intOf("y"), got.y)
        }
    }

    @Test fun aPictureOfAnotherSizeGetsItsOwnPixels() {
        val other = grid.getValue("otherSize").jsonObject
        assertEquals(other.getValue("pixels").jsonObject, Grid.gridToPixels(Action("click_at", x = 250, y = 750), sizeOf(other.getValue("size").jsonObject)).toJson())
        assertTrue(Grid.isGridAction(Action("swipe")) && !Grid.isGridAction(Action("click", id = "e1")) && !Grid.isGridAction(null))
        assertFalse(Grid.GRID_TYPES.contains("scroll"))
    }
}
