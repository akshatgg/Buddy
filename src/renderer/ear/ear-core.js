'use strict';
/* global module */
/* exported EarCore */

/**
 * The sums of the ear page, free of the DOM (like VoiceTiming) so that the unit tests can run them. The page cannot
 * load the CommonJS shared/ code, so the yes/no MEANING stays in main (talk-back.js, through shared/voice-words.js
 * heardAnswer) and the page only tells whether an answer is DECISIVE: whether it is enough to stop listening. This
 * mirrors voice-words.js heardWords() != null (a test checks every case Android is checked with), so the words below
 * are copies of its folding.
 */
const EarCore = (() => {
  const UNK = 'unk';
  // Copies of voice-words.js: the same word as a recognizer or Whisper may write it, and the words a yes may also hold.
  const SAME = { ok: 'okay', dont: "don't", nahin: 'nahi', haa: 'haan', han: 'haan', nope: 'no', nah: 'no', bhej: 'send', bhejo: 'send', bhejdo: 'send', bhejna: 'send', bhejiye: 'send' };
  const FILLERS = ['it', 'please', 'ji', 'now', 'do', 'karo', 'kar', 'de'];
  const SPEECH_LEVEL = 0.06; // as VoiceTiming's: a voice is at least this loud

  function wordsOf(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[[<]\s*unk\s*[\]>]/g, ' unk ')
      .replace(/[^a-z' ]+/g, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/^'+|'+$/g, ''))
      .filter(Boolean)
      .map((w) => SAME[w] || w);
  }

  /** Whether `text` is an answer that settles it (a yes, or a no of any kind); nothing made out yet is not. */
  function isDecisive(text, decisive) {
    const words = wordsOf(text);
    if (!words.length || words.every((w) => w === UNK)) return false;
    if (words.some((w) => decisive.no.includes(w))) return true;
    const isYes = (w) => decisive.yes.includes(w);
    if (!words.every((w) => isYes(w) || FILLERS.includes(w))) return true; // any other word: a no
    return words.some(isYes);
  }

  /**
   * A copy of voice-words.js wantsServer(): a word not made out next to a yes word (or the card's verb), with no no word, or
   * any missing word of the card's grammar (`someMissing`): the server hears it, the device alone never decides it a no.
   */
  function wantsServer(text, decisive, someMissing) {
    const words = wordsOf(text);
    if (!words.includes(UNK) || words.every((w) => w === UNK)) return false;
    if (words.some((w) => decisive.no.includes(w))) return false;
    return Boolean(someMissing) || words.some((w) => decisive.yes.includes(w));
  }

  /**
   * One short answer. `result(text)` is what to do with a final result from the recognizer: a decisive one ends it.
   * A result with a yes word next to a word not made out (or with a word of the grammar missing from the model) is not
   * judged here: when a voice was heard it asks for the recording, which the server writes down. `feed(level, ms)` takes the
   * microphone's level and, with a `timing` (VoiceTiming's), says whether the answer is over by itself: quiet after the
   * voice, nothing said for 8 s, or too long. `timeUp(finalText)` at that point or the deadline: the words if decisive, else the recording when the server must hear it AND a
   * voice was heard (nothing is sent to the server for silence), else the words as they are.
   */
  function createAnswerTurn({ decisive, needsServer, timing = null }) {
    let voice = false;
    const level = (x) => {
      // Read timing.level() before timing.feed() updates the adaptive noise floor.
      const bar = timing && typeof timing.level === 'function' ? timing.level() : SPEECH_LEVEL;
      if (Number.isFinite(x) && x >= bar) voice = true;
    };
    const result = (text) => {
      if (!isDecisive(text, decisive)) return null;
      return voice && wantsServer(text, decisive, needsServer) ? { audio: true } : { text };
    };
    return {
      level,
      feed(x, ms) {
        level(x);
        return timing ? timing.feed(x, ms) : 'listen';
      },
      result,
      timeUp(finalText) {
        return result(finalText) || (needsServer && voice ? { audio: true } : { text: String(finalText ?? '') });
      },
    };
  }

  // Copies of voice-words.js WAKE_LEADING_UNK / WAKE_LEADING_UNK_SEC (a test checks them): a breath or noise before the phrase.
  const WAKE_LEADING_UNK = 2;
  const WAKE_LEADING_UNK_SEC = 0.6;

  /**
   * A copy of voice-words.js wakeFrom(): whether Vosk's final result starts with one of the phrases, its words first and in
   * order, each at least `floor` sure (a short [unk] or two, a breath, may come first); the longest phrase that matches wins.
   * `startSec` is when the first phrase word began; `endSec` is when the last phrase word ended; `follows` whether more was
   * said after it.
   */
  function wakeFrom(result, phrases, floor) {
    const got = result && Array.isArray(result.result) ? result.result : [];
    const list = (Array.isArray(phrases) ? phrases : [phrases])
      .map((p) => String(p || '').split(' ').filter(Boolean))
      .filter((w) => w.length)
      .sort((a, b) => b.length - a.length);
    let k = 0; // leading [unk]
    let leadSec = 0;
    while (k < got.length && got[k].word === '[unk]') {
      leadSec += Math.max(0, (got[k].end ?? 0) - (got[k].start ?? 0));
      k += 1;
    }
    if (k > WAKE_LEADING_UNK || leadSec > WAKE_LEADING_UNK_SEC + 1e-9) return null;
    for (const want of list) {
      if (got.length < k + want.length) continue;
      if (want.every((w, i) => got[k + i].word === w && got[k + i].conf >= floor)) {
        return { startSec: got[k].start, endSec: got[k + want.length - 1].end, follows: got.length > k + want.length, phrase: want.join(' ') };
      }
    }
    return null;
  }

  // Copies of shared/my-voice.js (the page cannot load shared/; a test checks them): how the phrase clip for "Only my
  // voice" is cut, in milliseconds.
  const MY_VOICE_COPY = { padMs: 100, minPhraseMs: 350, maxPhraseMs: 3000 };

  /**
   * A copy of shared/my-voice.js phraseSpan(): where the phrase is in the audio since the recognizer began, in samples,
   * padded a little each side and at most maxPhraseMs long; null when it is too short to check.
   */
  function phraseSpan(startSec, endSec, rate = 16000) {
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null;
    if ((endSec - startSec) * 1000 < MY_VOICE_COPY.minPhraseMs) return null;
    const pad = MY_VOICE_COPY.padMs / 1000;
    const from = Math.max(0, Math.round((startSec - pad) * rate));
    const to = Math.min(Math.round((endSec + pad) * rate), from + Math.round((MY_VOICE_COPY.maxPhraseMs / 1000) * rate));
    return { from, to };
  }

  /**
   * The wake loop's decision. `result(json, keptFrom, nowSample)` takes a final result of a recognizer that began at sample
   * `keptFrom` (counted from the keeper's first sample): null when it is not a phrase, else where the request begins
   * (`fromSample`, right after the phrase), `spokenToSample` (where the last word heard ended, never before `fromSample`,
   * falling back to `nowSample` when missing/NaN), whether it follows in the same breath, and `phrase`: where the phrase's
   * own audio is, as { from, to } in the keeper's samples (null when too short to check; the wake itself still counts).
   */
  function createWakeTurn({ phrases, floor }) {
    return {
      result(json, keptFrom, nowSample) {
        const w = wakeFrom(json, phrases, floor);
        if (!w) return null;
        const fromSample = keptFrom + Math.round(w.endSec * 16000);
        const got = json && Array.isArray(json.result) ? json.result : [];
        const lastEnd = got.length ? got[got.length - 1]?.end : undefined;
        const rawTo = Number.isFinite(lastEnd) ? keptFrom + Math.round(lastEnd * 16000) : nowSample;
        const spokenToSample = Math.max(fromSample, Number.isFinite(rawTo) ? rawTo : fromSample);
        const span = phraseSpan(w.startSec, w.endSec);
        return {
          follows: w.follows,
          fromSample,
          spokenToSample,
          phraseStartSec: w.startSec,
          phraseEndSec: w.endSec,
          phrase: span ? { from: keptFrom + span.from, to: keptFrom + span.to } : null,
        };
      },
    };
  }

  // ---- "Hey Buddy" heard by the keyword spotter (hearing-worker.js) ----
  // Copies of shared/hearing-rules.js (the page cannot load shared/; a test checks that they agree): what a spot means, and
  // whether the request follows in the same breath or Buddy asks "Yes?".
  const HEARING_COPY = { followWindowMs: 700, followAfterMs: 300, followAfterAsrMs: 500 };
  const PER_MS = 16; // samples per millisecond at 16 kHz
  const labelOf = (phrase) => String(phrase).trim().toLowerCase().replace(/\s+/g, '_');

  function wakeFromSpot(spot, phrases) {
    const phrase = spot && spot.keyword ? phrases.find((p) => labelOf(p) === spot.keyword) || null : null;
    if (!phrase) return null;
    if (phrase.trim().split(/\s+/).length === 1 && spot.via !== 'asr') return null; // a bare name is the recognizer's
    return { phrase, fromSample: spot.endSample, phraseFrom: spot.startSample, phraseTo: spot.endSample, afterMs: spot.via === 'asr' ? HEARING_COPY.followAfterAsrMs : HEARING_COPY.followAfterMs };
  }

  function createVadHistory(maxSamples) {
    let windows = [];
    let end = 0;
    return {
      add(window) {
        windows.push({ from: window.from, to: window.to, speech: !!window.speech });
        end = Math.max(end, window.to);
        if (windows.length > 1 && windows[0].to < end - maxSamples) windows = windows.filter((w) => w.to >= end - maxSamples);
      },
      speechIn: (from, to) => windows.some((w) => w.speech && w.to > from && w.from < to),
      speechSince: (sample) => windows.some((w) => w.speech && w.to > sample),
      speechOnsetSince(sample) {
        const w = windows.find((x) => x.speech && x.to > sample);
        return w ? Math.max(sample, w.from) : null;
      },
      windowsSince: (sample) => windows.filter((w) => w.to > sample).map((w) => ({ ...w })),
      end: () => end,
      size: () => windows.length,
    };
  }

  function followDecision(history, fromSample, nowSample, afterMs = HEARING_COPY.followAfterMs) {
    const windowEnd = fromSample + HEARING_COPY.followWindowMs * PER_MS;
    if (history.speechIn(fromSample + afterMs * PER_MS, windowEnd)) return 'follows';
    return nowSample >= windowEnd ? 'asks' : 'wait';
  }

  /**
   * The wake loop's turn with the keyword spotter: the worker's `vad` messages ({ from, window, flags }) fill a history of
   * where a voice was, and a `spot` ({ keyword, startSample, endSample }) that counts (wakeFromSpot) waits for the voice
   * history to say what follows. `decide()` is null (nothing waits), 'wait', or { follows, fromSample, phrase } once decided:
   * `phrase` is where the phrase's own audio is, as { from, to } in the sample numbers of the page's keeper (null when too
   * short to check). `decide(true)` does not wait any longer for the voice history (it stopped coming): no voice, so "Yes?".
   */
  function createSpotTurn({ phrases, keepSamples = 25 * 16000 }) {
    const history = createVadHistory(keepSamples);
    let pending = null;
    let lastEnd = null; // where the last wake's phrase ended: the spotter and the recognizer can both hear the same "hey max"
    return {
      history,
      vad(msg) {
        if (!msg || !Array.isArray(msg.flags) || !Number.isFinite(msg.from)) return;
        const size = msg.window > 0 ? msg.window : 512;
        msg.flags.forEach((flag, i) => history.add({ from: msg.from + i * size, to: msg.from + (i + 1) * size, speech: flag === 1 || flag === true }));
      },
      /** Whether this spot is a wake that now waits for the decision. A second one while one waits is not. */
      spot(msg) {
        if (pending || !msg || !Number.isFinite(msg.startSample) || !Number.isFinite(msg.endSample)) return false;
        const wake = wakeFromSpot(msg, phrases);
        if (!wake) return false;
        if (lastEnd !== null && Math.abs(wake.fromSample - lastEnd) < 24000) return false; // the same phrase, heard by both
        lastEnd = wake.fromSample;
        pending = wake;
        return true;
      },
      waiting: () => pending !== null,
      decide(force = false) {
        if (!pending) return null;
        const verdict = followDecision(history, pending.fromSample, force ? Infinity : history.end(), pending.afterMs);
        if (verdict === 'wait') return 'wait';
        const wake = pending;
        pending = null;
        const span = phraseSpan(wake.phraseFrom / 16000, wake.phraseTo / 16000);
        return { follows: verdict === 'follows', phrase: wake.phrase, fromSample: wake.fromSample, phraseFrom: wake.phraseFrom, span };
      },
      cancel() { pending = null; },
    };
  }

  /** The voice history after `fedTo` as levels for VoiceTiming and the early writing down: 1 where a voice was, 0 where not. */
  function vadFeeds(history, fedTo) {
    const items = history.windowsSince(fedTo).map((w) => ({ to: w.to, level: w.speech ? 1 : 0 }));
    return { items, fedTo: items.length ? items[items.length - 1].to : fedTo };
  }

  /** RMS levels (0 to 1) of Int16 samples for each full window, plus a last part window of at least 160 samples. */
  function levelsOf(pcm16, windowSamples = 1600) {
    if (!pcm16 || !pcm16.length || windowSamples <= 0) return [];
    const out = [];
    for (let i = 0; i < pcm16.length; i += windowSamples) {
      const end = Math.min(i + windowSamples, pcm16.length);
      const len = end - i;
      if (len < windowSamples && len < 160) break;
      let sum = 0;
      for (let j = i; j < end; j++) {
        const s = pcm16[j] / 32768;
        sum += s * s;
      }
      out.push(Math.min(1, Math.sqrt(sum / len)));
    }
    return out;
  }

  /** Float samples (-1 to 1) as 16-bit PCM, clipped. */
  function toPcm16(float32) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const v = Math.max(-1, Math.min(1, float32[i]));
      out[i] = Math.trunc(v < 0 ? v * 32768 : v * 32767);
    }
    return out;
  }

  /** 16-bit PCM as base64, little-endian, with no WAV header (the phrase clip main checks the voice of). */
  function pcmBase64(int16) {
    const bytes = new Uint8Array(int16.length * 2);
    const v = new DataView(bytes.buffer);
    for (let i = 0; i < int16.length; i++) v.setInt16(i * 2, int16[i], true);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }

  /** The last `maxSamples` samples added; `from(sample)` counts samples since the first one ever added. */
  class PcmKeeper {
    constructor(maxSamples) {
      this.max = maxSamples;
      this.buf = new Int16Array(maxSamples);
      this.total = 0;
    }

    add(pcm) {
      for (let i = 0; i < pcm.length; i++) this.buf[(this.total + i) % this.max] = pcm[i];
      this.total += pcm.length;
    }

    from(sample) {
      const size = Math.min(this.total, this.max);
      const first = this.total - size; // the number of the oldest sample kept
      const start = Math.max(sample, first);
      const out = new Int16Array(this.total - start);
      for (let i = 0; i < out.length; i++) out[i] = this.buf[(start + i) % this.max];
      return out;
    }

    all() {
      return this.from(0);
    }
  }

  /**
   * Microphones, one per caller. `open(deliver)` opens a real one and calls deliver(chunk) for each buffer; it answers
   * { release() }. acquire() gives a handle of its own: set `onChunk` to hear it, `close()` lets go of that stream only (twice is
   * harmless). So the wake loop and a command never close each other's microphone, and none is left open.
   */
  function createMicPool(open) {
    const live = new Set();
    return {
      async acquire() {
        let handle = null;
        let lostEarly = false; // the microphone went away before acquire() answered
        const lost = () => {
          if (!handle) { lostEarly = true; return; }
          if (handle.closed || handle.lost) return;
          handle.lost = true;
          if (handle.onLost) handle.onLost();
        };
        const raw = await open((chunk) => { if (handle && handle.onChunk) handle.onChunk(chunk); }, lost);
        handle = {
          onChunk: null,
          onLost: null, // set it to hear that the microphone went away (unplugged, AirPods gone): no more sound comes
          lost: lostEarly,
          closed: false,
          close() {
            if (handle.closed) return;
            handle.closed = true;
            handle.onChunk = null;
            handle.onLost = null;
            live.delete(handle);
            raw.release();
          },
        };
        live.add(handle);
        return handle;
      },
      size: () => live.size,
    };
  }

  /** How long to wait before the wake loop tries the microphone again after its n-th failure in a row (0 is the first). */
  function retryDelay(n) {
    const tries = Math.max(0, Math.floor(Number(n) || 0));
    return Math.min(15000, 1000 * 2 ** Math.min(tries, 4));
  }

  /** The recording of a wake request that a command cut off: sent when a voice was heard in it, else there is nothing to send. */
  function finishRequest(request, audioOf) {
    return request && request.timing.heardVoice() ? audioOf() : null;
  }

  /** Whether written-down words are a finished sentence: two words at least, ending in . ? or ! (not "..." or "…"), so it is surely over. */
  function looksComplete(text) {
    const t = String(text || '').trim().replace(/["'”’)\]]+$/, '');
    if (!/[.?!]$/.test(t) || /(\.\.\.|…)$/.test(t)) return false;
    const words = t.split(/\s+/).filter(Boolean);
    // Two words at least; or a one-word goodbye or answer, which is a whole turn of its own.
    return words.length >= 2 || /^(thanks|thank|stop|bas|bye|okay|ok|yes|no|yeah|sure|done)[.?!]$/i.test(t);
  }

  /**
   * Ends a request before its quiet time is up when it plainly is over: `level(voice, ms)` takes each reading (is there a voice,
   * when); `ready(ms, earlyWords)` is true when `quietMs` of quiet have passed since the last voice and the words written down early
   * (`earlyWords`, only given while still good) are a finished sentence. A pause in the middle of a sentence is not that.
   */
  function createQuietEnd({ quietMs }) {
    let lastVoice = 0;
    return {
      level(voice, ms) { if (voice) lastVoice = ms; },
      ready: (ms, earlyWords) => quietMs > 0 && ms - lastVoice >= quietMs && looksComplete(earlyWords),
    };
  }

  return { looksComplete, createQuietEnd, isDecisive, createAnswerTurn, createWakeTurn, wakeFrom, WAKE_LEADING_UNK, WAKE_LEADING_UNK_SEC, MY_VOICE_COPY, phraseSpan, pcmBase64, toPcm16, levelsOf, PcmKeeper, createMicPool, retryDelay, finishRequest,
    HEARING_COPY, labelOf, wakeFromSpot, createVadHistory, followDecision, createSpotTurn, vadFeeds };
})();

if (typeof module !== 'undefined') module.exports = EarCore;
