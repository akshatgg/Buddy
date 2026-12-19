package com.akshatgg.buddy.voice

import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.yield

/**
 * Listens to the microphone all the time for the wake phrases with Buddy's sharper ears (HearingEars: sherpa-onnx's keyword
 * spotter, Silero VAD and the bare-name recognizer), and nothing else; nothing is sent anywhere. It does what WakeListener does
 * with Vosk, with the same events and the same rules, and the same request after the wake (RequestTaker): "Hey Buddy" and "Hey
 * <name>" are spotted as they end, a bare name is read by the recognizer, and the voice detector then says whether the request
 * follows in the same breath ("Hey Buddy open chrome": the request starts where the phrase ended) or Buddy asks "Yes?".
 * The last 25 s are kept in memory only. Time is counted in samples. Used from one coroutine; the caller picks a thread that
 * may block (Dispatchers.IO). `ears()` makes the ears when the microphone is first opened (HearingFailed when they cannot load);
 * they stay loaded while the microphone is let go of for a call or a turn.
 * `note` gets the timing lines of a wake, numbers only: never a word or a sound.
 *
 * "Only my voice" (`check`) runs on a thread of its own: the microphone goes on being read into the kept sound while it works,
 * so a request said in the same breath is not lost to the microphone's buffer. The request begins a little before the phrase
 * (FOLLOW.START_PAD_MS), because the end of a spotted phrase is a guess; what was said is cleaned of the phrase afterwards.
 *
 * Conversation mode: while `follow` is open (an answered turn began it), a voice with no wake phrase is a request too: recorded
 * from a little before it began until quiet (FOLLOW timing; written down early like any request), handed over as FollowUp when
 * it was a voice of 200 ms at least (flagged `short` under 600 ms) and the owner's, dropped otherwise. A wake phrase in the first 1.8 s of it is a wake instead.
 * Other sound is lowered (`duck`) while a request is listened to, and put back before it is handed over, however it ended.
 */
