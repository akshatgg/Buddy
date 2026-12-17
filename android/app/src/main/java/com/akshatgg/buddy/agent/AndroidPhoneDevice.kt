package com.akshatgg.buddy.agent

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.graphics.scale
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** The real PhoneDevice: ACTION_VIEW for a link, the Settings page the AI named, and a part of a picture cut out. */
private const val MAX_UPSCALE = 4.0

class AndroidPhoneDevice(private val context: Context) : PhoneDevice {
    override fun openUrl(url: String): Boolean = start(Intent(Intent.ACTION_VIEW, Uri.parse(url)))

    override fun openSettings(page: String): Boolean {
        val action = SettingsPages.actions[page] ?: return false
        val intent = Intent(action)
        if (page == "notifications") intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        if (start(intent)) return true
        return start(Intent(Settings.ACTION_SETTINGS)) // a phone without that page: the top of Settings
    }

    private fun start(intent: Intent): Boolean = try {
        // Buddy has "Display over other apps", which lets it start an activity from the background (Android 10 and later).
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (e: ActivityNotFoundException) {
        Log.w("Buddy", "agent: nothing opens that (${intent.action})")
        false
    } catch (e: SecurityException) {
        Log.w("Buddy", "agent: refused (${intent.action})")
        false
    }

    override fun crop(image: String, x: Int, y: Int, w: Int, h: Int, maxEdge: Int): CroppedImage? {
        val bytes = try { Base64.decode(image, Base64.DEFAULT) } catch (e: IllegalArgumentException) { return null }
        val whole = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
        try {
            val left = x.coerceIn(0, whole.width - 1)
            val top = y.coerceIn(0, whole.height - 1)
            val width = min(w, whole.width - left)
            val height = min(h, whole.height - top)
            if (width < 1 || height < 1) return null
            val part = Bitmap.createBitmap(whole, left, top, width, height)
            // Made to `maxEdge` on its long edge: smaller parts are made bigger (at most 4 times) so that small print can be read.
            val k = min(MAX_UPSCALE, maxEdge.toDouble() / max(width, height))
            val sent = if (k != 1.0) part.scale(max(1, (width * k).roundToInt()), max(1, (height * k).roundToInt())) else part
            val jpeg = ByteArrayOutputStream().use { out ->
                sent.compress(Bitmap.CompressFormat.JPEG, ShotEncode.JPEG_QUALITY, out)
                Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            }
            val cut = CroppedImage(jpeg, sent.width, sent.height)
            if (sent !== part) sent.recycle()
            part.recycle()
            return cut
        } finally {
            whole.recycle()
        }
    }
}
