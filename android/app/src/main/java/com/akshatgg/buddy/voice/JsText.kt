package com.akshatgg.buddy.voice

/** Text the way JavaScript reads it: its `\s` and `trim()` know a few more spaces than Java's do. */
internal object JsText {
    /** The inside of a character class that is JavaScript's `\s`. */
    const val SPACE_CLASS = "\\s\\u000b\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"

    val SPACES = Regex("[$SPACE_CLASS]+")

    private fun isSpace(c: Char) = c.isWhitespace() || c == ' ' || c == '﻿'

    fun trim(text: String): String = text.trim { isSpace(it) }
}
