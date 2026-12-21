package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class InstinctInboxTest {
    private fun msg(text: String, at: Long, mine: Boolean = false) = PostMessage(text, at, mine)
    private fun post(vararg m: PostMessage, pkg: String = "com.google.android.apps.messaging", key: String = "k1") =
        InstinctPost(key, pkg, "Messages", "Instinct", false, emptyList(), m.toList())

    private val a = msg("one", 100)
    private val b = msg("two", 200)
    private val c = msg("three", 300)
    private val d = msg("four", 400)

    @Test fun aRepostedConversationGivesOnlyTheNewMessage() {
        val inbox = InstinctInbox()
        assertEquals(listOf(a, b, c), inbox.take(post(a, b, c), give = true, since = 0))
        assertEquals(listOf(d), inbox.take(post(a, b, c, d), give = true, since = 0))
    }

    @Test fun anUnchangedRepostGivesNothing() {
        val inbox = InstinctInbox()
        inbox.take(post(a, b), give = true, since = 0)
        assertTrue(inbox.take(post(a, b), give = true, since = 0).isEmpty())
        assertTrue("another notification key carries the same messages", inbox.take(post(a, b, key = "k2"), give = true, since = 0).isEmpty())
    }

    @Test fun theSameWordsAtAnotherTimeAreANewMessage() {
        val inbox = InstinctInbox()
        inbox.take(post(msg("yes", 100)), give = true, since = 0)
        assertEquals(listOf(msg("yes", 200)), inbox.take(post(msg("yes", 100), msg("yes", 200)), give = true, since = 0))
    }

    @Test fun messagesSeenWhileNotWatchingAreNeverGivenLater() {
        val inbox = InstinctInbox()
        assertTrue(inbox.take(post(a, b), give = false, since = 0).isEmpty())
        assertEquals(listOf(c), inbox.take(post(a, b, c), give = true, since = 0))
    }

    @Test fun historyOlderThanSinceIsTakenNotGiven() {
        val inbox = InstinctInbox()
        assertEquals(listOf(c, d), inbox.take(post(a, b, c, d), give = true, since = 300))
        assertTrue(inbox.take(post(a, b, c, d), give = true, since = 0).isEmpty())
    }

    @Test fun thePersonsOwnMessageIsGivenAsMine() {
        val inbox = InstinctInbox()
        val mine = msg("book a table", 150, mine = true)
        assertEquals(listOf(a, mine), inbox.take(post(a, mine), give = true, since = 0))
        assertTrue(inbox.take(post(a, msg("book a table", 150, mine = false)), give = true, since = 0).isNotEmpty())
    }

    @Test fun theOldestIdsAreForgottenPastMaxSeen() {
        val inbox = InstinctInbox(maxSeen = 3)
        inbox.take(post(a, b, c), give = true, since = 0)
        inbox.take(post(d), give = true, since = 0) // a is forgotten
        assertEquals(listOf(a), inbox.take(post(a), give = true, since = 0))
        assertEquals("c and d are still remembered", emptyList<PostMessage>(), inbox.take(post(c, d), give = true, since = 0))
    }

    @Test fun theSameTextFromTwoAppsIsTwoMessages() {
        val inbox = InstinctInbox()
        assertEquals(1, inbox.take(post(a, pkg = "com.google.android.apps.messaging"), give = true, since = 0).size)
        assertEquals(1, inbox.take(post(a, pkg = "org.telegram.messenger"), give = true, since = 0).size)
    }

    @Test fun clearForgetsEverything() {
        val inbox = InstinctInbox()
        inbox.take(post(a), give = true, since = 0)
        inbox.clear()
        assertEquals(listOf(a), inbox.take(post(a), give = true, since = 0))
    }
}
