package com.akshatgg.buddy.bubble

import android.content.Context
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.View.MeasureSpec
import android.view.WindowManager
import android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
import android.widget.TextView
import com.akshatgg.buddy.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.max

private const val MAX_DP = 240
private const val SHOW_MS = 3500L
private const val STAY_MAX_MS = 60_000L // a held bubble goes at last even if its SpeechDone never came
private const val TAP_SHOW_MS = 15_000L // words that can be tapped (Fix where I type's Undo) stay as long as that works

/**
 * A few words beside the head ("Copied — …"), on the side away from the edge it sits on, as the Mac's bubble: a card
 * in the Mac's colours, shown for a few seconds. Touches go through it to the app underneath, unless it has something
 * to do on a tap (`onTap`): then it takes taps, and stays up longer.
 */
internal class SpeechBubble(private val context: Context, private val windows: WindowManager, private val scope: CoroutineScope) {
    private var view: TextView? = null // while it is on screen
    private var place: WindowManager.LayoutParams? = null
    private var shielded = false // the agent is touching the screen: this bubble takes no touches
    private var timer: Job? = null

    /** The words up are a hands-free answer's (said with `stay`): a tap on the head opens that chat too. */
    var spoken = false
        private set

    /**
     * Show `text` beside the head's window `head`, inside `area`, the part of the screen the head keeps to. `onTap`, when
     * given, is done on a tap, which closes the bubble. `stay`: a hands-free answer, held until release().
     */
    fun say(text: String, head: Rect, area: Rect, onTap: (() -> Unit)? = null, stay: Boolean = false) {
        val bubble = view ?: make()
        bubble.text = text
        if (onTap != null) {
            bubble.setOnClickListener {
                hide()
                onTap()
            }
        } else {
            bubble.setOnClickListener(null)
            bubble.isClickable = false
        }
        val margin = context.px(MARGIN_DP)
        bubble.measure(
            MeasureSpec.makeMeasureSpec(area.width() - 2 * margin, MeasureSpec.AT_MOST),
            MeasureSpec.makeMeasureSpec(area.height(), MeasureSpec.AT_MOST),
        )
        val width = bubble.measuredWidth
        val height = bubble.measuredHeight
        val x = if (head.centerX() > area.centerX()) head.left - width - margin else head.right + margin
        val place = overlay(width, height, if (onTap == null || shielded) FLAG_NOT_TOUCHABLE else 0)
        this.place = place
        place.x = Snap.clamp(x, area.left + margin, area.right - width - margin)
        place.y = Snap.clamp(head.centerY() - height / 2, area.top + margin, area.bottom - height - margin)
        if (view == null) {
            if (!windows.tryAdd(bubble, place)) return
            view = bubble
        } else {
            windows.updateViewLayout(bubble, place)
        }
        timer?.cancel()
        spoken = stay
        timer = scope.launch {
            delay(if (stay) STAY_MAX_MS else if (onTap == null) SHOW_MS else TAP_SHOW_MS)
            hide()
        }
    }

    /**
     * The bubble takes touches (`true`) or not (`false`): not while the agent touches the screen, so that a tap at a point under the
     * bubble is the app's and never the bubble's (it would open the chat instead). Words said while it is off are not touchable either.
     */
    fun touchable(on: Boolean) {
        shielded = !on
        val bubble = view ?: return
        val p = place ?: return
        p.flags = if (on) p.flags and FLAG_NOT_TOUCHABLE.inv() else p.flags or FLAG_NOT_TOUCHABLE
        p.alpha = if (on) 1f else MOST_OPAQUE_PASS_THROUGH
        if (bubble.isAttachedToWindow) windows.updateViewLayout(bubble, p)
    }

    /** A hands-free bubble stays up: its timer starts over, with the safety cap. */
    fun keep() {
        if (!spoken) return
        timer?.cancel()
        timer = scope.launch {
            delay(STAY_MAX_MS)
            hide()
        }
    }

    /** A hands-free bubble goes `ms` from now. */
    fun release(ms: Long) {
        if (!spoken || view == null) return
        timer?.cancel()
        timer = scope.launch {
            delay(ms)
            hide()
        }
    }

    fun hide() {
        spoken = false
        timer?.cancel()
        timer = null
        view?.let { windows.removeView(it) }
        view = null
        place = null
    }

    private fun make() = TextView(context).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        setTextColor(context.getColor(R.color.buddy_fg))
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        maxWidth = context.px(MAX_DP)
        setPadding(context.px(14), context.px(8), context.px(14), context.px(8))
        background = GradientDrawable().apply {
            cornerRadius = context.px(16).toFloat()
            setColor(context.getColor(R.color.buddy_card))
            setStroke(max(1, context.px(1)), context.getColor(R.color.buddy_line))
        }
    }
}
