package com.akshatgg.buddy.voice

import android.util.Log
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/**
 * Buddy's natural voice model as shared/tts-model.js names it (TTS_MODEL): the .tar.bz2, its size and SHA-256, the top-level
 * names kept from it (`keep`, and any file ending with one of `keepSuffixes`), and which of the kept files the engine opens.
 */
data class TtsModelSpec(
    val name: String, val file: String, val url: String, val sha256: String, val bytes: Long,
    val keep: Set<String>, val keepSuffixes: List<String>,
    val model: String, val voices: String, val tokens: String, val dataDir: String, val lexiconUs: String, val lexiconZh: String,
    val sampleRate: Int,
)

/** One of Kokoro's voices: its id, its speaker number in the model, and its name and menu text (TTS_VOICES). */
data class TtsVoice(val id: String, val sid: Int, val name: String, val label: String)

/** The files the engine opens, as full paths. */
data class TtsPaths(val model: String, val voices: String, val tokens: String, val dataDir: String, val lexicon: String)

/** Why getting the model failed: the download stopped, it was not the model, it would not unpack, or the phone is full. */
enum class TtsFailure(val kind: String) { NETWORK("network"), CHECKSUM("checksum"), UNPACK("unpack"), SPACE("space") }

/** Where the natural voice's model is: not there, waiting for an unmetered network, coming (a percent), unpacking, ready, or failed. */
sealed interface TtsModelState {
    data object Missing : TtsModelState
    data object WaitingForWifi : TtsModelState
    data class Getting(val percent: Int) : TtsModelState
    data object Unpacking : TtsModelState
    data object Ready : TtsModelState
    data class Failed(val why: TtsFailure) : TtsModelState
}

/** Whether the phone is on a network that costs nothing per byte (Wi-Fi), and a way to hear when that changes. */
interface Unmetered {
    fun now(): Boolean

    /** Tells `listener` whenever the answer may have changed, until the returned function is called. */
    fun watch(listener: () -> Unit): () -> Unit
}

/**
 * The natural voice's model, downloaded when the person turns the voice on and only on an unmetered network (while there is
 * none, the state says WaitingForWifi and the download starts by itself when Wi-Fi comes; one that was running when Wi-Fi went
 * away stops and waits again). The archive is thrown away unless its size and SHA-256 are the spec's; it is unpacked into
 * `<name>.unpacking` keeping only what the spec keeps (TarUnpack), that folder is renamed to `<name>` only when every file the
 * engine opens is there, and the ".ok" file holding the SHA-256 is written last, so a half model is never seen as ready. The
 * archive is deleted whatever happened, except that a download that stopped halfway (the network, or Wi-Fi going away) is kept
 * as a ".part" file to be finished later, which `download` must be able to do (RangeDownload). `download(url, file, progress)` is RangeDownload::download.
 */
