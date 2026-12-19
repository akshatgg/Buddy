package com.akshatgg.buddy.voice

import com.akshatgg.buddy.store.AppSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** What Settings shows under the Natural voice switch. `line` is empty when there is nothing to say. */
data class NaturalSection(
    val on: Boolean,
    /** The model is there (the voice picker and Remove show). */
    val ready: Boolean,
    val line: String,
    /** The line is bad news (a failure), not a wait. */
    val problem: Boolean,
)

/** The words of the natural voice's Settings row (the Mac's natural-voice.js says the same things). */
object NaturalLines {
    const val LABEL = "Natural voice"
    fun about(mb: Int) = "A more natural voice that works without the internet. It is about $mb MB, and Buddy gets it on Wi-Fi only."
    const val WAITING = "Waiting for Wi-Fi to get the natural voice…"
    fun getting(percent: Int) = "Getting the natural voice… $percent%"
    const val ALMOST = "Getting the natural voice… almost done"
    const val FAILED = "Couldn't get the natural voice. Buddy uses the phone's voice. Switch it off and on to try again."
    fun noSpace(mb: Int) = "There isn't enough space on your phone for the natural voice (about $mb MB). Buddy uses the phone's voice."
    const val BROKEN = "The natural voice stopped working. Buddy uses the phone's voice. Switch it off and on to try again."
    const val VOICE = "Natural voice"
    const val REMOVE = "Remove"
    const val PLAY = "Play"
}

/**
 * Whether Buddy speaks with its natural voice (Kokoro), and why not when it does not: the person's switch and choice
 * (AppSettings.naturalVoiceOn and naturalVoice), the model (TtsModelFile), and what went wrong (AppSettings.naturalFailure, the
 * Mac's naturalFailure). The speaker asks `usable()` before each line and falls back to the phone's own voice when it is false.
 *
 * A download that failed is not started again by itself for a day, and one whose checksum was wrong never is; switching the
 * voice off and on forgets any failure and tries now. An engine that would not start ("load") is not tried again until then.
 */
class NaturalVoice(
    private val settings: AppSettings,
    val model: TtsModelFile,
    val voices: List<TtsVoice>,
    private val defaultVoice: String,
    private val mb: Int,
    scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
) {
    @Volatile private var loading = false
    @Volatile private var brokenThisRun = false
    private val _section = MutableStateFlow(section())
    val sectionFlow: StateFlow<NaturalSection> = _section.asStateFlow()

    init {
        scope.launch {
            model.state.collect { st ->
                if (st is TtsModelState.Failed) record(st.why.kind)
                else if (st is TtsModelState.Ready && failureKind() in DOWNLOAD_FAILURES) record(null)
                refresh()
            }
        }
    }

    val on: Boolean get() = settings.naturalVoiceOn

    /** The voice chosen, or the default one when none is or the one chosen is no longer on offer. */
    fun voice(): TtsVoice =
        voices.firstOrNull { it.id == settings.naturalVoice } ?: voices.first { it.id == defaultVoice }

    fun setVoice(id: String) {
        settings.naturalVoice = id.takeIf { v -> voices.any { it.id == v } }
        refresh()
    }

    /** Switched on, the model is there, and nothing went wrong that stops it: the speaker may use it. */
    fun usable(): Boolean = on && model.ready() && !stopped()

    /** The engine would not start (kept until the switch is turned off and on), or stopped while speaking in this run. */
    private fun stopped(): Boolean = brokenThisRun || (failureKind() == "load" && !loading)

    /** The kind of failure kept, or null. */
    fun failureKind(): String? = settings.naturalFailure?.substringBefore('@')

    private fun failureAt(): Long? = settings.naturalFailure?.substringAfter('@', "")?.toLongOrNull()

    private fun record(kind: String?) {
        settings.naturalFailure = kind?.let { "$it@${now()}" }
    }

    /** The engine is starting: a start that kills the process leaves "load" behind, and the voice stays off until it is switched. */
    fun loadStarted() { loading = true; record("load") }

    fun loadEnded(ok: Boolean) {
        loading = false
        if (ok) { if (failureKind() == "load") record(null) } else record("load")
        refresh()
    }

    /** The engine stopped while speaking: the phone's voice takes over for the rest of this run. */
    fun generateFailed() {
        brokenThisRun = true
        record("generate")
        refresh()
    }

    /**
     * The switch. On: failures are forgotten and the model is fetched if it is not there (on Wi-Fi); off: a download that is
     * coming stops (the model stays on the phone; Remove deletes it).
     */
    fun setOn(on: Boolean) {
        settings.naturalVoiceOn = on
        if (on) {
            brokenThisRun = false
            record(null)
            if (!model.ready()) model.fetchInBackground()
        } else {
            model.cancel()
        }
        refresh()
    }

    /** Fetches the model in the background when the voice is on and it is not there (app start), unless a failure says to wait. */
    fun getModel() {
        if (!on || model.ready()) return
        val state = model.state.value
        if (state is TtsModelState.WaitingForWifi || state is TtsModelState.Getting || state is TtsModelState.Unpacking) return
        val kind = failureKind()
        if (kind == "load") return
        if (kind == "checksum") return
        val at = failureAt()
        if (kind != null && at != null && now() - at < RETRY_MS) return
        model.fetchInBackground()
    }

    /** Remove: the model is deleted (its space is free again) and the voice goes off. */
    fun remove() {
        settings.naturalVoiceOn = false
        record(null)
        brokenThisRun = false
        model.remove()
        refresh()
    }

    fun refresh() { _section.value = section() }

    /** What Settings says now. */
    fun section(): NaturalSection {
        if (!on) return NaturalSection(on = false, ready = model.ready(), line = "", problem = false)
        val ready = model.ready()
        if (ready && stopped()) return NaturalSection(true, true, NaturalLines.BROKEN, problem = true)
        return when (val st = model.state.value) {
            TtsModelState.Ready -> NaturalSection(true, true, "", false)
            TtsModelState.WaitingForWifi -> NaturalSection(true, false, NaturalLines.WAITING, false)
            is TtsModelState.Getting -> NaturalSection(true, false, NaturalLines.getting(st.percent), false)
            TtsModelState.Unpacking -> NaturalSection(true, false, NaturalLines.ALMOST, false)
            is TtsModelState.Failed ->
                NaturalSection(true, false, if (st.why == TtsFailure.SPACE) NaturalLines.noSpace(mb * 2) else NaturalLines.FAILED, true)
            TtsModelState.Missing ->
                // failed on an earlier run, or just not started yet
                if (failureKind() in DOWNLOAD_FAILURES) NaturalSection(true, false, NaturalLines.FAILED, true)
                else NaturalSection(true, ready, "", false)
        }
    }

    private companion object {
        const val RETRY_MS = 24 * 60 * 60 * 1000L // a download that failed is not tried again by itself for a day
        val DOWNLOAD_FAILURES = setOf("network", "checksum", "unpack", "space")
    }
}
