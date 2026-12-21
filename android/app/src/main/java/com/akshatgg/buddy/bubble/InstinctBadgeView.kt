package com.akshatgg.buddy.bubble

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import android.view.animation.LinearInterpolator
import androidx.annotation.MainThread
import com.akshatgg.buddy.R
import kotlin.math.min

/** Where the badge sits in the head's view: its top-left corner and size, in pixels. */
data class BadgeBox(val left: Float, val top: Float, val size: Float)

/** Instinct's logo on the head, while Instinct works on a request: where it sits and when it turns (the pure part of InstinctBadgeView). */
object InstinctBadge {
    /** One turn of the logo. */
    const val TURN_MS = 2_400L

    /** Its size, of the view's width. */
    const val SIZE = 0.26f

    /** Its distance from the view's edges, of the view's width and height. */
    const val INSET = 0.04f

    /** The corner away from the screen edge the head sits on (top left when it sits on the right), inside the view. */
    fun box(width: Int, height: Int, headOnRight: Boolean): BadgeBox {
        if (width <= 0 || height <= 0) return BadgeBox(0f, 0f, 0f)
        val inset = INSET * width
        val top = INSET * height
        val size = min(SIZE * width, height - top)
        val left = if (headOnRight) inset else width - size - inset
        return BadgeBox(left, top, size)
    }

    /** Whether it turns: working, shown, and Android's animations on (Remove animations, or reduced motion, is off). Else it sits still. */
    fun turns(working: Boolean, shown: Boolean, animatorsOn: Boolean): Boolean = working && shown && animatorsOn
}

/**
 * Instinct's round logo on a white disc with a faint shadow, turning while Instinct works. HeadView places it (InstinctBadge.box)
 * over the head and Clawd. It is never touched: the head under it takes the touches, and a tap opens the chat as always. It
 * turns only while it is shown (not with the screen off, nor with the head hidden for a picture or under the sheet), and
 * sits still when Android's animations are off.
 */
class InstinctBadgeView(context: Context) : View(context) {
    private var working = false
    private var shown = false
    private var spin: ObjectAnimator? = null
    private val logo: Bitmap? = try {
        BitmapFactory.decodeResource(resources, R.drawable.instinct_logo) // drawable-nodpi: 64 px, never scaled by Android
    } catch (e: OutOfMemoryError) {
        null
    }
    private val disc = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt() }
    private val shade = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x33000000 }
    private val picture = Paint(Paint.ANTI_ALIAS_FLAG)
    private val place = Matrix()

    init {
        isClickable = false
        isFocusable = false
        visibility = GONE
    }

    /** Instinct is at work (shown, and turning when it may) or not (gone). */
    @MainThread
    fun set(working: Boolean) {
        if (this.working == working) return
        this.working = working
        visibility = if (working) VISIBLE else GONE
        update()
    }

    private fun update() {
        if (InstinctBadge.turns(working, shown, ValueAnimator.areAnimatorsEnabled())) {
            if (spin == null) {
                spin = ObjectAnimator.ofFloat(this, ROTATION, 0f, 360f).apply {
                    duration = InstinctBadge.TURN_MS
                    interpolator = LinearInterpolator()
                    repeatCount = ValueAnimator.INFINITE
                    start()
                }
            }
        } else {
            spin?.cancel()
            spin = null
            rotation = 0f
        }
    }

    // The screen off, or the head hidden (a picture of the screen, the sheet): nothing turns.
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        shown = isVisible
        update()
    }

    override fun onDetachedFromWindow() {
        spin?.cancel()
        spin = null
        super.onDetachedFromWindow()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val bitmap = logo ?: return
        // The logo covers its circle: the 64 px square scaled to the circle's width.
        val d = min(w, h) * LOGO
        val scale = d / bitmap.width
        place.setScale(scale, scale)
        place.postTranslate((w - d) / 2f, (h - d) / 2f)
        picture.shader = BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).also { it.setLocalMatrix(place) }
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = min(width, height) / 2f * DISC
        canvas.drawCircle(cx, cy + r * 0.06f, r, shade)
        canvas.drawCircle(cx, cy, r, disc)
        if (logo != null) canvas.drawCircle(cx, cy, min(width, height) * LOGO / 2f, picture)
    }

    private companion object {
        const val DISC = 0.94f // the white disc, of half the view (room for the shadow)
        const val LOGO = 0.80f // the logo's circle, of the view
    }
}
