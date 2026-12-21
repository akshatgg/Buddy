package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReplyPickTest {
    private fun option(freeForm: Boolean = true, semantic: Boolean = false, mutable: Boolean = true) = ReplyOption(freeForm, semantic, mutable)

    @Test fun theMarkedReplyWinsOverAnotherFreeFormOne() {
        assertEquals(1, ReplyPick.pick(listOf(option(), option(semantic = true), option(semantic = true))))
        assertEquals(0, ReplyPick.pick(listOf(option(), option())))
    }

    @Test fun anImmutableReplyIsNeverPicked() {
        assertNull(ReplyPick.pick(listOf(option(mutable = false, semantic = true))))
        assertEquals(1, ReplyPick.pick(listOf(option(mutable = false, semantic = true), option())))
    }

    @Test fun choicesOnlyIsNotAReply() {
        assertNull(ReplyPick.pick(listOf(option(freeForm = false, semantic = true))))
        assertEquals(1, ReplyPick.pick(listOf(option(freeForm = false), option())))
    }

    @Test fun noActionsNoReply() {
        assertNull(ReplyPick.pick(emptyList()))
    }
}
