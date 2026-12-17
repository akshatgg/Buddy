package com.akshatgg.buddy.agent

import android.graphics.Bitmap
import android.util.Base64
import androidx.core.graphics.scale
import java.io.ByteArrayOutputStream

/** What a picture of the screen is turned into for the AI (Android's Bitmap; the arithmetic is AgentNodes'). */
internal object ShotEncode {
    const val JPEG_QUALITY = 70
    private const val GRID = 24

    /** Whether the picture is black all over (a protected screen, when the phone does not say so). Samples a grid. */
    fun blank(bitmap: Bitmap): Boolean {
        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) return true
        val samples = IntArray(GRID * GRID)
        for (j in 0 until GRID) {
            for (i in 0 until GRID) {
                samples[j * GRID + i] = bitmap.getPixel((i * (w - 1)) / (GRID - 1), (j * (h - 1)) / (GRID - 1))
            }
        }
        return AgentNodes.isBlank(samples)
    }

    /** The picture scaled to `maxEdge` on its long edge, as base64 JPEG, with the screen pixels per picture pixel. */
    fun encode(screen: Bitmap, maxEdge: Int): Shot {
        val (w, h) = AgentNodes.fitEdge(screen.width, screen.height, maxEdge)
        val sent = if (w == screen.width && h == screen.height) screen else screen.scale(w, h)
        val jpeg = ByteArrayOutputStream().use { out ->
            sent.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        }
        val shot = Shot(jpeg, sent.width, sent.height, ScreenPoint(0f, 0f), screen.width.toDouble() / sent.width)
        if (sent !== screen) sent.recycle()
        return shot
    }
}
