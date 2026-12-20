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
// A one-word phrase ("Max") is not heard by the keyword spotter (a lone short word was spotted in 61 to 72% of clips, and "maximum",
// "marks" and "mac" 12% of the time). The streaming recognizer of the same model reads it instead (hearing-names.js): the
// utterance's first word, after WAKE_QUIET_BEFORE_MS of quiet, is exactly the name, and its spot says `via: 'asr'`. Measured on
// 5 voices and 5 alignments: "max" 75 of 75, "buddy" 43 of 50, no false wake in 450 clips of other words, "maximum" and "max
// speed" among them. A spot of a one-word phrase that is not via the recognizer is never a wake.
const WAKE_QUIET_BEFORE_MS = 500;
// How long a voice detector's quiet has to be before what the recognizer heard is taken as a finished word.
const NAME_CONFIRM_MS = 128;
// After the phrase, a voice within this long means the request follows ("Hey Buddy open chrome"); none means "Yes?".
const FOLLOW_WINDOW_MS = 700;
// ...but a voice in the first FOLLOW_AFTER_MS is only the phrase's own tail: the end of a spotted phrase is a guess (about
// +-150 ms) and the voice detector says "voice" a moment after the voice stopped.
const FOLLOW_AFTER_MS = 300;
// ...and for a name the recognizer heard (its end is a guess too, measured -205 to +50 ms off), a voice in the first FOLLOW_AFTER_ASR_MS.
const FOLLOW_AFTER_ASR_MS = 500;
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
 * Every phrase Buddy listens for with the sharper ears: "hey <name>" and the bare name (one-word names only: a two-word name
 * alone would wake in a sentence), then "hey buddy" and "buddy". The two-word ones are the keyword spotter's, the one-word ones
 * the recognizer's (hearing-names.js). Vosk never listens for a bare name (wakePhrases).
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
// follow-up request is a wake (its request starts after it). `completeQuietMs`: a request whose early words are a finished sentence
// ends after this much quiet instead of quietMs (a pause mid-sentence has no full stop). `minSpeechMs`: a follow-up request needs this much voice before it is sent (Whisper writes words for a cough). `shortMinMs`: a follow-up with at least this much voice but less than minSpeechMs is "short" (a lone "thanks" measured ~480 ms): it is sent, flagged `short`, and main acts on it only when it is a goodbye or an instant command (follow-short.js); under shortMinMs it is dropped. `startPadMs`: a wake that is followed in the same breath is recorded from this long before the phrase began, so the name is whole in it. `settleMs`: quiet after an answer that said nothing before
// the window opens (an answer that was spoken has its own wait, wake.turn).
const FOLLOW = { windowMs: 120000, quietMs: 2000, nothingMs: 1500, maxMs: 30000, voiceClipMs: 1500, preRollMs: 300, wakeWithinMs: 1800, settleMs: 1200, completeQuietMs: 1000, minSpeechMs: 600, shortMinMs: 200, startPadMs: 150 };
// A whole utterance that is only one of these (with the name, "ok", "so much" ... around it) ends the conversation, and Buddy says nothing:
// after "Yes?", in a follow-up and after "Hey <name>" with words. The one list (src/main/wake.js is the only place that asks).
const STOP_PHRASES = ['bas', 'bas karo', 'bas ho gaya', 'stop', 'thats all', 'that is all', 'thank you', 'thanks', 'bye', 'bye bye', 'rehne do', 'rehne de', 'nothing', 'never mind', 'nevermind', 'kuch nahi', 'kuch nahin'];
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

const lettersOf = (word) => String(word).toLowerCase().replace(/[^a-z]/g, '');
const editDistance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};

/**
 * What is left of the name when the writing down began inside it ("X, volume down" for "Hey Max, volume down"): a first word of one to
 * four letters that is the end or the start of the name (or "buddy"), or one letter off it, with a comma or a stop after it, is dropped.
 * So is "Hey <name>" as Whisper sometimes writes it in one word or two joined by a hyphen ("Heymax.", "Hemax,", "B-Mex,"): the
 * whole is at most two letters off "hey<name>", or its last piece one letter off the name.
 */
