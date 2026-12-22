package com.akshatgg.buddy.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** JavaScript's `\s`: every space it knows is in SPACE_CLASS by name, so a phone's regex library cannot read it another way. */
class JsTextTest {
    private val jsSpaces = "\t\n\u000b\u000c\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

    @Test fun everySpaceJavaScriptKnowsIsInTheClass() {
        for (c in jsSpaces) assertTrue("U+%04X".format(c.code), JsText.SPACES.matches(c.toString()))
        assertEquals(" ", JsText.SPACES.replace(jsSpaces, " "))
    }

    @Test fun theVerticalTabIsNamedInTheClassItself() {
        assertTrue("not left to \\s, which an ICU regex may read otherwise", JsText.SPACE_CLASS.contains("\\u000b"))
    }

    @Test fun otherCharactersAreNotSpaces() {
        for (c in listOf('a', '0', '_', '\u0085', '\u200b', '\u180e')) assertTrue("U+%04X".format(c.code), !JsText.SPACES.matches(c.toString()))
    }
}
