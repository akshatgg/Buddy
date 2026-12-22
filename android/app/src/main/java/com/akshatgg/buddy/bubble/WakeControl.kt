package com.akshatgg.buddy.bubble

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.voice.AudioFocusDucking
import com.akshatgg.buddy.voice.AudioRecordSource
import com.akshatgg.buddy.voice.Conversation
import com.akshatgg.buddy.voice.HearingEars
import com.akshatgg.buddy.voice.HearingFailed
import com.akshatgg.buddy.voice.HearingListener
import com.akshatgg.buddy.voice.HearingRules
import com.akshatgg.buddy.voice.SherpaParts
import com.akshatgg.buddy.voice.TurnEnd
import com.akshatgg.buddy.voice.WakeTokens
import com.akshatgg.buddy.voice.MicBus
import com.akshatgg.buddy.voice.MyVoiceRules
import com.akshatgg.buddy.voice.runWithin
import com.akshatgg.buddy.voice.Spotters
import com.akshatgg.buddy.voice.VoiceWords
import com.akshatgg.buddy.voice.WakeEvent
import com.akshatgg.buddy.voice.WakeListener
import com.akshatgg.buddy.voice.WakeRules
import com.akshatgg.buddy.voice.WakeSituation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import java.io.File

private const val SETTLE_MS = 400L // after Buddy has finished speaking, before the conversation's window listens (the 500 ms of quiet before it is on top)

/**
 * Runs the wake listener inside the bubble's microphone service, while WakeRules say it may listen, and lets go of the
 * microphone while a call, another app's recording, Buddy's own 🎤 or a hands-free turn needs it. Runs on the service's
 * (main) scope; the listening itself on Dispatchers.IO. `refresh()` looks at everything again: the switch, the name, the
 * model, the sign-in.
 *
 * Two engines listen: Buddy's sharper ears (HearingListener: sherpa-onnx's keyword spotter, voice detector and name
 * recognizer) when their 4.5 MB model is there, and Vosk (WakeListener) when it is not, or when the ears will not load or
 * break twice in a minute (HearingHealth). The model is fetched in the background while the switch is on; when it arrives
 * the listening moves to the sharper ears by itself. Both give the same events and follow the same rules.
 *
 * Conversation mode (the sharper ears only, and while "Keep listening after I answer" is on): when a request that began with the
 * wake phrase has been answered and said, the window opens for two minutes, the face listens, and a voice with no wake phrase is
 * a request too (HearingListener's FollowUp). Each answered turn starts the window again; a goodbye ("thanks", "bas karo") ends
 * it; talk that is not for Buddy leaves it as it was. Other sound is lowered while a request is listened to (AudioFocus) and
 * is always put back before Buddy answers, or when the listening stops any way.
 */
