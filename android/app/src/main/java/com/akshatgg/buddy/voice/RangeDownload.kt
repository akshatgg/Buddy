package com.akshatgg.buddy.voice

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * A download that can be finished later: when `file` already holds the first part of `url` it asks only for the rest (a Range
 * request), and goes on from there if the server answers 206 for that very place; for anything else (a plain 200) it starts again.
 * `progress` is told the bytes the file holds so far. GitHub's download link is followed to its file. The model of the natural
 * voice is 350 MB: a Wi-Fi that goes away at 90 % must not mean starting over.
 */
object RangeDownload {
    private const val TIMEOUT_MS = 30_000

    suspend fun download(url: String, file: File, progress: (Long) -> Unit) = withContext(Dispatchers.IO) {
        var have = file.length()
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.instanceFollowRedirects = true
            c.connectTimeout = TIMEOUT_MS
            c.readTimeout = TIMEOUT_MS
            c.setRequestProperty("User-Agent", "Buddy-Android")
            if (have > 0) c.setRequestProperty("Range", "bytes=$have-")
            val append = when (c.responseCode) {
                206 -> startOf(c.getHeaderField("Content-Range")) == have
                200 -> false
                else -> throw IOException("download answered ${c.responseCode}")
            }
            if (!append) have = 0
            c.inputStream.use { input ->
                java.io.FileOutputStream(file, append).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var got = have
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        output.write(buffer, 0, n)
                        got += n
                        progress(got)
                    }
                }
            }
        } finally {
            c.disconnect()
        }
    }

    /** Where a Content-Range header ("bytes 100-199/200") starts, or null when it is not one. */
    internal fun startOf(header: String?): Long? =
        Regex("^bytes (\\d+)-\\d+/(\\d+|\\*)$").find(header.orEmpty().trim())?.groupValues?.get(1)?.toLongOrNull()
}
