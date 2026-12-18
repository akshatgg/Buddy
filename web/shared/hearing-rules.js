'use strict';

/**
 * What "Hey Buddy" heard by the keyword spotter means. The spotter (src/main/hearing-worker.js) says "this phrase just
 * ended at sample N", and Silero VAD says, window by window, whether a voice is there. The decisions that join the two
 * are here as plain functions, so they are tested without a model: does a spot count (a one-word phrase only after
 * quiet), and does the request follow in the same breath or does Buddy answer "Yes?" first. Samples are 16 kHz.
 * The numbers were measured (docs/superpowers/specs/2026-12-18-better-ears-design.md); do not change them by feel.
 */

const { labelOf } = require('./wake-tokens');
const { wakePhrases } = require('./voice-words');

const SAMPLES_PER_MS = 16;

// Spotter: lower threshold wakes more, higher score wakes more. At score 3.5 two near misses in 56 woke it.
const WAKE_KWS = { threshold: 0.1, score: 2.5, trailingBlanks: 1, maxActivePaths: 4 };
// A one-word phrase ("Max") counts only when its voice run is about one word long: the run is the stretch of voice that
// ends at the spot, with gaps shorter than WAKE_QUIET_BEFORE_MS counted as one stretch. "I am at max level" and "hello
// everybody" are one long stretch, so they do not wake; a person who just says "Max" after quiet is a run of 0.2 to 0.4 s
// (measured on 6 voices; the spotter's own start for a short word is too late to ask "was it quiet before?").
const WAKE_QUIET_BEFORE_MS = 500;
const WAKE_ONE_WORD_RUN_MS = 500;
// A one-word phrase gets its own boost and threshold in the keywords file. The global boost 2.5 made "max" a spot in 1 of 18
// clips and 9 of 18 even at 2.5/0.1 with the run rule; a low boost with a higher threshold heard 18 of 18 ("buddy": 11 of 12).
const WAKE_ONE_WORD = { boost: 0.7, threshold: 0.3 };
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

/**
 * Every phrase the keyword spotter listens for: "hey <name>" and the bare name (one-word names only: a two-word name alone
 * would wake in a sentence), then "hey buddy" and "buddy". Vosk never listens for a bare name (wakePhrases), the spotter
 * does, because a one-word phrase is only taken after quiet (wakeFromSpot).
 */
function wakeSpotPhrases(name) {
  const [first, ...rest] = wakePhrases(name, []);
  const named = rest.length ? [first] : [];
  const bare = named.length && first.split(' ').length === 2 ? [first.slice(4)] : [];
  return [...named, ...bare, 'hey buddy', 'buddy'];
}

// Conversation mode: after a wake-started turn ends Buddy keeps listening for FOLLOW.windowMs, and a voice with no wake phrase
// is a request. The window restarts after every answer. A request heard this way waits quietMs (not the 1.5 s of one after the
// phrase) before it ends, so a pause mid-sentence does not cut the person off. `nothingMs`: voice that never reaches 300 ms
// is dropped after this long, unsent. `voiceClipMs`: how much of the request's start "Only my voice" checks. `preRollMs`: the
// request's recording begins this long before the voice did. `wakeWithinMs`: a wake phrase spoken in the first this-long of a
// follow-up request is a wake (its request starts after it). `settleMs`: quiet after an answer that said nothing before
// the window opens (an answer that was spoken has its own wait, wake.turn).
const FOLLOW = { windowMs: 120000, quietMs: 2000, nothingMs: 1500, maxMs: 30000, voiceClipMs: 1500, preRollMs: 300, wakeWithinMs: 1800, settleMs: 1200 };
// A whole utterance that is only one of these (with the name, "ok", "so much" ... around it) ends the conversation, and Buddy says nothing.
const STOP_PHRASES = ['bas', 'bas karo', 'bas ho gaya', 'stop', 'thats all', 'that is all', 'thank you', 'thanks', 'bye', 'bye bye', 'rehne do', 'rehne de'];
const STOP_FILLER = new Set(['ok', 'okay', 'so', 'much', 'very', 'a', 'lot', 'ji', 'please', 'buddy', 'hey', 'then', 'now', 'for', 'everything', 'that']);

