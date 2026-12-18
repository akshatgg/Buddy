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
const VAD = { threshold: 0.5, minSilence: 0.25, minSpeech: 0.1, window: 512 };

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
    /** The end of the newest window: how far the VAD has answered. */
    end: () => end,
    size: () => windows.length,
  };
}

/** After a phrase that ended at `fromSample`: 'follows', 'asks' or 'wait' (the window is not over and nobody spoke yet). */
function followDecision(history, fromSample, nowSample) {
  const windowEnd = fromSample + FOLLOW_WINDOW_MS * SAMPLES_PER_MS;
  if (history.speechIn(fromSample, windowEnd)) return 'follows';
  return nowSample >= windowEnd ? 'asks' : 'wait';
}

module.exports = {
  WAKE_KWS, WAKE_QUIET_BEFORE_MS, FOLLOW_WINDOW_MS, VAD, SAMPLES_PER_MS,
  labelOf, phraseOfLabel, wakeFromSpot, createVadHistory, followDecision,
};
