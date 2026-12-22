package com.akshatgg.buddy.capture

import android.content.Intent
import com.akshatgg.buddy.agent.LegacyShots
import com.akshatgg.buddy.agent.NoShot
import com.akshatgg.buddy.agent.ShotResult
import com.akshatgg.buddy.core.BuddyError

/**
 * The agent's pictures on Android 8 to 10, where the service has no takeScreenshot: MediaProjection (ScreenCapture), with
 * the person's agreement `consent` (Android's own dialog, asked once per job by the runner; null: not given yet).
 */
class ProjectionShots(private val capture: ScreenCapture, private val consent: () -> Pair<Int, Intent>?) : LegacyShots {
    override suspend fun capture(maxEdge: Int): ShotResult {
        val (code, data) = consent() ?: return ShotResult.None(NoShot.UNAVAILABLE, NEEDS_AGREEMENT)
        return try {
            val (shot, blank) = capture.captureShot(code, data, maxEdge)
            if (blank) ShotResult.None(NoShot.SECURE, SECURE_SCREEN) else ShotResult.Picture(shot)
        } catch (e: BuddyError) {
            ShotResult.None(NoShot.FAILED, e.message ?: "The phone could not take a picture of the screen.")
        }
    }

    companion object {
        const val NEEDS_AGREEMENT = "On this Android, Buddy needs your OK to take pictures of the screen. I can still read it without."
        const val SECURE_SCREEN = "That screen does not allow screenshots (a password, bank or private app). I can still read what the app shows."
    }
}
