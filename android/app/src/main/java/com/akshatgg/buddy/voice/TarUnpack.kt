package com.akshatgg.buddy.voice

import com.akshatgg.buddy.core.BuddyError
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream

/**
 * Unpacks a .tar.bz2 the way the Mac's `tar -xjf --strip-components=1` does, and then keeps only what the voice needs: the
 * archive's one top folder is dropped, and of what is inside only the top-level names in `keep` (a file or a whole folder) and
 * the files whose name ends with one of `keepSuffixes` are written. An entry that would leave `into` (an absolute name, a "..",
 * or a link) is refused, kept or not, and so is a link of any kind in what is kept: nothing is written outside `into`.
 * `progress` is told how much of the compressed archive has been read so far.
 */
object TarUnpack {
    fun unpack(archive: File, into: File, keep: Set<String>, keepSuffixes: List<String>, progress: (Long) -> Unit = {}) {
        into.mkdirs()
        val base = into.canonicalFile
        archive.inputStream().use { raw ->
            val counted = Counting(raw, progress)
            TarArchiveInputStream(BZip2CompressorInputStream(counted.buffered(64 * 1024))).use { tar ->
                while (true) {
                    val entry = tar.nextEntry ?: break
                    val parts = entry.name.replace('\\', '/').split('/')
                    if (entry.name.startsWith("/") || entry.name.startsWith("\\") || parts.contains("..") || parts.firstOrNull()?.contains(':') == true) {
                        throw misplaced()
                    }
                    val inside = parts.drop(1).filter { it.isNotEmpty() && it != "." } // the top folder is dropped
                    if (inside.isEmpty()) continue
                    if (!wanted(inside.first(), keep, keepSuffixes)) continue
                    if (entry.isSymbolicLink || entry.isLink || !(entry.isFile || entry.isDirectory)) throw misplaced()
                    val out = File(base, inside.joinToString("/")).canonicalFile
                    if (!out.path.startsWith(base.path + File.separator)) throw misplaced()
                    if (entry.isDirectory) { out.mkdirs(); continue }
                    out.parentFile?.mkdirs()
                    out.outputStream().use { tar.copyTo(it) }
                }
            }
        }
    }

    /** Whether a top-level name of the archive is kept: one of `keep`, or ending with one of the suffixes (a folder has no suffix). */
    fun wanted(name: String, keep: Set<String>, keepSuffixes: List<String>): Boolean = name in keep || keepSuffixes.any { name.endsWith(it) }

    private fun misplaced() = BuddyError("model_failed", "The natural voice has a file in the wrong place.")

    /** Counts the bytes read, for the progress. */
    private class Counting(input: InputStream, private val progress: (Long) -> Unit) : FilterInputStream(input) {
        private var total = 0L
        private var told = 0L

        private fun add(n: Int) {
            if (n <= 0) return
            total += n
            if (total - told >= 1 shl 20) { told = total; progress(total) }
        }

        override fun read(): Int = super.read().also { if (it >= 0) add(1) }
        override fun read(b: ByteArray, off: Int, len: Int): Int = super.read(b, off, len).also { add(it) }
    }
}
