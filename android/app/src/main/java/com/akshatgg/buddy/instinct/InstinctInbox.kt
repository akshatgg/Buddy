package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.ai.JS_SPACES
import com.akshatgg.buddy.voice.JsText
import java.security.MessageDigest

/**
 * Which messages of a conversation notification are new. A messaging app re-posts the whole recent conversation for each
 * new message, and again unchanged when a reply is added or a sound is turned off, so a message is taken once, by what it
 * is (its app, its time, who sent it, its words), never by the notification that carried it. In memory only, and only a
 * fingerprint of each message (the first 64 bits of its SHA-256) is kept, never its words; only the newest `maxSeen` are remembered.
 */
class InstinctInbox(private val maxSeen: Int = 300) {
    private val seen = LinkedHashSet<Long>() // fingerprints of the messages taken, never their words

    /**
     * The messages of `post` not taken before, in its order; all of them are remembered as taken, and given back only
     * when `give` and not older than `since`.
     */
    @Synchronized
    fun take(post: InstinctPost, give: Boolean, since: Long): List<PostMessage> {
        val out = ArrayList<PostMessage>()
        for (m in post.messages) { // the app's own order: oldest first
            if (!seen.add(fingerprint(idOf(post.pkg, m)))) continue
            if (give && m.at >= since) out += m
        }
        val over = seen.size - maxSeen
        if (over > 0) seen.iterator().let { at -> repeat(over) { at.next(); at.remove() } }
        return out
    }

    @Synchronized
    fun clear() = seen.clear()

    companion object {
        /** A message by what it is, wherever it was carried: its app, its time, who sent it, its words. */
        internal fun idOf(pkg: String, m: PostMessage) = "$pkg\u0000${m.at}\u0000${if (m.mine) 1 else 0}\u0000${m.text}"

        /** The first 64 bits of the SHA-256 of an id: two different messages share one in about one in 10^19. */
        internal fun fingerprint(id: String): Long {
            val sum = MessageDigest.getInstance("SHA-256").digest(id.toByteArray(Charsets.UTF_8))
            var out = 0L
            for (i in 0 until 8) out = (out shl 8) or (sum[i].toLong() and 0xFF)
            return out
        }
    }
}

/**
 * The texts Buddy itself sent to Instinct whose copy has not come back in the notifications yet (at most `max`, the oldest let go
 * of first). A message of the person's that matches one is Buddy's own send, already in the chat; any other is from their phone.
 * Whitespace is collapsed and trimmed on both sides when compared, as an app may change a line break or a trailing space.
 */
class OwnSends(private val max: Int = 20) {
    private val texts = ArrayDeque<String>()

    @Synchronized
    fun add(text: String) {
        texts.addLast(same(text))
        while (texts.size > max) texts.removeFirst()
    }

    /** Whether `text` is one of Buddy's own sends not yet seen come back; if so it is taken off the list (each send is one message). */
    @Synchronized
    fun take(text: String): Boolean {
        val at = texts.indexOf(same(text))
        if (at < 0) return false
        texts.removeAt(at)
        return true
    }

    /** A send that did not go: no copy will come back for it. */
    @Synchronized
    fun forget(text: String) {
        val at = texts.lastIndexOf(same(text))
        if (at >= 0) texts.removeAt(at)
    }

    @Synchronized
    fun clear() = texts.clear()

    @Synchronized
    fun size() = texts.size

    private fun same(text: String) = JsText.SPACES.replace(text, " ").trim { it in JS_SPACES }
}