/** Whether `text` is only a goodbye ("thanks", "bas karo", "ok bye"), said alone, so the conversation ends and Buddy stays quiet. */
function isStopPhrase(text, name = '') {
  const own = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  const words = String(text || '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean)
    .filter((w) => !own.includes(w));
  if (!words.length) return false;
  let rest = words.filter((w) => !STOP_FILLER.has(w) || w === 'that');
  if (rest.join(' ') === 'thats all' || rest.join(' ') === 'that is all') return true;
  rest = rest.filter((w) => w !== 'that');
  return STOP_PHRASES.includes(rest.join(' '));
}

/**
 * The request without a wake phrase said again at its start: "Hey Max, open YouTube" is "open YouTube", and "Hey Max" alone is
 * "". The name counts only after a "hey", "ok", "hi" or "hello", or when a comma, a stop or the end follows it ("max speed of a
 * car" is kept as it is).
 */
function stripWake(text, name = '') {
  const own = String(name || '').trim().toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
  const names = [...new Set([...own.slice(0, 1), 'buddy'])];
  const re = new RegExp(`^\\s*(?:(hey|hi|ok|okay|hello)[\\s,]+)?(?:${names.join('|')})(?:[\\s]+(?:${own.slice(1).join('|') || '(?!)'}))*(?=[\\s,.!?:;-]|$)([\\s,.!?:;-]*)`, 'i');
  const t = String(text ?? '');
  if (/^\s*(hey|hi|hello|ok|okay)[\s.,!?]*$/i.test(t)) return '';
  const m = re.exec(t);
  if (!m) return t.trim();
  const rest = t.slice(m[0].length).trim();
  const greeted = Boolean(m[1]);
  const punctuated = /[,.!?:;-]/.test(m[2] || '') || rest === '';
  if (!greeted && !punctuated) return t.trim();
  return rest;
}

/** The phrase a label stands for, or null when it is none of `phrases`. */
function phraseOfLabel(label, phrases) {
  return phrases.find((phrase) => labelOf(phrase) === label) || null;
}

/**
 * A spot becomes a wake, or null. `runMsOf(endSample, bridgeMs)` asks the voice history how long the voice run that ends there
 * is, in ms (null: no voice near it). `fromSample` is where the request starts: the end of the phrase.
 */
function wakeFromSpot(spot, phrases, runMsOf) {
  const phrase = spot && spot.keyword ? phraseOfLabel(spot.keyword, phrases) : null;
  if (!phrase) return null;
  const oneWord = phrase.trim().split(/\s+/).length === 1;
  if (oneWord) {
    const run = runMsOf(spot.endSample, WAKE_QUIET_BEFORE_MS);
    if (run !== null && run > WAKE_ONE_WORD_RUN_MS) return null;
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
    /**
     * How long, in ms, the voice run that ends at `sample` is: back from the last voice window that began before `sample`
     * to where the voice began, gaps shorter than `bridgeMs` counted as voice. null when no voice came within a second before.
     */
    runMsAt(sample, bridgeMs) {
      const bridge = bridgeMs * SAMPLES_PER_MS;
      let i = windows.length - 1;
      while (i >= 0 && !(windows[i].speech && windows[i].from < sample)) i--;
      if (i < 0 || sample - windows[i].to > 1000 * SAMPLES_PER_MS) return null;
      let onset = windows[i].from;
      for (let j = i - 1; j >= 0; j--) {
        if (!windows[j].speech) continue;
        if (onset - windows[j].to >= bridge) break;
        onset = windows[j].from;
      }
      return Math.round((sample - onset) / SAMPLES_PER_MS);
    },
    /** Where voice begins after `sample`: the start of the first voice window that ends after it (never before it), or null. */
    speechOnsetSince(sample) {
      const w = windows.find((x) => x.speech && x.to > sample);
      return w ? Math.max(sample, w.from) : null;
    },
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
  WAKE_KWS, WAKE_QUIET_BEFORE_MS, WAKE_ONE_WORD_RUN_MS, WAKE_ONE_WORD, FOLLOW, isStopPhrase, stripWake, FOLLOW_WINDOW_MS, FOLLOW_AFTER_MS, VAD, SAMPLES_PER_MS, SPOT_LAG_MS, SPOT_LEAD_MS,
  labelOf, phraseOfLabel, wakeSpotPhrases, wakeFromSpot, createVadHistory, followDecision, spotSpan,
};
