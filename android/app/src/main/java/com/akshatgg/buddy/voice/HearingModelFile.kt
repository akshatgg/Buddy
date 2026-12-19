package com.akshatgg.buddy.voice

import android.util.Log
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

/**
 * Buddy's sharper ears (shared/hearing-model.js): the .tar.gz that holds the keyword model, its tokens and the Silero voice
 * detector, where to get it, its SHA-256 and size, and the names of the files in its root.
 */
data class HearingModelSpec(
    val name: String,
    val url: String,
    val sha256: String,
    val bytes: Long,
    val encoder: String,
    val decoder: String,
    val joiner: String,
    val tokens: String,
    val vad: String,
) {
    val files: List<String> get() = listOf(encoder, decoder, joiner, tokens, vad)
}

/** The model files the ears load, as full paths. */
data class HearingPaths(val encoder: String, val decoder: String, val joiner: String, val tokens: String, val vad: String)

/**
 * Buddy's sharper ears on the phone: the .tar.gz of the spec (4.5 MB) downloaded when the wake switch is turned on, checked
 * against its size and SHA-256, and unpacked into `root`/<name>/. The download is thrown away unless it matches; it is unpacked
 * into `<name>.new` (an entry that would leave that folder is refused) and that folder is renamed to `<name>` only when all five
 * files are there; the "ok" file holding the SHA-256 is written last, so a half model is never seen as ready.
 * `download(url, file, progress)` is ApkInstaller::download.
 */
