package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InstinctMatchTest {
    private val messages = "com.google.android.apps.messaging"
    private val apps = InstinctMatch.SMS_APPS

    private fun post(
        title: String = "Instinct", pkg: String = messages, label: String = "Messages", group: Boolean = false,
        people: List<String> = emptyList(), styled: Boolean = true,
    ) = InstinctPost("0|$pkg|1", pkg, label, title, group, people, listOf(PostMessage("hello", 1L, mine = false)), "shortcut:a", styled)

    @Test fun theNameInstinctInAnyCaseWithAMarkIsInstinct() {
        for (title in listOf("Instinct", "INSTINCT", "instinct", "Instinct ✓", "Instinct ✔", "Instinct ☑", " Instinct ", "✅ Instinct", "Instinct 🤖", "Instinct ✓", "~Instinct~")) {
            assertTrue(title, InstinctMatch.isName(title))
            assertTrue(title, InstinctMatch.isInstinct(post(title = title), apps))
        }
    }

    @Test fun theNumberInAnyFormatIsInstinct() {
        for (title in listOf("+1 (628) 304-8827", "1 628-304-8827", "16283048827", "+16283048827", "1 (628) 304 8827", "+1.628.304.8827", "+1\u00a0628\u00a0304\u00a08827", "+1 628 304 8827")) {
            assertTrue(title, InstinctMatch.isNumber(title))
            assertTrue(title, InstinctMatch.isName(title))
        }
        // the ten digits alone are in no country: not a title that is Instinct's (a sender's uri may say it)
        for (title in listOf("628-304-8827", "6283048827", "(628) 304 8827")) {
            assertFalse(title, InstinctMatch.isNumber(title))
            assertFalse(title, InstinctMatch.isName(title))
            assertFalse(title, InstinctMatch.isInstinct(post(title = title), apps))
            assertTrue(title, InstinctMatch.isNumber(title, countryCode = false))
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

    private val tg = "org.telegram.messenger"
    private val signal = "org.thoughtcrime.securesms"

    @Test fun telegramIsReadOnlyDuringAWatchWithItsNameSaved() {
        val chat = post(title = "Instinct", pkg = tg, label = "Telegram")
        assertFalse("no watch: a name alone is not Instinct", InstinctMatch.isInstinct(chat, apps, telegramName = "Instinct_Bot", watching = false))
        assertFalse("no name saved in Settings", InstinctMatch.isInstinct(chat, apps, telegramName = null, watching = true))
        assertTrue(InstinctMatch.isInstinct(chat, apps, telegramName = "Instinct_Bot", watching = true))
        // its own saved name counts as the title only in Telegram, and only during the watch
        val named = post(title = "Instinct Assistant", pkg = tg, label = "Telegram")
        assertFalse(InstinctMatch.isInstinct(named, apps, telegramName = "Instinct_Bot", watching = true))
        assertTrue(InstinctMatch.isInstinct(named, apps, telegramName = "instinct assistant", watching = true))
        assertTrue(InstinctMatch.isInstinct(post(title = "Instinct_Bot", pkg = tg, label = "Telegram"), apps, telegramName = "@instinct_bot", watching = true))
        assertFalse(InstinctMatch.isInstinct(named, apps, telegramName = "", watching = true))
        assertFalse(InstinctMatch.isName("", telegramName = ""))
        // the other Telegram app
        assertTrue(InstinctMatch.isInstinct(post(pkg = "org.telegram.messenger.web", label = "Telegram"), apps, "Instinct_Bot", watching = true))
    }

    @Test fun aTelegramPostThatIsNotAMessagingStyleOneMayBeAGroupAndIsNotMatched() {
        val plain = post(title = "Instinct", pkg = tg, label = "Telegram", styled = false)
        assertFalse(InstinctMatch.isInstinct(plain, apps, "Instinct_Bot", watching = true))
        assertFalse(InstinctMatch.isInstinct(post(pkg = tg, label = "Telegram", group = true), apps, "Instinct_Bot", watching = true))
        // an SMS app's plain post is a 1:1 one
        assertTrue(InstinctMatch.isInstinct(post(title = "Instinct", styled = false), apps))
        assertFalse(InstinctMatch.isInstinct(post(title = "Rahul", styled = false), apps))
    }

    @Test fun signalIsReadOnlyDuringAWatchByNameAlone() {
        val chat = post(title = "Instinct", pkg = signal, label = "Signal")
        assertFalse(InstinctMatch.isInstinct(chat, apps, watching = false))
        assertTrue(InstinctMatch.isInstinct(chat, apps, watching = true))
        assertFalse(InstinctMatch.isInstinct(post(title = "Instinct", pkg = signal, label = "Signal", styled = false), apps, watching = true))
        assertFalse(InstinctMatch.isInstinct(post(title = "Rahul", pkg = signal, label = "Signal"), apps, watching = true))
        assertFalse("a number in Signal is a title too, and is read only during a watch", InstinctMatch.isInstinct(post(title = "+16283048827", pkg = signal, label = "Signal"), apps, watching = false))
        assertFalse("the senders' uris are only for the SMS apps", InstinctMatch.isInstinct(post(title = "Lakshmi", pkg = signal, label = "Signal", people = listOf("tel:+16283048827")), apps, watching = true))
    }

    @Test fun theSmsAppsTitleIsTrustedWhateverTheWatch() {
        assertTrue(InstinctMatch.isInstinct(post(title = "Instinct"), apps, watching = false))
        assertTrue(InstinctMatch.isInstinct(post(title = "+1 628 304 8827"), apps, watching = false))
    }

    @Test fun theListOfAppsIsTheMessagingAppsOnly() {
        assertEquals(setOf("com.google.android.apps.messaging", "com.samsung.android.messaging"), InstinctMatch.SMS_APPS)
        assertEquals(
            setOf(
                "com.google.android.apps.messaging", "com.samsung.android.messaging",
                "org.telegram.messenger", "org.telegram.messenger.web", "org.thoughtcrime.securesms",
            ),
            InstinctMatch.APPS,
        )
    }

    @Test fun theConversationOfANotificationIsItsShortcutElseItsTagAndId() {
        assertEquals("shortcut:chat_42", conversationOf("chat_42", "tag", 7))
        assertEquals(conversationOf(null, "tag", 7), conversationOf("", "tag", 7))
        assertFalse(conversationOf(null, "a", 7) == conversationOf(null, "b", 7))
        assertFalse(conversationOf(null, "a", 7) == conversationOf(null, "a", 8))
        assertFalse(conversationOf(null, "a", 7) == conversationOf("a", "a", 7))
    }

    @Test fun aMessageWithNoSenderOrFromTheUserIsTheirs() {
        assertTrue(isMine(null, null, noSender = true, userKey = "me", userName = "Me"))
        assertTrue(isMine("me", "Whoever", noSender = false, userKey = "me", userName = "Me"))
        assertTrue(isMine(null, "Me", noSender = false, userKey = null, userName = "Me"))
        assertFalse(isMine("instinct", "Instinct", noSender = false, userKey = "me", userName = "Me"))
        assertFalse(isMine(null, "Instinct", noSender = false, userKey = null, userName = "Me"))
        assertFalse(isMine(null, null, noSender = false, userKey = "me", userName = "Me"))
    }
}