class TtsModelFile(
    private val root: File,
    private val spec: TtsModelSpec,
    private val download: suspend (String, File, (Long) -> Unit) -> Unit,
    private val unmetered: Unmetered,
    private val scope: CoroutineScope,
    private val freeSpace: (File) -> Long = { dir -> generateSequence(dir) { it.parentFile }.firstOrNull { it.exists() }?.usableSpace ?: 0L },
    /** Where the archive is checked and unpacked (not on the main thread). */
    private val io: CoroutineContext = Dispatchers.IO,
) {
    private val _state = MutableStateFlow<TtsModelState>(if (ready()) TtsModelState.Ready else TtsModelState.Missing)
    val state: StateFlow<TtsModelState> = _state

    private var job: Job? = null

    /** Counts the times the model's folder was replaced or removed: an engine loaded from an earlier folder is stale. */
    @Volatile var generation = 0
        private set

    fun folder(): File = File(root, spec.name)

    /** Samples per second of the voice. */
    val sampleRate: Int get() = spec.sampleRate

    /** The model's folder is there with every file the engine opens, and its ".ok" file holds the SHA-256 this app expects. */
    fun ready(): Boolean = runCatching {
        File(folder(), OK).readText().trim() == spec.sha256 && needed().all { nonEmpty(File(folder(), it)) }
    }.getOrDefault(false)

    private fun needed() = listOf(spec.model, spec.voices, spec.tokens, spec.dataDir, spec.lexiconUs, spec.lexiconZh)

    private fun nonEmpty(file: File) = if (file.isDirectory) file.list().orEmpty().isNotEmpty() else file.length() > 0

    /** The files the engine opens, or null while the model is not ready. */
    fun paths(): TtsPaths? {
        if (!ready()) return null
        val f = folder()
        return TtsPaths(
            File(f, spec.model).path, File(f, spec.voices).path, File(f, spec.tokens).path, File(f, spec.dataDir).path,
            listOf(spec.lexiconUs, spec.lexiconZh).joinToString(",") { File(f, it).path },
        )
    }

    /** The space the download and its unpacking need: the archive, and about as much again for what it holds. */
    private fun spaceNeeded() = spec.bytes * 2

    /**
     * Wait for an unmetered network if there is none, then download, check and unpack the model. Throws
     * BuddyError("model_failed", …) with the state at Failed, and leaves nothing half-done.
     */
    suspend fun fetch() {
        if (ready()) { _state.value = TtsModelState.Ready; return }
        while (true) {
            if (!unmetered.now()) {
                _state.value = TtsModelState.WaitingForWifi
                awaitUnmetered()
            }
            try {
                attempt()
                return
            } catch (e: LostWifi) {
                continue // the network changed while it was coming: wait for an unmetered one and start again
            } catch (e: CancellationException) {
                _state.value = TtsModelState.Missing
                throw e
            }
        }
    }

    private suspend fun awaitUnmetered() {
        val changed = MutableStateFlow(0)
        val stop = unmetered.watch { changed.value++ }
        try {
            changed.first { unmetered.now() }
        } finally {
            stop()
        }
    }

    private class LostWifi : IOException("the unmetered network went away")

    private suspend fun attempt() {
        val part = File(root, "${spec.file}.part")
        val side = File(root, "${spec.name}.unpacking")
        var failure = TtsFailure.NETWORK
        var keepPart = false // a download that stopped is finished later (RangeDownload); anything else is thrown away
        try {
            root.mkdirs()
            side.deleteRecursively()
            if (part.length() >= spec.bytes) part.delete() // a part that is not a part (finished, or too big) starts again
            if (freeSpace(root) < spaceNeeded() - part.length()) {
                failure = TtsFailure.SPACE
                throw BuddyError("model_failed", "There is not enough space on your phone for the natural voice.")
            }
            _state.value = TtsModelState.Getting((part.length() * 90 / spec.bytes).toInt().coerceIn(0, 90))
            try {
                download(spec.url, part) { got ->
                    if (!unmetered.now()) throw LostWifi() // never go on over mobile data
                    if (spec.bytes > 0) _state.value = TtsModelState.Getting((got * 90 / spec.bytes).toInt().coerceIn(0, 90))
                }
            } catch (e: CancellationException) {
                throw e // the person turned the voice off: what came is thrown away
            } catch (e: LostWifi) {
                keepPart = true
                throw e
            } catch (e: IOException) {
                keepPart = true
                if (!unmetered.now()) throw LostWifi()
                throw e
            }
            if (part.length() != spec.bytes || withContext(io) { sha256(part) } != spec.sha256) {
                failure = TtsFailure.CHECKSUM
                throw BuddyError("model_failed", "The natural voice download was damaged.")
            }
            failure = TtsFailure.UNPACK
            _state.value = TtsModelState.Unpacking
            try {
                withContext(io) { TarUnpack.unpack(part, side, spec.keep, spec.keepSuffixes) }
            } catch (e: BuddyError) {
                throw e
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                throw BuddyError("model_failed", "The natural voice would not unpack.")
            }
            if (!needed().all { nonEmpty(File(side, it)) }) throw BuddyError("model_failed", "The natural voice is missing a file.")
            val target = folder()
            target.deleteRecursively()
            if (!side.renameTo(target)) throw BuddyError("model_failed", "Couldn't save the natural voice.")
            File(target, OK).writeText(spec.sha256) // the last thing written: the folder is the model only now
            generation++
            _state.value = TtsModelState.Ready
        } catch (e: LostWifi) {
            throw e
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            _state.value = TtsModelState.Failed(failure)
            folder().takeIf { !ready() }?.deleteRecursively()
            throw e as? BuddyError ?: BuddyError("model_failed", "Couldn't get the natural voice.")
        } finally {
            if (!keepPart) part.delete()
            side.deleteRecursively()
        }
    }

    /** fetch() in the background, one at a time; a failure is logged (its kind only) and the state says Failed. */
    fun fetchInBackground() {
        synchronized(this) { if (job?.isActive == true) return }
        val started = scope.launch {
            try {
                fetch()
            } catch (e: BuddyError) {
                try { Log.w("Buddy", "natural voice model: ${(_state.value as? TtsModelState.Failed)?.why?.kind ?: e.code}") } catch (_: Throwable) {}
            }
        }
        synchronized(this) { job = started }
    }

    /** Stops a download that is coming or waiting, and throws away what it had. */
    fun cancel() {
        synchronized(this) { job?.cancel(); job = null }
        if (_state.value !is TtsModelState.Ready) _state.value = TtsModelState.Missing
    }

    /** Deletes the model (frees its space) and stops any download. */
    fun remove() {
        cancel()
        folder().deleteRecursively()
        generation++
        _state.value = TtsModelState.Missing
    }

    private fun sha256(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) { val n = input.read(buf); if (n < 0) break; md.update(buf, 0, n) }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    private companion object { const val OK = ".ok" }
}
