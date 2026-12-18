'use strict';

/**
 * One-word wake phrases ("Max", "Buddy"), heard by the streaming recognizer of the same model as the keyword spotter. The
 * spotter heard a lone short word in 61 to 72% of clips (it depends on where the word falls in its chunks) and took "maximum",
 * "marks" and "mac" for "max" one time in eight; the recognizer reads "max" every time and "maximum" as "maximum". It listens
 * to speech only: the voice detector says where a voice began, and a voice that begins after at least WAKE_QUIET_BEFORE_MS of
 * quiet is an utterance start. Its first word is the name: a spot (via 'asr') when the recognizer already has that word with
 * more after it, or, when the voice has been quiet for NAME_CONFIRM_MS, when the word is all of it. A voice that comes soon
 * after other talk, and anything past the first words of an utterance, is not looked at. Nothing is written or logged here.
 */

const { WAKE_QUIET_BEFORE_MS, NAME_CONFIRM_MS } = require('../../shared/hearing-rules');

const RATE = 16000;
const PRE_ROLL_WINDOWS = 16; // 512 ms: the detector says "voice" 100 to 200 ms after it began, and a word cut at its start is read as another
const FLUSH_S = 0.7; // quiet fed after a finished voice: one chunk of the model and a little more
const GIVE_UP_S = 3; // an utterance that has not turned out to be the name by now is not
const WORD_END_PAD_S = -0.15; // the recognizer's token times run late: measured on 5 voices the last token of a name is +0.2 s (45 to 300 ms) after the word's end
const MIN_SPAN_S = 0.45; // a span too short cannot be checked for whose voice it is

/** The first word of a recognizer result: { word, more, lastToken } (token indexes), or null when it has none. */
function firstWord(result) {
  const tokens = Array.isArray(result && result.tokens) ? result.tokens : [];
  if (!tokens.length) return null;
  let end = 1;
  while (end < tokens.length && !String(tokens[end]).startsWith(' ')) end++;
  const word = tokens.slice(0, end).join('').trim().toUpperCase();
  return { word, more: end < tokens.length, lastToken: end - 1 };
}

function createNameGate({ recognizer, names, quietBeforeMs = WAKE_QUIET_BEFORE_MS, confirmMs = NAME_CONFIRM_MS }) {
  const labels = new Map(names.map((n) => [String(n).toUpperCase(), String(n)]));
  let quiet = Infinity; // samples of no voice before now (the start of the audio counts as quiet)
  let ring = []; // the last few windows before a voice
  let seg = null; // { stream, base, fed, silent, emitted, eligible }

  function reset() {
    quiet = Infinity;
    ring = [];
    seg = null;
  }

  function read(final) {
    const r = recognizer.getResult(seg.stream);
    const first = firstWord(r);
    if (!first || !labels.has(first.word)) return { none: true, first };
    if (!(first.more || final)) return { none: true, first, waiting: true };
    const ts = Array.isArray(r.timestamps) ? r.timestamps : [];
    const t0 = Number.isFinite(ts[0]) ? ts[0] : 0;
    const t1 = Number.isFinite(ts[first.lastToken]) ? ts[first.lastToken] + WORD_END_PAD_S : t0 + 0.4;
    const endSample = seg.base + Math.round(t1 * RATE);
    const startSample = Math.max(0, Math.min(seg.base + Math.round((t0 - 0.1) * RATE), endSample - Math.round(MIN_SPAN_S * RATE)));
    return { spot: { keyword: labels.get(first.word), startSample, endSample, via: 'asr' } };
  }

  function decode() {
    while (recognizer.isReady(seg.stream)) recognizer.decode(seg.stream);
  }

  /** One window of 512 samples ending at sample `end`, and whether the voice detector says voice: the spots it brings. */
  function window({ samples, end, speech }) {
    const out = [];
    const n = samples.length;
    if (speech) {
      if (!seg && quiet >= quietBeforeMs * (RATE / 1000)) {
        const stream = recognizer.createStream();
        const pre = ring;
        seg = { stream, base: end - n - pre.length * n, fed: 0, silent: 0, emitted: false, closed: false };
        for (const w of pre) { stream.acceptWaveform({ samples: w, sampleRate: RATE }); seg.fed += w.length; }
        ring = [];
      }
      quiet = 0;
      if (seg) seg.silent = 0;
    } else {
      quiet += n;
      if (seg) seg.silent += n;
    }
    if (!seg) {
      if (!speech) {
        ring.push(samples);
        if (ring.length > PRE_ROLL_WINDOWS) ring.shift();
      }
      return out;
    }
    if (!seg.closed) {
      seg.stream.acceptWaveform({ samples, sampleRate: RATE });
      seg.fed += n;
      if (!speech && seg.silent >= confirmMs * (RATE / 1000)) {
        // The voice stopped: what the recognizer has is all of it. It is given the quiet that would come next, all at once (its
        // model reads in chunks of 0.64 s, so a last word waits for them; inputFinished() did not bring it in 2 of 3 clips).
        seg.stream.acceptWaveform({ samples: new Float32Array(Math.round(FLUSH_S * RATE)), sampleRate: RATE });
        decode();
        const got = read(true);
        if (got.spot && !seg.emitted) out.push(got.spot);
        seg = null;
        ring = [];
        return out;
      }
      decode();
      const got = read(false);
      if (got.spot && !seg.emitted) {
        seg.emitted = true;
        out.push(got.spot);
        seg.closed = true; // once per utterance; nothing more is read of it
      } else if ((got.first && got.first.more && !labels.has(got.first.word)) || seg.fed > GIVE_UP_S * RATE) {
        seg.closed = true; // its first word is finished and is not the name (or it never turned out to be): no more work on this utterance
      }
    } else if (!speech && seg.silent >= confirmMs * (RATE / 1000)) {
      seg = null; // the utterance is over
      ring = [];
    }
    return out;
  }

  return { window, reset };
}

module.exports = { createNameGate, firstWord };
