package com.akshatgg.buddy.instinct

/**
 * Which messages of a conversation notification are new. A messaging app re-posts the whole recent conversation for each
 * new message, and again unchanged when a reply is added or a sound is turned off, so a message is taken once, by what it
 * is (its app, its time, who sent it, its words), never by the notification that carried it. In memory only; only the
 * newest `maxSeen` are remembered.
 */
class InstinctInbox(private val maxSeen: Int = 300) {
    private val seen = LinkedHashSet<String>()

    /**
     * The messages of `post` not taken before, in its order; all of them are remembered as taken, and given back only
     * when `give` and not older than `since`.
     */
    @Synchronized
    fun take(post: InstinctPost, give: Boolean, since: Long): List<PostMessage> {
        val out = ArrayList<PostMessage>()
        for (m in post.messages) { // the app's own order: oldest first
            if (!seen.add(idOf(post.pkg, m))) continue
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
    }
}
