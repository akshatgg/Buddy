package com.akshatgg.buddy.agent

import android.view.accessibility.AccessibilityEvent

/**
 * The accessibility events only a phone job needs: every app's clicks, long clicks and scrolls (the took-over guess, settling) and its
 * window changes (settling). look_service.xml does not ask for them; the service adds them with setServiceInfo when a job starts and takes
 * them away when it ends, so that Android does not hand Buddy every click of every app all the time. Pure, so that a test can say it.
 */
object JobEvents {
    private val names = mapOf(
        "typeViewFocused" to AccessibilityEvent.TYPE_VIEW_FOCUSED,
        "typeViewTextChanged" to AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED,
        "typeViewTextSelectionChanged" to AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED,
        "typeWindowStateChanged" to AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
        "typeWindowContentChanged" to AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
        "typeViewClicked" to AccessibilityEvent.TYPE_VIEW_CLICKED,
        "typeViewLongClicked" to AccessibilityEvent.TYPE_VIEW_LONG_CLICKED,
        "typeViewScrolled" to AccessibilityEvent.TYPE_VIEW_SCROLLED,
        "typeWindowsChanged" to AccessibilityEvent.TYPE_WINDOWS_CHANGED,
    )

    /** The events a job adds to the ones the typing help always has. */
    val mask: Int = AccessibilityEvent.TYPE_VIEW_CLICKED or AccessibilityEvent.TYPE_VIEW_LONG_CLICKED or
        AccessibilityEvent.TYPE_VIEW_SCROLLED or AccessibilityEvent.TYPE_WINDOWS_CHANGED

    /** The bit mask for the event names of look_service.xml's accessibilityEventTypes (the XML's own spelling). */
    fun fromNames(list: List<String>): Int = list.fold(0) { acc, n -> acc or (names[n] ?: 0) }

    /** `current` with the job's events added. */
    fun during(current: Int): Int = current or mask

    /** `current` with the job's events taken away. */
    fun after(current: Int): Int = current and mask.inv()
}
