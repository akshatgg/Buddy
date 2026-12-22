package com.akshatgg.buddy.voice

import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper

/**
 * Other sound (music, a video) is lowered while Buddy listens to a request, so that it does not drown the person out, and is
 * put back before Buddy answers or when the listening ends any way (src/main/duck.js). `lower` and `restore` may be called in
 * any order and any number of times: `restore` with nothing lowered does nothing, and it never throws.
 */
interface Ducking {
    fun lower()
    fun restore()

    /** Runs `block` with other sound lowered, and puts it back however the block ends (an error and a cancellation included). */
    suspend fun <T> lowered(block: suspend () -> T): T {
        lower()
        try {
            return block()
        } finally {
            restore()
        }
    }

    companion object {
        val NONE: Ducking = object : Ducking {
            override fun lower() {}
            override fun restore() {}
        }
    }
}

/**
 * Ducking by Android's audio focus: a transient request that "may duck" asks the apps that play to turn down (most media apps
 * lower to about a fifth, and put themselves back when the focus is given up), and Buddy's own voice is not affected. The other
 * choice, AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE, would stop the music for the whole listening, which is not the Mac's "lower to a
 * quarter, put back exactly": MAY_DUCK keeps it playing, and an app that pauses instead of ducking is what that app chooses.
 *
 * Like the Mac, a duck that is never restored ends by itself (`maxMs`, 45 s: a request is at most 30 s long), and it is only
 * done while `enabled()` (Settings' "Lower other sound while I listen"). `focus` is Android's: the real one is AudioManager.
 */
class AudioFocusDucking(
    private val focus: FocusPort,
    private val enabled: () -> Boolean = { true },
    private val later: (Long, () -> Unit) -> Cancel = ::onMainThreadLater,
    private val maxMs: Long = MAX_DUCK_MS,
) : Ducking {
    /** What the audio system is asked: take the focus (true when given) and give it up. */
    interface FocusPort {
        fun request(): Boolean
        fun abandon()
    }

    fun interface Cancel { fun cancel() }

    private var held = false
    private var timer: Cancel? = null

    @Synchronized override fun lower() {
        if (held || !enabled()) return
        held = runCatching { focus.request() }.getOrDefault(false)
        if (held) timer = runCatching { later(maxMs) { restore() } }.getOrNull()
    }

    @Synchronized override fun restore() {
        runCatching { timer?.cancel() }
        timer = null
        if (!held) return
        held = false
        runCatching { focus.abandon() }
    }

    companion object {
        private fun onMainThreadLater(ms: Long, run: () -> Unit): Cancel {
            val handler = Handler(Looper.getMainLooper())
            val task = Runnable { run() }
            handler.postDelayed(task, ms)
            return Cancel { handler.removeCallbacks(task) }
        }

        const val MAX_DUCK_MS = 45_000L

        /** The phone's: a transient focus request that may duck, for an assistant's speech. */
        fun of(audio: AudioManager, enabled: () -> Boolean): AudioFocusDucking = AudioFocusDucking(object : FocusPort {
            private val request: AudioFocusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setWillPauseWhenDucked(false)
                .setOnAudioFocusChangeListener { } // nothing is played here: whatever happens to the focus changes nothing
                .build()

            override fun request(): Boolean = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            override fun abandon() { audio.abandonAudioFocusRequest(request) }
        }, enabled)
    }
}
