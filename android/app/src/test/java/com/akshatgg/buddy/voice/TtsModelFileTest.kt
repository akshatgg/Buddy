package com.akshatgg.buddy.voice

import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.apache.commons.compress.archivers.tar.TarArchiveEntry
import org.apache.commons.compress.archivers.tar.TarArchiveOutputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.MessageDigest

/** The natural voice's model: a tiny fake .tar.bz2 stands in for the 350 MB one. */
@OptIn(ExperimentalCoroutinesApi::class)
class TtsModelFileTest {
    @get:Rule val tmp = TemporaryFolder()

    /** Writes a .tar.bz2 of (name to content) entries; a null content is a folder. */
    private fun archive(entries: List<Pair<String, String?>>, link: Pair<String, String>? = null): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        TarArchiveOutputStream(BZip2CompressorOutputStream(out)).use { tar ->
            for ((name, content) in entries) {
                if (content == null) {
                    tar.putArchiveEntry(TarArchiveEntry("$name/"))
                } else {
                    val bytes = content.toByteArray()
                    tar.putArchiveEntry(TarArchiveEntry(name).also { it.size = bytes.size.toLong() })
                    tar.write(bytes)
                }
                tar.closeArchiveEntry()
            }
            if (link != null) {
                tar.putArchiveEntry(TarArchiveEntry(link.first, TarArchiveEntry.LF_SYMLINK).also { it.linkName = link.second })
                tar.closeArchiveEntry()
            }
        }
        return out.toByteArray()
    }

    private val good = archive(listOf(
        "m" to null,
        "m/model.onnx" to "model", "m/voices.bin" to "voices", "m/tokens.txt" to "tokens",
        "m/espeak-ng-data" to null, "m/espeak-ng-data/en_dict" to "dict",
        "m/lexicon-us-en.txt" to "us", "m/lexicon-zh.txt" to "zh",
        "m/phone-zh.fst" to "fst", "m/README.md" to "not kept", "m/other" to null, "m/other/big.bin" to "not kept",
    ))

    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    private fun spec(b: ByteArray = good) = TtsModelSpec(
        "m", "m.tar.bz2", "https://x/m.tar.bz2", sha(b), b.size.toLong(),
        keep = setOf("model.onnx", "voices.bin", "tokens.txt", "espeak-ng-data", "lexicon-us-en.txt", "lexicon-zh.txt"), keepSuffixes = listOf(".fst"),
        model = "model.onnx", voices = "voices.bin", tokens = "tokens.txt", dataDir = "espeak-ng-data", lexiconUs = "lexicon-us-en.txt", lexiconZh = "lexicon-zh.txt",
        sampleRate = 24000,
    )

    private class Net(var on: Boolean = true) : Unmetered {
        val listeners = mutableListOf<() -> Unit>()
        override fun now() = on
        override fun watch(listener: () -> Unit): () -> Unit { listeners += listener; return { listeners -= listener } }
        fun change(to: Boolean) { on = to; listeners.toList().forEach { it() } }
    }

    private fun root() = File(tmp.root, "tts-model")
    private fun model(
        scope: TestScope, spec: TtsModelSpec = spec(), net: Net = Net(), free: Long = Long.MAX_VALUE,
        dl: suspend (String, File, (Long) -> Unit) -> Unit,
    ) = TtsModelFile(root(), spec, dl, net, scope.backgroundScope, freeSpace = { free }, io = UnconfinedTestDispatcher(scope.testScheduler))

    @Test fun anArchiveWithTheRightSizeAndHashIsUnpackedAndReady() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good) }
        assertFalse(m.ready())
        assertEquals(TtsModelState.Missing, m.state.value)
        assertNull(m.paths())
        m.fetch()
        assertTrue(m.ready())
        assertEquals(TtsModelState.Ready, m.state.value)
        assertEquals(1, m.generation)
        val folder = m.folder()
        assertEquals("model", File(folder, "model.onnx").readText())
        assertEquals("dict", File(folder, "espeak-ng-data/en_dict").readText())
        assertEquals("fst", File(folder, "phone-zh.fst").readText())
        assertEquals("only what is kept, and the .ok file", listOf(".ok", "espeak-ng-data", "lexicon-us-en.txt", "lexicon-zh.txt", "model.onnx", "phone-zh.fst", "tokens.txt", "voices.bin"), folder.list()!!.sorted())
        assertEquals(sha(good), File(folder, ".ok").readText())
        assertEquals("the archive is deleted", listOf("m"), root().list()!!.toList())
        val p = m.paths()!!
        assertEquals(File(folder, "model.onnx").path, p.model)
        assertEquals("${File(folder, "lexicon-us-en.txt").path},${File(folder, "lexicon-zh.txt").path}", p.lexicon)
    }

    @Test fun itIsNotReadyWithoutItsOkFileOrWithAFileMissing() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good) }
        m.fetch()
        File(m.folder(), "voices.bin").delete()
        assertFalse(m.ready())
        File(m.folder(), "voices.bin").writeText("v")
        assertTrue(m.ready())
        File(m.folder(), ".ok").delete()
        assertFalse(m.ready())
    }

    @Test fun progressGoesThroughGettingThenUnpacking() = runTest {
        val seen = mutableListOf<TtsModelState>()
        lateinit var m: TtsModelFile
        m = model(this) { _, f, progress -> progress(good.size / 2L); seen += m.state.value; f.writeBytes(good) }
        m.fetch()
        assertEquals(listOf<TtsModelState>(TtsModelState.Getting((good.size / 2L * 90 / good.size).toInt())), seen)
    }

    @Test fun aWrongHashLeavesNothingAndIsAChecksumFailure() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(ByteArray(good.size) { 7 }) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertFalse(m.ready())
        assertEquals(emptyList<String>(), root().list()!!.toList())
        assertEquals(TtsModelState.Failed(TtsFailure.CHECKSUM), m.state.value)
    }

    @Test fun aWrongSizeLeavesNothing() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good.copyOf(good.size - 1)) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(emptyList<String>(), root().list()!!.toList())
        assertEquals(TtsModelState.Failed(TtsFailure.CHECKSUM), m.state.value)
    }

    @Test fun aDownloadThatThrowsIsANetworkFailureAndLeavesNoModel() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good.copyOf(10)); throw java.io.IOException("offline") }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals("only the part to be finished later", listOf("m.tar.bz2.part"), root().list()!!.toList())
        assertFalse(m.ready())
        assertEquals(TtsModelState.Failed(TtsFailure.NETWORK), m.state.value)
    }

    @Test fun aDownloadThatStoppedHalfwayIsFinishedNextTimeNotStartedOver() = runTest {
        var asked = 0
        val seenAtStart = mutableListOf<Long>()
        val m = model(this) { _, f, progress ->
            asked++
            seenAtStart += f.length()
            if (asked == 1) { f.writeBytes(good.copyOf(good.size / 2)); progress(good.size / 2L); throw java.io.IOException("the line dropped") }
            f.appendBytes(good.copyOfRange(f.length().toInt(), good.size)) // the rest, as a Range request gives it
        }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(TtsModelState.Failed(TtsFailure.NETWORK), m.state.value)
        assertEquals("the first half is kept", good.size / 2L, File(root(), "m.tar.bz2.part").length())
        m.fetch()
        assertEquals(listOf(0L, good.size / 2L), seenAtStart)
        assertTrue(m.ready())
        assertEquals("the archive is deleted", listOf("m"), root().list()!!.toList())
    }

    @Test fun aWrongArchiveIsNeverKeptForLater() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(ByteArray(good.size) { 7 }) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(emptyList<String>(), root().list()!!.toList())
    }

    @Test fun anArchiveThatIsNotAnArchiveFailsToUnpack() = runTest {
        val junk = ByteArray(300) { 5 }
        val m = model(this, spec(junk)) { _, f, _ -> f.writeBytes(junk) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(TtsModelState.Failed(TtsFailure.UNPACK), m.state.value)
        assertEquals(emptyList<String>(), root().list()!!.toList())
    }

    @Test fun aModelMissingAFileTheEngineOpensIsNotReady() = runTest {
        val incomplete = archive(listOf("m/model.onnx" to "model", "m/voices.bin" to "voices", "m/tokens.txt" to "tokens"))
        val m = model(this, spec(incomplete)) { _, f, _ -> f.writeBytes(incomplete) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertFalse(m.ready())
        assertEquals(emptyList<String>(), root().list()!!.toList())
    }

    @Test fun anEntryThatLeavesTheFolderIsRefusedAndNothingIsWrittenOutside() = runTest {
        for (name in listOf("m/../../evil.txt", "/etc/evil.txt", "m/model.onnx/../../../evil.txt")) {
            val evil = archive(listOf("m/model.onnx" to "model", name to "evil"))
            val m = model(this, spec(evil)) { _, f, _ -> f.writeBytes(evil) }
            try { m.fetch(); fail(name) } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
            assertFalse(m.ready())
            assertFalse(name, File(tmp.root, "evil.txt").exists())
            assertFalse(name, File(root().parentFile, "evil.txt").exists())
        }
    }

    @Test fun aLinkInWhatIsKeptIsRefused() = runTest {
        val evil = archive(listOf("m/model.onnx" to "model"), link = "m/voices.bin" to "/etc/passwd")
        val m = model(this, spec(evil)) { _, f, _ -> f.writeBytes(evil) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertFalse(m.ready())
    }

    @Test fun anAlreadyReadyModelIsNotFetchedAgain() = runTest {
        var downloads = 0
        val m = model(this) { _, f, _ -> downloads++; f.writeBytes(good) }
        m.fetch(); m.fetch()
        assertEquals(1, downloads)
        assertTrue(TtsModelFile(root(), spec(), { _, _, _ -> }, Net(), backgroundScope).ready())
    }

    @Test fun withoutRoomItFailsBeforeDownloadingAnything() = runTest {
        var downloads = 0
        val m = model(this, free = 1) { _, f, _ -> downloads++; f.writeBytes(good) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(0, downloads)
        assertEquals(TtsModelState.Failed(TtsFailure.SPACE), m.state.value)
    }

    @Test fun onAMeteredNetworkItWaitsAndDownloadsNothingUntilWifiComes() = runTest(UnconfinedTestDispatcher()) {
        val net = Net(on = false)
        var downloads = 0
        val m = model(this, net = net) { _, f, _ -> downloads++; f.writeBytes(good) }
        m.fetchInBackground()
        advanceUntilIdle()
        assertEquals(TtsModelState.WaitingForWifi, m.state.value)
        assertEquals(0, downloads)
        net.change(true)
        advanceUntilIdle()
        assertEquals(1, downloads)
        assertEquals(TtsModelState.Ready, m.state.value)
        assertTrue(net.listeners.isEmpty())
    }

    @Test fun whenWifiGoesAwayWhileItComesItStopsAndStartsAgainOnWifi() = runTest(UnconfinedTestDispatcher()) {
        val net = Net()
        var downloads = 0
        val m = model(this, net = net) { _, f, progress ->
            downloads++
            if (downloads == 1) { net.on = false; progress(100) } // the network turned metered: the next progress report stops it
            f.writeBytes(good)
        }
        m.fetchInBackground()
        advanceUntilIdle()
        assertEquals(TtsModelState.WaitingForWifi, m.state.value)
        assertEquals(emptyList<String>(), root().list()!!.toList())
        net.change(true)
        advanceUntilIdle()
        assertEquals(2, downloads)
        assertTrue(m.ready())
    }

    @Test fun cancelStopsAWaitingDownloadAndRemoveFreesTheSpace() = runTest(UnconfinedTestDispatcher()) {
        val net = Net(on = false)
        val m = model(this, net = net) { _, f, _ -> f.writeBytes(good) }
        m.fetchInBackground()
        advanceUntilIdle()
        m.cancel()
        advanceUntilIdle()
        net.change(true)
        advanceUntilIdle()
        assertEquals(TtsModelState.Missing, m.state.value)
        assertFalse(m.ready())

        val ready = model(this) { _, f, _ -> f.writeBytes(good) }
        ready.fetch()
        assertTrue(ready.folder().exists())
        ready.remove()
        assertFalse(ready.folder().exists())
        assertFalse(ready.ready())
        assertEquals(TtsModelState.Missing, ready.state.value)
    }
}
