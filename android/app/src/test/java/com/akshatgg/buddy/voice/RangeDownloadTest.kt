package com.akshatgg.buddy.voice

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress

/** The download of the natural voice's model, which goes on where it stopped when the server can. */
class RangeDownloadTest {
    @get:Rule val tmp = TemporaryFolder()

    private val body = ByteArray(5000) { (it % 251).toByte() }
    private lateinit var server: HttpServer
    private var supportsRange = true
    private var ranges = mutableListOf<String?>()
    private var status = 200

    @Before fun start() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/model") { ex ->
            val range = ex.requestHeaders.getFirst("Range")
            ranges += range
            if (status != 200) { ex.sendResponseHeaders(status, -1); ex.close(); return@createContext }
            val from = if (supportsRange && range != null) range.removePrefix("bytes=").removeSuffix("-").toInt() else 0
            if (from > 0) ex.responseHeaders.add("Content-Range", "bytes $from-${body.size - 1}/${body.size}")
            val out = body.copyOfRange(from, body.size)
            ex.sendResponseHeaders(if (from > 0) 206 else 200, out.size.toLong())
            ex.responseBody.use { it.write(out) }
        }
        server.start()
    }

    @After fun stop() { server.stop(0) }

    private fun url() = "http://127.0.0.1:${server.address.port}/model"

    @Test fun aFreshDownloadAsksForAllOfItAndTellsTheBytesSoFar() = runBlocking {
        val file = File(tmp.root, "a.part")
        val seen = mutableListOf<Long>()
        RangeDownload.download(url(), file) { seen += it }
        assertEquals(body.toList(), file.readBytes().toList())
        assertEquals(listOf<String?>(null), ranges)
        assertEquals(body.size.toLong(), seen.last())
    }

    @Test fun aHalfFileIsFinishedWithARangeRequest() = runBlocking {
        val file = File(tmp.root, "b.part").also { it.writeBytes(body.copyOf(2000)) }
        val seen = mutableListOf<Long>()
        RangeDownload.download(url(), file) { seen += it }
        assertEquals(body.toList(), file.readBytes().toList())
        assertEquals(listOf<String?>("bytes=2000-"), ranges)
        assertTrue("the count goes on from what was there", seen.first() > 2000 && seen.last() == body.size.toLong())
    }

    @Test fun aServerThatSendsAllOfItAgainStartsOver() = runBlocking {
        supportsRange = false
        val file = File(tmp.root, "c.part").also { it.writeBytes(ByteArray(2000) { 9 }) }
        RangeDownload.download(url(), file) { }
        assertEquals(body.toList(), file.readBytes().toList())
    }

    @Test fun anErrorIsAnIOException() = runBlocking {
        status = 404
        try { RangeDownload.download(url(), File(tmp.root, "d.part")) { }; fail() } catch (e: IOException) { assertTrue(e.message!!.contains("404")) }
        Unit
    }

    @Test fun contentRangeIsReadByWhereItStarts() {
        assertEquals(2000L, RangeDownload.startOf("bytes 2000-4999/5000"))
        assertEquals(0L, RangeDownload.startOf("bytes 0-9/*"))
        assertNull(RangeDownload.startOf("bytes */5000"))
        assertNull(RangeDownload.startOf(null))
    }
}
