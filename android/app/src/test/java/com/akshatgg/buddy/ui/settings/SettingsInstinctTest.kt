package com.akshatgg.buddy.ui.settings

import com.akshatgg.buddy.FakeHttp
import com.akshatgg.buddy.TestShared
import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.instinct.InstinctApp
import com.akshatgg.buddy.net.HttpResponse
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.Memory
import com.akshatgg.buddy.store.MemoryKeyValue
import com.akshatgg.buddy.store.MemorySecrets
import com.akshatgg.buddy.store.MemorySync
import com.akshatgg.buddy.ui.common.Tone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Settings → Instinct: the app picked, Instinct's Telegram name, the mode, and what is on (notification access, a held reply). */
class SettingsInstinctTest {
    private val kv = MemoryKeyValue()
    private val settings = AppSettings(kv)
    private val account = Account(kv, MemorySecrets(), null)
    private val cloud = CloudClient(FakeHttp { HttpResponse(500, "") }, "", account, settings)
    private val memory = Memory(kv, MemorySync(TestShared.shared))
    private var access = false
    private var held = false
    private val opened = mutableListOf<Pair<InstinctApp?, String>>()

    private fun CoroutineScope.model() = SettingsModel(
        account, cloud, settings, memory, this,
        instinctAccess = { access }, instinctReady = { held }, openInstinct = { app, name -> opened += app to name },
    )

    @Test fun nothingIsPickedAtFirst() = runTest {
        val s = model().state.value
        assertEquals("", s.instinctApp); assertEquals("", s.instinctTelegram)
        assertFalse(s.instinctMode || s.instinctNotifs || s.instinctReady || s.instinctTelegramBad)
    }

    @Test fun pickingAnAppSavesOnlyItsId() = runTest {
        val m = model()
        m.setInstinctApp("telegram")
        assertEquals("telegram", settings.instinctApp)
        assertEquals("telegram", m.state.value.instinctApp)
        assertEquals("nothing else was saved", "", settings.instinctTelegram)
        m.setInstinctApp("not an app")
        assertEquals("an id that is none of the apps changes nothing", "telegram", settings.instinctApp)
        m.setInstinctApp("")
        assertEquals("", settings.instinctApp)
    }

    @Test fun aTelegramUsernameIsCleanedAndABadOneIsNotSaved() = runTest {
        val m = model()
        m.setInstinctTelegram("  @Instinct_Bot ")
        assertEquals("Instinct_Bot", settings.instinctTelegram)
        assertFalse(m.state.value.instinctTelegramBad)
        assertEquals("what is typed stays in the box", "  @Instinct_Bot ", m.state.value.instinctTelegram)
        m.setInstinctTelegram("no")
        assertEquals("a bad one is not saved over the good one", "Instinct_Bot", settings.instinctTelegram)
        assertTrue(m.state.value.instinctTelegramBad)
        m.setInstinctTelegram("https://t.me/Another_One")
        assertEquals("Another_One", settings.instinctTelegram)
        assertFalse(m.state.value.instinctTelegramBad)
        m.setInstinctTelegram("")
        assertEquals("an empty box clears it", "", settings.instinctTelegram)
        assertFalse(m.state.value.instinctTelegramBad)
    }

    @Test fun theModeSwitchSaves() = runTest {
        val m = model()
        m.setInstinctMode(true)
        assertTrue(settings.instinctMode); assertTrue(m.state.value.instinctMode)
        assertEquals(Tone.GOOD, m.state.value.lines[Line.INSTINCT]?.tone)
        m.setInstinctMode(false)
        assertFalse(settings.instinctMode); assertFalse(m.state.value.instinctMode)
    }

    @Test fun reloadReadsAccessAndReadiness() = runTest {
        val m = model()
        assertFalse(m.state.value.instinctNotifs); assertFalse(m.state.value.instinctReady)
        access = true; held = true
        m.reload()
        assertTrue(m.state.value.instinctNotifs); assertTrue(m.state.value.instinctReady)
        access = false; held = false
        m.reload()
        assertFalse(m.state.value.instinctNotifs); assertFalse(m.state.value.instinctReady)
    }

    @Test fun reloadKeepsWhatIsBeingTypedInTheUsernameBox() = runTest {
        val m = model()
        m.setInstinctTelegram("ins")
        m.reload()
        assertEquals("ins", m.state.value.instinctTelegram)
        assertTrue(m.state.value.instinctTelegramBad)
    }

    @Test fun whatWasSavedShowsAgainInANewModel() = runTest {
        settings.instinctApp = "telegram"; settings.instinctTelegram = "Instinct_Bot"; settings.instinctMode = true
        val s = model().state.value
        assertEquals("telegram", s.instinctApp); assertEquals("Instinct_Bot", s.instinctTelegram); assertTrue(s.instinctMode)
    }

    @Test fun openChatAsksForThePickedAppAndTheSavedName() = runTest {
        val m = model()
        m.openInstinctChat()
        m.setInstinctApp("telegram"); m.setInstinctTelegram("Instinct_Bot")
        m.openInstinctChat()
        assertEquals(listOf<Pair<InstinctApp?, String>>(null to "", InstinctApp.TELEGRAM to "Instinct_Bot"), opened)
    }

    @Test fun theUnlockStepsForNotificationAccessAreTheirOwn() {
        assertEquals(3, UNLOCK_NOTIF_STEPS.size)
        assertTrue(UNLOCK_NOTIF_STEPS.last().contains("Allow"))
    }

    @Test fun whatSettingsAndTheListenerSayAboutWhatIsReadAndKeptIsTheSame() {
        assertTrue(INSTINCT_READS.contains("only your Instinct chat", ignoreCase = true) && INSTINCT_READS.contains("memory only") && INSTINCT_READS.contains("never saved or sent") && INSTINCT_READS.contains("who messaged you"))
        val kdoc = java.io.File("src/main/java/com/akshatgg/buddy/notify/BuddyNotifications.kt").readText()
        for (phrase in listOf("in memory only and never saved or sent anywhere", "a fingerprint of each message seen (never its words)", "its reply action while its notification is in the shade", "only while a request is out", "who messaged me")) {
            assertTrue(phrase, kdoc.contains(phrase))
        }
        assertFalse("the old line that promised nothing is kept", java.io.File("src/main/java/com/akshatgg/buddy/ui/settings/SettingsScreen.kt").readText().contains("Nothing is kept."))
    }
}
