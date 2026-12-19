package com.akshatgg.buddy.voice

import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.GZIPOutputStream

class HearingModelFileTest {
    @get:Rule val tmp = TemporaryFolder()

    private val names = listOf("enc.onnx", "dec.onnx", "join.onnx", "tokens.txt", "vad.onnx")

    /** A tar entry: a 512-byte header, then the data in whole blocks. `type` '0' file, '5' folder, '2' link, 'x' extended header. */
    private fun entry(name: String, data: ByteArray = ByteArray(0), type: Char = '0'): ByteArray {
        val header = ByteArray(512)
        name.toByteArray().copyInto(header)
        "%011o".format(data.size).toByteArray().copyInto(header, 124)
        header[156] = type.code.toByte()
        val padded = ByteArray((data.size + 511) / 512 * 512)
        data.copyInto(padded)
        return header + padded
    }

    private fun targz(vararg entries: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        GZIPOutputStream(out).use { gz -> entries.forEach { gz.write(it) }; gz.write(ByteArray(1024)) }
        return out.toByteArray()
    }

    private fun file(name: String) = entry(name, "contents of $name".toByteArray())
    private val good = targz(*names.map { file(it) }.toTypedArray(), file("LICENSE-NOTES.txt"))

    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    private fun spec(b: ByteArray = good) = HearingModelSpec("hm", "https://x/hm.tar.gz", sha(b), b.size.toLong(), names[0], names[1], names[2], names[3], names[4])
    private fun root() = File(tmp.root, "voice-model")
    private fun model(scope: TestScope, spec: HearingModelSpec = spec(), dl: suspend (String, File, (Long) -> Unit) -> Unit) =
        HearingModelFile(root(), spec, dl, scope.backgroundScope)

    @Test fun anArchiveWithTheRightHashAndSizeIsUnpackedAndReady() = runTest {
        val m = model(this) { _, f, p -> f.writeBytes(good); p(good.size.toLong()) }
        assertFalse(m.ready())
        assertNull(m.paths())
        assertEquals(ModelState.Missing, m.state.value)
        m.fetch()
        assertTrue(m.ready())
        assertEquals(ModelState.Ready, m.state.value)
        assertEquals((names + "LICENSE-NOTES.txt" + "ok").sorted(), m.folder().list()!!.sorted())
        assertEquals("contents of tokens.txt", File(m.folder(), "tokens.txt").readText())
        assertEquals(sha(good), File(m.folder(), "ok").readText())
        val p = m.paths()!!
        assertEquals(File(m.folder(), "enc.onnx").absolutePath, p.encoder)
        assertEquals(File(m.folder(), "vad.onnx").absolutePath, p.vad)
        assertEquals(listOf("hm"), root().list()!!.toList()) // no part file, no side folder
        assertEquals(1, m.generation)
    }

    @Test fun stateGoesThroughGettingWithAPercent() = runTest {
        val seen = mutableListOf<ModelState>()
        lateinit var m: HearingModelFile
        m = model(this) { _, f, p -> seen += m.state.value; f.writeBytes(good); p(good.size.toLong() / 2); seen += m.state.value }
        m.fetch()
        assertEquals(listOf<ModelState>(ModelState.Getting(0), ModelState.Getting(50)), seen)
        assertEquals(ModelState.Ready, m.state.value)
    }

    @Test fun aWrongHashLeavesNothingAndFails() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good.copyOf().also { it[it.size - 1] = 9 }) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertFalse(m.ready())
        assertEquals(emptyList<String>(), root().list()!!.toList())
        assertEquals(ModelState.Failed, m.state.value)
    }

    @Test fun aWrongSizeLeavesNothing() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good.copyOf(good.size - 1)) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(emptyList<String>(), root().list()!!.toList())
    }

    @Test fun aDownloadThatThrowsLeavesNothing() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(byteArrayOf(1)); throw java.io.IOException("offline") }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(emptyList<String>(), root().list()!!.toList())
        assertEquals(ModelState.Failed, m.state.value)
    }

    @Test fun anArchiveThatMissesAFileIsNotAModel() = runTest {
        val short = targz(*names.drop(1).map { file(it) }.toTypedArray())
        val m = model(this, spec(short)) { _, f, _ -> f.writeBytes(short) }
        try { m.fetch(); fail() } catch (e: BuddyError) { assertEquals("model_failed", e.code) }
        assertEquals(emptyList<String>(), root().list()!!.toList())
    }

    @Test fun anEntryThatWouldLeaveTheFolderFailsTheWholeUnpacking() = runTest {
        for (bad in listOf("../evil.onnx", "/etc/evil", "sub/evil.onnx", "./../evil", "..")) {
            val evil = targz(*names.map { file(it) }.toTypedArray(), entry(bad, "x".toByteArray()))
            val m = model(this, spec(evil)) { _, f, _ -> f.writeBytes(evil) }
            try { m.fetch(); fail(bad) } catch (e: BuddyError) { assertEquals(bad, "model_failed", e.code) }
            assertFalse(bad, m.ready())
            assertEquals(bad, emptyList<String>(), root().list()!!.toList())
            assertFalse(bad, File(tmp.root, "evil.onnx").exists() || File(root(), "evil.onnx").exists())
        }
    }

    @Test fun foldersLinksAttributeCopiesAndNamesWithADotSlashAreHandled() {
        val out = File(tmp.root, "out")
        val archive = targz(entry("./", type = '5'), entry("./tokens.txt", "t".toByteArray()), entry("._tokens.txt", "junk".toByteArray()), entry("link", type = '2'), entry("pax", "ignored".toByteArray(), 'x'))
        HearingModelFile.unpackTarGz(archive.inputStream(), out)
        assertEquals(listOf("tokens.txt"), out.list()!!.toList())
        assertEquals("t", File(out, "tokens.txt").readText())
    }

    @Test fun aFileThatIsNotAnArchiveFailsCleanly() {
        try { HearingModelFile.unpackTarGz("not a tar.gz".byteInputStream(), File(tmp.root, "out2")); fail() } catch (_: Exception) { }
    }

    @Test fun readyNeedsTheOkFileWithTheRightHashAndEveryFile() = runTest {
        val m = model(this) { _, f, _ -> f.writeBytes(good) }
        m.fetch()
        File(m.folder(), "tokens.txt").delete()
        assertFalse(m.ready())
        m.folder().deleteRecursively()
        m.folder().mkdirs()
        names.forEach { File(m.folder(), it).writeText("x") }
        assertFalse("no ok file", m.ready())
        File(m.folder(), "ok").writeText("0000")
        assertFalse("a different hash", m.ready())
        File(m.folder(), "ok").writeText(sha(good))
        assertTrue(m.ready())
        assertNotNull(m.paths())
    }

    @Test fun aSecondFetchIsInstant() = runTest {
        var downloads = 0
        val m = model(this) { _, f, _ -> downloads++; f.writeBytes(good) }
        m.fetch(); m.fetch()
        assertEquals(1, downloads)
    }

    @Test fun theSpecComesFromSharedJson() {
        val s = com.akshatgg.buddy.TestShared.shared.hearingModel
        assertEquals("hearing-model-1", s.name)
        assertTrue(s.url.endsWith("hearing-model-1.tar.gz") && s.sha256.length == 64 && s.bytes > 1_000_000)
        assertEquals("silero_vad.onnx", s.vad)
        assertEquals(5, s.files.size)
    }
}