class WakeControl(
    private val context: Context,
    private val graph: AppGraph,
    private val scope: CoroutineScope,
    private val chatBusy: () -> Boolean = { false }, // the hands-free chat is still answering
    private val canAsk: () -> Boolean = { false }, // a wake with nothing after it may be answered with "Yes?"
    private val ask: suspend () -> Unit = {},
    private val onRequest: suspend (ByteArray?, String?, Boolean, Boolean) -> TurnEnd, // the recording, or the words written down early; whether it came with no wake phrase; whether that was a short voice
) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var job: Job? = null
    private var watching: Job? = null
    private var micService = false
    @Volatile private var silenced = false
    @Volatile private var turnRunning = false
    private var recordingCallback: AudioManager.AudioRecordingCallback? = null
    @Volatile private var followOn = false // the sharper ears listen with conversation mode now

    /** The window after an answer; its end gives the listening face back. */
    private val conversation = Conversation(scope, onEnd = { if (!turnRunning) BubbleBus.mood(Mood.IDLE) })

    /** Lowers other apps' sound while a request is listened to (Settings: "Lower other sound while I listen"). */
    private val duck by lazy { AudioFocusDucking.of(audio, enabled = { graph.settings.lowerSoundOn }) }

    /** The service is a microphone one now: listening may begin. */
    fun start() {
        micService = true
        if (watching == null) {
            watching = scope.launch { // the model arriving, or a sign-in or sign-out, changes what may be done
                // the first value of each is what start() looks at itself below
                launch { graph.voiceModel.state.drop(1).distinctUntilChanged().collect { refresh() } }
                launch { graph.hearingModel.state.drop(1).distinctUntilChanged().collect { refresh() } }
                launch { graph.account.user.drop(1).distinctUntilChanged().collect { refresh() } }
            }
        }
        watchRecordings()
        refresh()
    }

    /** The service is no longer a microphone one (or ends): everything stops. */
    fun stop() {
        micService = false
        watching?.cancel(); watching = null
        job?.cancel(); job = null
        conversation.end()
        duck.restore()
        unwatchRecordings()
    }

    /**
     * Looks at the situation again: starts listening, with the phrases of the name now, or stops. With `testMs` (Settings'
     * Test it) it only listens for wakes for that long, tells BubbleBus of each, takes no request, and then goes on as before.
     * With `clips` too (setting up "Only my voice") it listens for `only` and gives no voice check: each phrase's audio goes
     * to BubbleBus.clips instead, to learn the owner's voice from.
     */
    fun refresh(testMs: Long? = null, only: List<String>? = null, clips: Boolean = false) {
        job?.cancel(); job = null
        job = scope.launch {
            val situation = WakeSituation(
                wakeOn = graph.settings.wakeOn,
                buddyOn = graph.settings.buddyOn,
                signedIn = graph.account.isSignedIn(),
                voiceOn = runCatching { graph.cloud.voiceOn() }.getOrDefault(false),
                micAllowed = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED,
                modelReady = graph.voiceModel.ready() || graph.sharperEars(), // either engine can listen
                micService = micService,
            )
            // The sharper ears' model is small (4.5 MB): fetched in the background whenever it is wanted and not there, and the
            // listening moves to them when it arrives (the hearing model's state is watched in start()).
            if (situation.wakeOn && situation.signedIn && situation.micAllowed && !graph.hearingModel.ready() && !graph.hearingHealth.gaveUp) {
                graph.hearingModel.fetchInBackground()
            }
            if (!WakeRules.listen(situation)) { conversation.end(); return@launch }
            if (!graph.settings.wakeFollowOn) conversation.end() // turned off in Settings: the open window closes
            // "Only my voice": the check on each wake phrase (normal listening and Test it, not setup). Warmed now, so that
            // the first wake does not wait for the engine to load.
            val checkVoice = graph.settings.myVoiceOn && !clips
            if (checkVoice) {
                // the voice-check model is fetched again if it is gone (it is never backed up); until then every wake is a no
                if (!graph.speakerModel.ready()) graph.speakerModel.fetchInBackground()
                launch(Dispatchers.IO) { graph.embedder.warm() }
            }
            val check: ((ShortArray?) -> Boolean)? =
                if (checkVoice) { clip -> runWithin(MyVoiceRules.CHECK_MS) { graph.myVoice.allows(clip) } ?: false } else null
            if (testMs == null) {
                listen(only, testOnly = false, check = check)
            } else {
                kotlinx.coroutines.withTimeoutOrNull(testMs) { listen(only, testOnly = true, check = check, clips = clips) }
                refresh()
            }
        }
    }

    /** What the Mac logs for each step of a wake: milliseconds only, never a word or a sound. */
    private fun timing(what: String, since: Long) {
        Log.i("Buddy", "wake-timing: $what ${maxOf(0L, SystemClock.elapsedRealtime() - since)}ms")
    }

    private suspend fun listen(only: List<String>?, testOnly: Boolean, check: ((ShortArray?) -> Boolean)?, clips: Boolean = false) {
        var woken = false // woke, no request handed over yet: stopped now, the listening face must not stay
        var wokeAt = 0L
        val askYes: suspend () -> Unit = {
            timing("wake -> \"Yes?\" asked for", wokeAt) // the voice check and the checks before it
            ask()
        }
        val onEvent: suspend (WakeEvent) -> Unit = { event ->
            when (event) {
                is WakeEvent.Woke -> if (clips) BubbleBus.clip(event.phrase) else if (testOnly) BubbleBus.woke() else { woken = true; wokeAt = SystemClock.elapsedRealtime(); BubbleBus.mood(Mood.LISTENING) }
                WakeEvent.NotYou -> BubbleBus.notYou()
                is WakeEvent.Request -> { woken = false; turn(event.wav, event.words, follow = false, short = false, wokeAt) }
                // A voice with no wake phrase in the quiet after an answer: nobody woke Buddy
                is WakeEvent.FollowUp -> turn(event.wav, event.words, follow = true, short = event.short, 0L)
            }
        }
        try {
            kotlinx.coroutines.withContext(Dispatchers.IO) {
                while (true) {
                    val sharper = if (graph.sharperEars()) sharperListener(only, testOnly, check, askYes) else null
                    followOn = sharper != null && !testOnly && only == null && graph.settings.wakeFollowOn
                    if (sharper == null) {
                        conversation.end() // Vosk cannot hear a voice with no phrase: as on the Mac, no conversation mode
                        vosk(only, testOnly, check, askYes).run(onEvent)
                        break
                    }
                    try {
                        Log.i("Buddy", "wake: listening with the sharper ears")
                        sharper.run(onEvent)
                        break
                    } catch (e: HearingFailed) {
                        // Once more at once; the second failure within a minute leaves Vosk to listen until Buddy restarts.
                        Log.w("Buddy", "wake: the sharper ears stopped (${e.what})")
                        graph.hearingHealth.failed()
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: EarsFailed) {
            Log.w("Buddy", "wake: no model to listen with")
            BubbleBus.say(VoiceWords.WakeLines.EARS_FAILED)
        } catch (e: Exception) {
            Log.w("Buddy", "wake: stopped (${e.javaClass.simpleName})")
        } finally {
            duck.restore() // however the listening ended (switched off, stopped, an error), other sound is back
            if (woken) BubbleBus.mood(Mood.IDLE)
        }
    }

    /**
     * A request handed over (after the wake phrase, or with none in conversation mode): answered by the chat, and the window of the
     * conversation follows what came of it. The microphone stays let go of until Buddy has finished speaking.
     */
    private suspend fun turn(wav: ByteArray?, words: String?, follow: Boolean, short: Boolean, since: Long) {
        turnRunning = true
        BubbleBus.mood(Mood.THINKING) // written down, then answered
        val began = SystemClock.elapsedRealtime()
        try {
            if (!follow) timing("wake -> request handed over", since) // a follow-up's own timings are the listener's
            val end = onRequest(wav, words, follow, short)
            if (follow) timing("follow-up request -> answered and said", began)
            conversation.turnEnded(end, follow, followOn) // each answered turn starts the window again
            // the chat answers (and speaks) after the request is handed over: the microphone stays
            // let go of until it is quiet again
            WakeRules.untilQuiet { chatBusy() || MicBus.busy.value > 0 }
            if (conversation.on) delay(SETTLE_MS) // Buddy's own voice has died away before the window listens
        } finally {
            turnRunning = false
            BubbleBus.mood(if (conversation.on) Mood.LISTENING else Mood.IDLE) // the face listens while the window is open
        }
    }

    /** The wake listener of Vosk, over the grammar of the phrases it can hear. */
    private fun vosk(only: List<String>?, testOnly: Boolean, check: ((ShortArray?) -> Boolean)?, askYes: suspend () -> Unit) = WakeListener(
        mic = { AudioRecordSource() },
        spotters = Spotters { grammar -> (runCatching { graph.spotters.get() }.getOrNull() ?: throw EarsFailed()).make(grammar) },
        phrases = only ?: VoiceWords.wakePhrases(graph.settings.buddyName, graph.shared.voiceModelMissing),
        paused = ::paused,
        silenced = { silenced },
        testOnly = testOnly,
        check = check,
        canAsk = canAsk,
        ask = askYes,
        // Early writing down: only after the wake (the listener's own rule), and only while Buddy is on and the chat is free.
        early = { wav -> graph.cloud.transcribe(wav, "audio/wav") },
        mayEarly = { graph.settings.buddyOn && !chatBusy() && !silenced },
        duck = duck,
    )

    /**
     * The wake listener of the sharper ears: "hey <name>" and "hey buddy" for the keyword spotter (any name, cut into the model's word
     * pieces), the bare names for the recognizer. Null when their model is not there or no phrase can be written in its pieces.
     */
    private fun sharperListener(only: List<String>?, testOnly: Boolean, check: ((ShortArray?) -> Boolean)?, askYes: suspend () -> Unit): HearingListener? {
        val paths = graph.hearingModel.paths() ?: return null
        val phrases = only ?: HearingRules.wakeSpotPhrases(graph.settings.buddyName)
        val names = phrases.filter { it.trim().split(Regex("\\s+")).size == 1 }
        val keywords = runCatching { WakeTokens.keywordsText(phrases - names.toSet(), graph.wakeVocab) }.getOrNull() ?: return null
        if (keywords.kept.isEmpty()) return null
        return HearingListener(
            mic = { AudioRecordSource(bufferSamples = 16_000) }, // a second of sound is kept for us while the ears work on a chunk
            ears = { HearingEars(SherpaParts(paths, File(context.cacheDir, "hearing")), keywords.text, names.map { WakeTokens.labelOf(it) }) },
            phrases = keywords.kept + names,
            paused = ::paused,
            silenced = { silenced },
            testOnly = testOnly,
            check = check,
            canAsk = canAsk,
            ask = askYes,
            early = { wav -> graph.cloud.transcribe(wav, "audio/wav") },
            mayEarly = { graph.settings.buddyOn && !chatBusy() && !silenced },
            follow = if (graph.settings.wakeFollowOn && !testOnly && only == null) conversation else null,
            duck = duck,
            note = { line -> Log.i("Buddy", "wake-timing: $line") },
        )
    }

    private fun paused(): Boolean {
        val mode = audio.mode
        val inCall = mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION || mode == AudioManager.MODE_RINGTONE
        return WakeRules.paused(inCall, MicBus.busy.value, turnRunning)
    }

    /** Android 10+ tells an app when its own recording is silenced because another app (a call) took the microphone. */
    private fun watchRecordings() {
        if (Build.VERSION.SDK_INT < 29 || recordingCallback != null) return
        val callback = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
                silenced = configs.any { it.isClientSilenced }
            }
        }
        audio.registerAudioRecordingCallback(callback, Handler(Looper.getMainLooper()))
        recordingCallback = callback
    }

    private fun unwatchRecordings() {
        recordingCallback?.let { audio.unregisterAudioRecordingCallback(it) }
        recordingCallback = null
        silenced = false
    }
}

/** The on-device model is not there (or would not load) when the listener needs a recognizer. */
private class EarsFailed : RuntimeException()
