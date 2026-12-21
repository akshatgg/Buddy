package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.voice.JsText

private val SPACES = Regex("[${JsText.SPACE_CLASS}]+")

/** What is on screen of a messaging app's chat: whether it is Instinct's, and what is in its message box (a hint is an empty box). */
data class InstinctChat(val isInstinct: Boolean, val box: String)

/** Whether the chat is Instinct's and has exactly `text` in its box (runs of spaces and line breaks are one space): the only time Send is pressed. */
fun InstinctChat.readyFor(text: String): Boolean {
    val want = text.replace(SPACES, " ").trim()
    return isInstinct && want.isNotEmpty() && box.replace(SPACES, " ").trim() == want
}
