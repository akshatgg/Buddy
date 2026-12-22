package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Test

class TimedValueTest {
    @Test fun aValueIsLookedUpOnceInAFewSecondsAndThenAgain() {
        var clock = 1_000L
        var calls = 0
        val value = TimedValue(5_000L, now = { clock }) { calls++; "pkg$calls" }
        assertEquals("pkg1", value.get())
        clock += 4_999
        assertEquals("pkg1", value.get())
        assertEquals(1, calls)
        clock += 2
        assertEquals("pkg2", value.get())
        assertEquals(2, calls)
    }

    @Test fun noAnswerIsKeptToo() {
        var calls = 0
        val value = TimedValue<String?>(5_000L, now = { 0L }) { calls++; null }
        value.get(); value.get()
        assertEquals(1, calls)
    }
}
