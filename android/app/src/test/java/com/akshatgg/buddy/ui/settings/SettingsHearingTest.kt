package com.akshatgg.buddy.ui.settings

import com.akshatgg.buddy.FakeHttp
import com.akshatgg.buddy.TestShared
import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.cloud.FreeSettings
import com.akshatgg.buddy.net.HttpResponse
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.Memory
import com.akshatgg.buddy.store.MemoryKeyValue
import com.akshatgg.buddy.store.MemorySecrets
import com.akshatgg.buddy.store.MemorySync
import com.akshatgg.buddy.ui.common.Status
import com.akshatgg.buddy.ui.common.Tone
import com.akshatgg.buddy.voice.HearingModelFile
import com.akshatgg.buddy.voice.HearingModelSpec
import com.akshatgg.buddy.voice.ModelSpec
import com.akshatgg.buddy.voice.VoiceModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.GZIPOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** The wake switch with Buddy's sharper ears: their 4.5 MB model comes first, and Vosk is the fallback (and comes in the background). */
@OptIn(ExperimentalCoroutinesApi::class)
class SettingsHearingTest {
    @get:Rule val tmp = TemporaryFolder()

    private val kv = MemoryKeyValue().apply {
        putString("account.user", """{"uid":"u1","email":"asha@example.com","name":"Asha Rao","photo":""}""")
        putString("cloud", FreeSettings(true, "unlimited", null, 0, false, false, false).toJson())
    }
    private val secrets = MemorySecrets().apply { set("account.refresh", "refresh-token") }
    private val settings = AppSettings(kv)
    private val account = Account(kv, secrets, null)
    private val cloud = CloudClient(FakeHttp { HttpResponse(500, "") }, "", account, settings)
    private val memory = Memory(kv, MemorySync(TestShared.shared))

    private val names = listOf("enc", "dec", "join", "tokens", "vad")
    private fun tarEntry(name: String): ByteArray {
        val header = ByteArray(512)
        name.toByteArray().copyInto(header)
        "%011o".format(3).toByteArray().copyInto(header, 124)
        header[156] = '0'.code.toByte()
        return header + ByteArray(512).also { "abc".toByteArray().copyInto(it) }
    }
    private val tarGz: ByteArray = ByteArrayOutputStream().also { out ->
        GZIPOutputStream(out).use { gz -> names.forEach { gz.write(tarEntry(it)) }; gz.write(ByteArray(1024)) }
    }.toByteArray()
    private val zipped: ByteArray = ByteArrayOutputStream().also { out ->
        ZipOutputStream(out).use { z -> z.putNextEntry(ZipEntry("m/am/final.mdl")); z.write("mdl".toByteArray()); z.closeEntry() }
    }.toByteArray()
    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }

    private var hearingDownloads = 0
    private var voskDownloads = 0
    private var hearingFails = false
    private var voskFails = false
    private var woke = 0

    private fun CoroutineScope.hearing() = HearingModelFile(
        File(tmp.root, "voice-model"), HearingModelSpec("hm", "https://x/hm.tar.gz", sha(tarGz), tarGz.size.toLong(), names[0], names[1], names[2], names[3], names[4]),
        { _, f, _ -> hearingDownloads++; if (hearingFails) throw java.io.IOException("offline"); f.writeBytes(tarGz) }, this,
    )

    private fun CoroutineScope.vosk() = VoiceModel(
        File(tmp.root, "voice-model"), ModelSpec("m", "https://x/m.zip", sha(zipped), zipped.size.toLong()),
        { _, f, _ -> voskDownloads++; if (voskFails) throw java.io.IOException("offline"); f.writeBytes(zipped) }, this,
    )

    private fun CoroutineScope.model(hearing: HearingModelFile? = hearing(), vosk: VoiceModel = vosk(), nameHeard: ((String) -> Boolean)? = null) = SettingsModel(
        account, cloud, settings, memory, this,
        voiceModel = vosk, hearingModel = hearing, nameHeard = nameHeard, wakeChanged = { woke++ },
    )

    @Test fun theSharperEarsComeFirstAndVoskInTheBackground() = runTest {
        val m = model()
        m.setWakeOn(true)
        assertEquals(Status("Getting Buddy's ears ready (36 MB)…", Tone.MUTED), m.state.value.wakeLine)
        runCurrent()
        assertEquals(1, hearingDownloads)
        assertNull(m.state.value.wakeLine)
        assertEquals("it listens as soon as the sharper ears are there", 1, woke)
        assertTrue(m.state.value.wakeListening)
        advanceUntilIdle()
        assertEquals("Vosk (the yes and no answers) is fetched meanwhile", 1, voskDownloads)
    }

    @Test fun withTheSharperEarsThereItListensAtOnceAndNothingIsWaitedFor() = runTest {
        val h = hearing()
        h.fetch()
        val m = model(h)
        m.setWakeOn(true)
        assertNull(m.state.value.wakeLine)
        assertEquals(1, woke)
        assertEquals(1, hearingDownloads)
        advanceUntilIdle()
        assertEquals(1, voskDownloads)
    }

    @Test fun ifTheSharperEarsCannotBeHadVoskListensInstead() = runTest {
        hearingFails = true
        val m = model()
        m.setWakeOn(true)
        runCurrent()
        assertTrue(settings.wakeOn)
        assertNull(m.state.value.wakeLine)
        assertEquals(1, voskDownloads)
        assertEquals(1, woke)
    }

    @Test fun ifNeitherCanBeHadItSaysSoAndTurnsItOff() = runTest {
        hearingFails = true
        voskFails = true
        val m = model()
        m.setWakeOn(true)
        runCurrent()
        assertEquals(Status("Couldn't get Buddy's ears ready. Check the internet and try again.", Tone.ERROR), m.state.value.wakeLine)
        assertFalse(settings.wakeOn)
        assertEquals(0, woke)
    }

    @Test fun withoutTheSharperEarsItIsAsBefore() = runTest {
        val m = model(hearing = null)
        m.setWakeOn(true)
        runCurrent()
        assertEquals(1, voskDownloads)
        assertEquals(0, hearingDownloads)
        assertEquals(1, woke)
    }

    @Test fun whetherTheNameIsHeardIsAskedOfTheEngineThatListens() = runTest {
        val asked = ArrayList<String>()
        val m = model(nameHeard = { asked.add(it); it == "Rahul" })
        m.setName("Rahul")
        assertTrue(m.state.value.wakeNameHeard)
        m.setName("Buddy")
        assertFalse(m.state.value.wakeNameHeard)
        assertTrue(asked.containsAll(listOf("Rahul", "Buddy")))
    }
}
