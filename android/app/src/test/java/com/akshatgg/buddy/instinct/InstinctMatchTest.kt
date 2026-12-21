package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InstinctMatchTest {
    private val messages = "com.google.android.apps.messaging"
    private val apps = InstinctMatch.APPS

    private fun post(
        title: String = "Instinct", pkg: String = messages, label: String = "Messages", group: Boolean = false,
        people: List<String> = emptyList(),
    ) = InstinctPost("0|$pkg|1", pkg, label, title, group, people, listOf(PostMessage("hello", 1L, mine = false)))

    @Test fun theNameInstinctInAnyCaseWithAMarkIsInstinct() {
        for (title in listOf("Instinct", "INSTINCT", "instinct", "Instinct ✓", "Instinct ✔", "Instinct ☑", " Instinct ", "✅ Instinct", "Instinct 🤖", "Instinct ✓", "~Instinct~")) {
            assertTrue(title, InstinctMatch.isName(title))
            assertTrue(title, InstinctMatch.isInstinct(post(title = title), apps))
        }
    }

    @Test fun theNumberInAnyFormatIsInstinct() {
        for (title in listOf("+1 (628) 304-8827", "628-304-8827", "16283048827", "+16283048827", "(628) 304 8827", "6283048827", "+1.628.304.8827", "+1 628 304 8827")) {
            assertTrue(title, InstinctMatch.isNumber(title))
            assertTrue(title, InstinctMatch.isName(title))
        }
        assertEquals("+16283048827", INSTINCT_NUMBER)
    }

    @Test fun otherNamesAndNumbersAreNot() {
        for (title in listOf("Instinct Gym", "my instinct", "Instinctive", "Instinct Bot", "", "  ", "✓", "+16283048828", "+26283048827", "6283048827 Gym", "Rahul 6283048827", "+1 628 304 88277", "628304882", "Instinct2", "x")) {
            assertFalse(title, InstinctMatch.isName(title))
            assertFalse(title, InstinctMatch.isInstinct(post(title = title), apps))
        }
    }

    @Test fun aGroupIsNeverInstinct() {
        assertFalse(InstinctMatch.isInstinct(post(title = "Instinct", group = true), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "+16283048827", group = true), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "Team", label = "Instinct", group = true), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "Team", group = true, people = listOf("tel:+16283048827")), apps))
    }

    @Test fun anAppOutsideTheListIsNotEvenIfNamedInstinct() {
        val whatsApp = post(title = "Instinct", pkg = "com.whatsapp", label = "WhatsApp")
        assertFalse(InstinctMatch.isInstinct(whatsApp, apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "+16283048827", pkg = "com.whatsapp", label = "WhatsApp"), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "x", pkg = "com.whatsapp", label = "WhatsApp", people = listOf("tel:+16283048827")), apps))
    }

    @Test fun theDefaultSmsAppCounts() {
        val oem = post(title = "Instinct", pkg = "com.oem.sms", label = "Messaging")
        assertFalse(InstinctMatch.isInstinct(oem, apps))
        assertTrue(InstinctMatch.isInstinct(oem, apps + "com.oem.sms"))
    }

    @Test fun instinctsOwnAppCountsByItsLabel() {
        assertTrue(InstinctMatch.isInstinct(post(title = "Plan for today", pkg = "com.instinct.app", label = "Instinct"), apps))
        assertTrue(InstinctMatch.isInstinct(post(title = "anything", pkg = "com.other", label = "instinct "), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "anything", pkg = "com.other", label = "Instinct Gym"), apps))
    }

    @Test fun aTelUriOfTheNumberCounts() {
        assertTrue(InstinctMatch.isInstinct(post(title = "Lakshmi", people = listOf("tel:+16283048827")), apps))
        assertTrue(InstinctMatch.isInstinct(post(title = "Lakshmi", people = listOf("tel:%2B16283048827")), apps))
        assertTrue(InstinctMatch.isInstinct(post(title = "Lakshmi", people = listOf("mailto:a@b.c", "TEL:628-304-8827")), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "Lakshmi", people = listOf("tel:+16283048828")), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "Lakshmi", people = listOf("content://contacts/6283048827")), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "Lakshmi", people = listOf("mailto:6283048827@x.com")), apps))
    }

    @Test fun theSavedTelegramNameCounts() {
        val telegram = post(title = "Instinct Assistant", pkg = "org.telegram.messenger", label = "Telegram")
        assertFalse(InstinctMatch.isInstinct(telegram, apps))
        assertTrue(InstinctMatch.isInstinct(telegram, apps, telegramName = "instinct assistant"))
        assertTrue(InstinctMatch.isInstinct(post(title = "Instinct_Bot", pkg = "org.telegram.messenger", label = "Telegram"), apps, telegramName = "@instinct_bot"))
        assertFalse(InstinctMatch.isInstinct(telegram, apps, telegramName = ""))
        assertFalse(InstinctMatch.isInstinct(telegram, apps, telegramName = null))
        assertFalse(InstinctMatch.isName("", telegramName = ""))
    }

    @Test fun theListOfAppsIsTheMessagingAppsOnly() {
        assertEquals(
            setOf(
                "com.google.android.apps.messaging", "com.samsung.android.messaging",
                "org.telegram.messenger", "org.telegram.messenger.web", "org.thoughtcrime.securesms",
            ),
            InstinctMatch.APPS,
        )
    }
}
