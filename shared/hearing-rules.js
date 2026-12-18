'use strict';

/**
 * What "Hey Buddy" heard by the keyword spotter means. The spotter (src/main/hearing-worker.js) says "this phrase just
 * ended at sample N", and Silero VAD says, window by window, whether a voice is there. The decisions that join the two
 * are here as plain functions, so they are tested without a model: does a spot count (a one-word phrase only after
 * quiet), and does the request follow in the same breath or does Buddy answer "Yes?" first. Samples are 16 kHz.
 * The numbers were measured (docs/superpowers/specs/2026-12-18-better-ears-design.md); do not change them by feel.
 */

const { labelOf } = require('./wake-tokens');

const SAMPLES_PER_MS = 16;

// Spotter: lower threshold wakes more, higher score wakes more. At score 3.5 two near misses in 56 woke it.
const WAKE_KWS = { threshold: 0.1, score: 2.5, trailingBlanks: 1, maxActivePaths: 4 };
// A one-word phrase ("Buddy") counts only when nobody was talking in this long before it ("hello everybody" does not wake).
const WAKE_QUIET_BEFORE_MS = 500;
// After the phrase, a voice within this long means the request follows ("Hey Buddy open chrome"); none means "Yes?".
const FOLLOW_WINDOW_MS = 700;
// ...but a voice in the first FOLLOW_AFTER_MS is only the phrase's own tail: the end of a spotted phrase is a guess (about
// +-150 ms) and the voice detector says "voice" a moment after the voice stopped.
const FOLLOW_AFTER_MS = 300;
// The detector keeps saying "voice" for minSilence after the voice stops. 0.25 s (the usual) would still be "voice" when the
// spotter answers and make every "Hey Buddy" + a pause look like a request, so it is short: measured on speech, it
// then drops within ~0.1 s of the last sound.
const VAD = { threshold: 0.5, minSilence: 0.064, minSpeech: 0.1, window: 512 };
// Where a spotted phrase is. The spotter answers a little after the phrase ends (it decodes in chunks): measured, 0.1 to
// 0.4 s after the last sound, 0.25 s on average. Its token times are good for how long the phrase was, not for where it
// was (they restart after a long quiet), and its first token comes about 0.15 s after the voice began.
const SPOT_LAG_MS = 250;
const SPOT_LEAD_MS = 150;

/** The phrase a label stands for, or null when it is none of `phrases`. */
function phraseOfLabel(label, phrases) {
  return phrases.find((phrase) => labelOf(phrase) === label) || null;
}

/**
 * A spot becomes a wake, or null. `speechBefore(from, to)` asks the voice history whether anyone spoke in that range.
 * `fromSample` is where the request starts: the end of the phrase.
 */
function wakeFromSpot(spot, phrases, speechBefore) {
  const phrase = spot && spot.keyword ? phraseOfLabel(spot.keyword, phrases) : null;
  if (!phrase) return null;
  const oneWord = phrase.trim().split(/\s+/).length === 1;
  if (oneWord) {
    const from = Math.max(0, spot.startSample - WAKE_QUIET_BEFORE_MS * SAMPLES_PER_MS);
    if (speechBefore(from, spot.startSample)) return null;
  }
  return { phrase, fromSample: spot.endSample, phraseFrom: spot.startSample, phraseTo: spot.endSample };
}

/** What the VAD said, window by window: { from, to, speech }. Keeps only the last `maxSamples` of it. */
function createVadHistory(maxSamples) {
  let windows = [];
  let end = 0;
  return {
    add(window) {
      windows.push({ from: window.from, to: window.to, speech: !!window.speech });
      end = Math.max(end, window.to);
      if (windows.length > 1 && windows[0].to < end - maxSamples) windows = windows.filter((w) => w.to >= end - maxSamples);
    },
    /** True when a window with speech overlaps [from, to). */
    speechIn: (from, to) => windows.some((w) => w.speech && w.to > from && w.from < to),
    speechSince: (sample) => windows.some((w) => w.speech && w.to > sample),
    /** The windows (copies) that end after `sample`, oldest first. */
    windowsSince: (sample) => windows.filter((w) => w.to > sample).map((w) => ({ ...w })),
    /** The end of the newest window: how far the VAD has answered. */
    end: () => end,
    size: () => windows.length,
  };
}

/** After a phrase that ended at `fromSample`: 'follows', 'asks' or 'wait' (the window is not over and nobody spoke yet). */
function followDecision(history, fromSample, nowSample) {
  const windowEnd = fromSample + FOLLOW_WINDOW_MS * SAMPLES_PER_MS;
  if (history.speechIn(fromSample + FOLLOW_AFTER_MS * SAMPLES_PER_MS, windowEnd)) return 'follows';
  return nowSample >= windowEnd ? 'asks' : 'wait';
}

/**
 * Where a spotted phrase is, in samples, from the sample the spotter answered at and the times of its tokens (seconds, any
 * clock): { startSample, endSample }. The end is a little before the answer; the start is the phrase's length before it.
 */
function spotSpan(fedSample, timestamps) {
  const endSample = Math.max(0, fedSample - SPOT_LAG_MS * SAMPLES_PER_MS);
  const times = Array.isArray(timestamps) ? timestamps.filter(Number.isFinite) : [];
  const seconds = times.length > 1 ? Math.max(0, times[times.length - 1] - times[0]) : 0;
  const startSample = Math.max(0, Math.round(endSample - seconds * 16000 - SPOT_LEAD_MS * SAMPLES_PER_MS));
  return { startSample, endSample };
}

module.exports = {
  WAKE_KWS, WAKE_QUIET_BEFORE_MS, FOLLOW_WINDOW_MS, FOLLOW_AFTER_MS, VAD, SAMPLES_PER_MS, SPOT_LAG_MS, SPOT_LEAD_MS,
  labelOf, phraseOfLabel, wakeFromSpot, createVadHistory, followDecision, spotSpan,
};