class HearingModelFile(
    private val root: File,
    private val spec: HearingModelSpec,
    private val download: suspend (String, File, (Long) -> Unit) -> Unit,
    private val scope: CoroutineScope,
) {
    private val _state = MutableStateFlow<ModelState>(if (ready()) ModelState.Ready else ModelState.Missing)
    val state: StateFlow<ModelState> = _state

    private var running = false

    /** Counts the times the model's folder was replaced: ears loaded from an earlier folder are stale. */
    @Volatile var generation = 0
        private set

    /** The folder is there with every file, and its "ok" file holds the SHA-256 this app expects. */
    fun ready(): Boolean = runCatching {
        File(folder(), OK).readText().trim() == spec.sha256 && spec.files.all { File(folder(), it).length() > 0 }
    }.getOrDefault(false)

    fun folder(): File = File(root, spec.name)

    /** The files to load, or null while the model is not ready. */
    fun paths(): HearingPaths? {
        if (!ready()) return null
        fun path(file: String) = File(folder(), file).absolutePath
        return HearingPaths(path(spec.encoder), path(spec.decoder), path(spec.joiner), path(spec.tokens), path(spec.vad))
    }

    /** Download, check and unpack the model. Throws BuddyError("model_failed", …) and leaves nothing half-done. */
    suspend fun fetch() {
        if (ready()) { _state.value = ModelState.Ready; return }
        val part = File(root, "${spec.name}.tar.gz.part")
        val unpacked = File(root, "${spec.name}.new")
        try {
            root.mkdirs()
            part.delete(); unpacked.deleteRecursively()
            _state.value = ModelState.Getting(0)
            download(spec.url, part) { got ->
                if (spec.bytes > 0) _state.value = ModelState.Getting((got * 100 / spec.bytes).toInt().coerceIn(0, 100))
            }
            if (part.length() != spec.bytes || sha256(part) != spec.sha256) throw BuddyError("model_failed", "The hearing model download was damaged.")
            part.inputStream().buffered().use { unpackTarGz(it, unpacked) }
            if (!spec.files.all { File(unpacked, it).length() > 0 }) throw BuddyError("model_failed", "The hearing model is incomplete.")
            val target = folder()
            target.deleteRecursively()
            if (!unpacked.renameTo(target)) throw BuddyError("model_failed", "Couldn't save the hearing model.")
            File(target, OK).writeText(spec.sha256)
            generation++
            _state.value = ModelState.Ready
        } catch (e: Throwable) {
            _state.value = ModelState.Failed
            if (e is kotlinx.coroutines.CancellationException) throw e
            folder().takeIf { !ready() }?.deleteRecursively()
            throw e as? BuddyError ?: BuddyError("model_failed", "Couldn't get the hearing model.")
        } finally {
            part.delete()
            unpacked.deleteRecursively()
        }
    }

    /** fetch() in the background, one at a time; a failure is logged and the state says Failed. */
    fun fetchInBackground() {
        synchronized(this) { if (running) return; running = true }
        scope.launch {
            try {
                fetch()
            } catch (e: BuddyError) {
                try { Log.w("Buddy", "hearing model: ${e.code}") } catch (_: Throwable) {}
            } finally {
                synchronized(this@HearingModelFile) { running = false }
            }
        }
    }

    private fun sha256(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) { val n = input.read(buf); if (n < 0) break; md.update(buf, 0, n) }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val OK = "ok"
        private const val BLOCK = 512
        private const val MOST_BYTES = 64L * 1024 * 1024 // no file of the model comes near this: a bigger one is not the model

        private fun wrongPlace(): Nothing = throw BuddyError("model_failed", "The hearing model has a file in the wrong place.")

        /**
         * Writes the plain files at the root of a .tar.gz into `out`. Folders, links and the "._" copies of file attributes are
         * skipped; a file whose name has a slash in it, goes up a folder or would land outside `out` is refused (the whole
         * unpacking fails), so nothing can be written anywhere else.
         */
        fun unpackTarGz(tarGz: InputStream, out: File) {
            out.mkdirs()
            val base = out.canonicalFile
            val tar = GZIPInputStream(tarGz)
            val header = ByteArray(BLOCK)
            while (true) {
                if (!readFully(tar, header)) break
                val name = text(header, 0, 100)
                if (name.isEmpty()) break // the zero blocks that end an archive
                val size = text(header, 124, 12).trim().ifEmpty { "0" }.toLongOrNull(8) ?: throw BuddyError("model_failed", "The hearing model is damaged.")
                val type = header[156].toInt().toChar()
                val clean = name.removePrefix("./")
                if (type == '0' || type == '\u0000') {
                    if (size < 0 || size > MOST_BYTES) throw BuddyError("model_failed", "The hearing model is damaged.")
                    if (clean.startsWith("/") || clean.contains('/') || clean.contains('\\') || clean == ".." || clean.isEmpty()) wrongPlace()
                    if (clean.startsWith("._")) { skip(tar, size) } else {
                        val file = File(base, clean).canonicalFile
                        if (file.parentFile != base) wrongPlace()
                        file.outputStream().use { copy(tar, it, size) }
                    }
                } else {
                    skip(tar, size)
                }
                skip(tar, (BLOCK - size % BLOCK) % BLOCK) // the file's data fills whole blocks
            }
        }

        private fun text(block: ByteArray, from: Int, length: Int): String {
            var end = from
            while (end < from + length && block[end].toInt() != 0) end++
            return String(block, from, end - from, Charsets.UTF_8)
        }

        private fun readFully(input: InputStream, into: ByteArray): Boolean {
            var got = 0
            while (got < into.size) {
                val n = input.read(into, got, into.size - got)
                if (n < 0) {
                    if (got == 0) return false
                    throw BuddyError("model_failed", "The hearing model is damaged.")
                }
                got += n
            }
            return true
        }

        private fun skip(input: InputStream, count: Long) {
            val buf = ByteArray(8 * 1024)
            var left = count
            while (left > 0) {
                val n = input.read(buf, 0, minOf(left, buf.size.toLong()).toInt())
                if (n < 0) throw BuddyError("model_failed", "The hearing model is damaged.")
                left -= n
            }
        }

        private fun copy(input: InputStream, output: java.io.OutputStream, count: Long) {
            val buf = ByteArray(64 * 1024)
            var left = count
            while (left > 0) {
                val n = input.read(buf, 0, minOf(left, buf.size.toLong()).toInt())
                if (n < 0) throw BuddyError("model_failed", "The hearing model is damaged.")
                output.write(buf, 0, n)
                left -= n
            }
        }
    }
}
