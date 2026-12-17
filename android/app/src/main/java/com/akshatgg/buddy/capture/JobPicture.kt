package com.akshatgg.buddy.capture

import android.content.Intent

/**
 * The person's agreement to pictures of the screen for one phone job on Android 8 to 10 (MediaProjection): asked once, when the job
 * starts, through the chat that is on screen then (`asker`; none: the chat has no screen to ask on, so the job goes without pictures),
 * kept for the job's pictures (ProjectionShots reads `consent`), and let go of when the job ends. Android 11 and later need none of this.
 */
class JobPicture {
    @Volatile var asker: (suspend () -> Pair<Int, Intent>?)? = null
    @Volatile var consent: Pair<Int, Intent>? = null
        private set

    /** Asks the person; true when they agreed. */
    suspend fun ask(): Boolean {
        consent = null
        val ask = asker ?: return false
        consent = ask()
        return consent != null
    }

    fun release() {
        consent = null
    }
}