function dropNameRemnant(text, name = '') {
  const m = /^\s*([A-Za-z]{1,4}-[A-Za-z]{1,4}|[A-Za-z]{1,8})\s*[,.:;!?-]+\s*/.exec(String(text ?? ''));
  if (!m) return String(text ?? '').trim();
  const pieces = m[1].toLowerCase().split('-');
  const token = pieces.join('');
  const last = pieces[pieces.length - 1];
  const names = [lettersOf(String(name).trim().split(/\s+/)[0]), 'buddy'].filter(Boolean);
  const remnant = names.some((n) => (token.length <= 4 && (n.endsWith(token) || (token.length >= 2 && n.startsWith(token))
    || (token.length >= 2 && n.length >= 3 && editDistance(token, n) <= 1)))
    || (token.length >= 4 && editDistance(token, `hey${n}`) <= 2)
    || (pieces.length === 2 && last.length >= 2 && n.length >= 3 && editDistance(last, n) <= 1));
  return remnant ? String(text).slice(m[0].length).trim() : String(text).trim();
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
  if (!m) {
    // "Hey Buddie, …", "Hey Mex, …": after a greeting, a word one letter off the name (or "buddy") is the name as Whisper spelt it.
    const g = /^\s*(?:hey|hi|ok|okay|hello)[\s,]+([A-Za-z]{3,8})(?:[\s,.!?:;-]+|$)/i.exec(t);
    if (g && names.some((n) => n.length >= 3 && editDistance(g[1].toLowerCase(), n) <= (n.length >= 5 ? 2 : 1))) return dropNameRemnant(t.slice(g[0].length), name);
    return dropNameRemnant(t, name);
  }
  const rest = t.slice(m[0].length).trim();
  const greeted = Boolean(m[1]);
  const punctuated = /[,.!?:;-]/.test(m[2] || '') || rest === '';
  if (!greeted && !punctuated) return t.trim();
  return dropNameRemnant(rest, name);
}

/** Whether `text` has a letter in it: "." and "..." are what Whisper writes for a silence, and are nothing. */
const hasLetters = (text) => /\p{L}/u.test(String(text ?? ''));

// What Whisper writes for near-silence ("you", "Thank you for watching", "Indeed, hi."): ignored when it is a follow-up. "thanks" and
// "thank you" are goodbyes (STOP_PHRASES) and end the conversation instead.
const HALLUCINATION_PHRASES = ['thank you for watching', 'thanks for watching'];
const HALLUCINATION_WORDS = new Set(['you', 'indeed', 'hmm', 'hm', 'uh', 'um', 'huh', 'hi', 'okay', 'ok', 'bye']);
function isHallucination(text) {
  const words = String(text ?? '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  return HALLUCINATION_PHRASES.includes(words.join(' ')) || words.every((w) => HALLUCINATION_WORDS.has(w));
}

/** The phrase a label stands for, or null when it is none of `phrases`. */
function phraseOfLabel(label, phrases) {
  return phrases.find((phrase) => labelOf(phrase) === label) || null;
}

/**
 * A spot becomes a wake, or null. `fromSample` is where the request starts: the end of the phrase.
 */
function wakeFromSpot(spot, phrases) {
  const phrase = spot && spot.keyword ? phraseOfLabel(spot.keyword, phrases) : null;
  if (!phrase) return null;
  const oneWord = phrase.trim().split(/\s+/).length === 1;
  if (oneWord && spot.via !== 'asr') return null;
  return { phrase, fromSample: spot.endSample, phraseFrom: spot.startSample, phraseTo: spot.endSample, afterMs: spot.via === 'asr' ? FOLLOW_AFTER_ASR_MS : FOLLOW_AFTER_MS };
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
function followDecision(history, fromSample, nowSample, afterMs = FOLLOW_AFTER_MS) {
  const windowEnd = fromSample + FOLLOW_WINDOW_MS * SAMPLES_PER_MS;
  if (history.speechIn(fromSample + afterMs * SAMPLES_PER_MS, windowEnd)) return 'follows';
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
  WAKE_KWS, WAKE_QUIET_BEFORE_MS, NAME_CONFIRM_MS, FOLLOW, isStopPhrase, stripWake, dropNameRemnant, hasLetters, isHallucination, FOLLOW_WINDOW_MS, FOLLOW_AFTER_MS, FOLLOW_AFTER_ASR_MS, VAD, SAMPLES_PER_MS, SPOT_LAG_MS, SPOT_LEAD_MS,
  labelOf, phraseOfLabel, wakeSpotPhrases, wakeFromSpot, createVadHistory, followDecision, spotSpan,
};