class HearingListener(
    private val mic: () -> PcmSource,
    private val ears: () -> HearingEars,
    private val phrases: List<String>,
    private val paused: () -> Boolean = { false }, // a call, MicBus busy, a hands-free turn: the mic is let go of
    private val silenced: () -> Boolean = { false }, // another app records: the mic stays open (it reads zeros), nothing is fed
    private val testOnly: Boolean = false, // Settings' "Test it": a Woke for each wake, no request
    // "Only my voice": whether the phrase's own audio (null when too short) is the owner's. A no is silence.
    private val check: ((ShortArray?) -> Boolean)? = null,
    // A wake with nothing said after it: when canAsk() (not busy), the microphone is let go of, ask() says "Yes?" out loud, and
    // only then is the microphone started again for the request, so Buddy's own voice is never in it.
    private val canAsk: () -> Boolean = { false },
    private val ask: suspend () -> Unit = {},
    // Early writing down (VoiceEarly), only after the wake and only while `mayEarly()`. Null: none.
    private val early: (suspend (ByteArray) -> String)? = null,
    private val mayEarly: () -> Boolean = { true },
    private val follow: Conversation? = null, // null: no conversation mode (Test it, setting up "Only my voice")
    private val duck: Ducking = Ducking.NONE,
    private val checkOn: kotlin.coroutines.CoroutineContext = kotlinx.coroutines.Dispatchers.Default, // where the voice check runs
    private val now: () -> Long = System::currentTimeMillis,
    private val note: (String) -> Unit = {},
) {
    private companion object {
        const val CHUNK = 1_600 // 100 ms
        const val KEEP_SAMPLES = 25 * Wav.RATE
        const val RETRY_MS = 5_000L
        const val PAUSED_MS = 1_000L
        const val AFTER_YES_MS = 250L // quiet after "Yes?", so its tail is not heard
        const val NO_FOLLOW = -1L
        const val FOLLOW_PRE_ROLL = HearingRules.FOLLOW.PRE_ROLL_MS.toLong() * HearingRules.SAMPLES_PER_MS
    }

    private val taker = RequestTaker(early, mayEarly, duck)

    /** Listens until cancelled: each wake gives Woke, then (unless testOnly) Request. Throws HearingFailed when the ears break. */
    suspend fun run(on: suspend (WakeEvent) -> Unit) = coroutineScope {
        val chunk = ShortArray(CHUNK)
        var source: PcmSource? = null
        var hearing: HearingEars? = null
        var kept = PcmKeeper(KEEP_SAMPLES)
        var total = 0L // samples read since the microphone started
        var turn = SpotTurn(phrases, KEEP_SAMPLES.toLong())
        var spotAt = 0L
        var work = 0L // the time the ears took for the chunks of this run, to say if they keep up with the sound
        var worst = 0L
        var chunks = 0
        // Conversation mode: a voice with no wake phrase in the quiet after an answer. `followFrom`: the voice that counts begins at
        // this sample or after (set when the window is first seen open on a microphone: nothing from before it is for Buddy).
        var followFrom = NO_FOLLOW
        var followReq: FollowRequest? = null
        var followEarly: Early? = null

        /** The voice in the quiet is let go of (it ended, was not a request, or the microphone was): its early words and the lowered sound too. */
        fun endFollow() {
            followEarly?.cancel()
            followEarly = null
            followReq = null
            duck.restore()
        }

        fun release() {
            runCatching { source?.stop() }
            source = null
            kept = PcmKeeper(KEEP_SAMPLES); total = 0
            turn = SpotTurn(phrases, KEEP_SAMPLES.toLong())
            endFollow()
            followFrom = NO_FOLLOW
        }

        /** Gives the ears a chunk that was just read (`n` samples of `chunk`), keeps it and counts it. Null: the ears had no answer. */
        fun feed(n: Int): EarsHeard? {
            val from = total
            total += n
            kept.add(chunk, n)
            val t0 = now()
            val heard = hearing!!.pcm(from, chunk, n) ?: return null
            val took = now() - t0
            work += took; chunks++; if (took > worst) worst = took
            turn.vad(heard.vadFrom, heard.flags)
            return heard
        }

        /** What the quiet after an answer makes of the sound so far: nothing, or a request with no wake phrase. */
        suspend fun followStep() {
            val window = follow
            if (window == null || !window.on || testOnly) { if (followReq != null) endFollow(); return }
            if (followFrom == NO_FOLLOW) followFrom = 0
            var req = followReq
            if (req == null) {
                if (turn.waiting) return // a wake phrase was just heard: it decides first
                val onset = turn.history.speechOnsetSince(followFrom) ?: return
                val begin = maxOf(followFrom, onset - FOLLOW_PRE_ROLL, total - KEEP_SAMPLES, 0L)
                // With "Only my voice" on nothing is sent before the voice is checked, so there is no early writing down: the recording
                // goes after the check (the Mac's early run asks the check first too).
                val writer = early?.takeIf { check == null }?.let { write ->
                    Early(this@coroutineScope, snapshot = { if (mayEarly()) Wav.of(kept.from(begin)) else null }, transcribe = write, minSpeechMs = HearingRules.FOLLOW.MIN_SPEECH_MS.toLong())
                }
                req = FollowRequest(begin, writer)
                followReq = req
                followEarly = writer
                duck.lower() // a voice began a request in the quiet: other sound goes down for it
            }
            val verdict = req.feed(turn.history, followEarly?.peekText())
            when (verdict) {
                FollowRequest.Verdict.LISTEN -> return
                FollowRequest.Verdict.DROP -> {
                    note("follow: voice dropped (${(req.speechMs).toLong()}ms of voice), listening on")
                    followFrom = maxOf(followFrom, req.fedUpTo)
                    endFollow()
                }
                FollowRequest.Verdict.SEND, FollowRequest.Verdict.SHORT -> {
                    val short = verdict == FollowRequest.Verdict.SHORT
                    note("follow: ${if (short) "short request" else "request"} heard (${req.speechMs.toLong()}ms of voice, ${(req.fedUpTo - req.from) / HearingRules.SAMPLES_PER_MS}ms long)")
                    val clip = kept.range(req.from, req.from + HearingRules.FOLLOW.VOICE_CLIP_MS.toLong() * HearingRules.SAMPLES_PER_MS)
                    val words = followEarly?.take()
                    val wav = if (words == null) Wav.of(kept.from(req.from)) else null
                    endFollow() // the sound is back before Buddy answers
                    followFrom = maxOf(followFrom, req.fedUpTo)
                    // Only my voice: someone else's talk in the quiet is dropped, without a word.
                    if (check != null && !check.invoke(clip)) { note("follow: not the owner's voice"); return }
                    release()
                    on(WakeEvent.FollowUp(wav, words, short))
                }
            }
        }

        try {
            while (currentCoroutineContext().isActive) {
                if (paused()) { release(); delay(PAUSED_MS); continue }
                if (source == null) {
                    val m = mic()
                    if (!m.start()) { runCatching { m.stop() }; delay(RETRY_MS); continue }
                    source = m
                    val h = hearing ?: ears().also { hearing = it }
                    h.newRun() // the audio of the microphone that was let go of is not the audio that comes now
                }
                val live = source!!
                val n = live.read(chunk)
                if (n <= 0) { release(); delay(RETRY_MS); continue }
                if (silenced()) continue // a silenced client reads zeros: neither judged nor kept, and the mic is not restarted
                val heard = feed(n) ?: continue
                yield() // the early writing down and the like get their turn between chunks
                for (spot in heard.spots) {
                    // A wake phrase in the first moments of a voice in the quiet is a wake: that request is dropped, the phrase decides.
                    val req = followReq
                    if (req != null && (spot.endSample - req.from) / HearingRules.SAMPLES_PER_MS <= HearingRules.FOLLOW.WAKE_WITHIN_MS &&
                        HearingRules.wakeFromSpot(spot, phrases) != null) {
                        endFollow()
                    }
                    if (followReq == null && turn.spot(spot)) {
                        spotAt = now()
                        note("phrase end -> spot ${maxOf(0L, (total - spot.endSample) / HearingRules.SAMPLES_PER_MS)}ms of sound (the ears took ${work / chunks}ms a chunk of 100 ms, ${worst}ms at most)")
                    }
                }
                val d = turn.decide()
                if (d == null) { followStep(); continue }
                note("spot -> ${if (d.follows) "request follows" else "asks"} ${maxOf(0L, now() - spotAt)}ms")

                // The phrase's own audio, cut out of what is kept.
                val phrase = MyVoiceRules.phraseSpan(d.phraseFrom / 16000f, d.phraseTo / 16000f)?.let { kept.range(it.from.toLong(), it.to.toLong()) }
                // The check takes up to 3 s: the microphone goes on being read meanwhile (kept, for a request said in the same breath).
                val allowed = check == null || readWhile(live, chunk, { read -> feed(read) }, checkOn) { check.invoke(phrase) }
                if (!allowed) {
                    if (testOnly) on(WakeEvent.NotYou)
                    continue
                }
                on(WakeEvent.Woke(phrase))
                if (testOnly) continue
                if (!d.follows && canAsk()) {
                    release()
                    ask()
                    delay(AFTER_YES_MS)
                    val m = mic()
                    val taken = try {
                        if (m.start()) taker.take(m, chunk, PcmKeeper(KEEP_SAMPLES), 0L, 0L) else null
                    } finally {
                        runCatching { m.stop() }
                    }
                    currentCoroutineContext().ensureActive() // switched off while listening: nothing is handed over
                    on(WakeEvent.Request(taken?.wav, taken?.words))
                    continue
                }
                // From a little before the phrase: its end is a guess (about 150 ms either way), and a request cut inside the name
                // cannot be told from a request. What was said is cleaned of the phrase afterwards (HearingRules.stripWake).
                // With nothing after the phrase (the chat is busy, so no "Yes?") it begins where the phrase ended: the phrase alone is no request.
                val wanted = if (d.follows) d.phraseFrom - HearingRules.FOLLOW.START_PAD_MS.toLong() * HearingRules.SAMPLES_PER_MS else d.fromSample
                val begin = wanted.coerceIn(maxOf(0L, total - KEEP_SAMPLES), total)
                val taken = taker.take(live, chunk, kept, begin, total)
                release()
                on(WakeEvent.Request(taken.wav, taken.words))
            }
        } finally {
            release()
            hearing?.close()
        }
    }
}
