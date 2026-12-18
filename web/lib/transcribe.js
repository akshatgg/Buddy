'use strict';

/**
 * Writing down what was said: one recording from a Buddy app, sent to Whisper on Groq with the server's Groq key, and
 * the words that come back. The recording passes through and is forgotten: nothing here keeps it or logs it.
 *
 * A failure of Groq's is an Error whose `code` says its kind, and nothing else (Groq's answers and the fetch's own
 * errors can quote what it was sent), so the handler can log it:
 *   rate_limited   Groq's limit for the key was reached (its 429)
 *   http_<status>  any other answer that is not a success
 *   bad_answer     a success with no text in it
 *   timeout        no answer within TIMEOUT_MS
 *   network        Groq could not be reached
 */

const { BuddyError } = require('../shared/errors');

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MODEL = 'whisper-large-v3-turbo';
const TIMEOUT_MS = 30_000;
// Whisper reads its prompt as words said just before the recording. A line in English and Hinglish helps it write
// Hinglish back in English letters, the way people type it, rather than in Devanagari. The English comes first so
// that it leans to English. It is first left to detect the language itself (Hindi, English, Hinglish); a recording it
// takes for any other language (accented English is sometimes taken for Urdu or Nepali) is written down again as English.
// It also holds a few words of what people say to Buddy (its name, apps, a singer, Hinglish verbs), so that Whisper writes them
// right. It is a list, not sentences: on near-silent audio Whisper sometimes writes its prompt back, and that must never read
// as a request (see echoesPrompt). Kept short: Whisper reads only the last 224 tokens of a prompt.
const PROMPT = 'Buddy, Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, chalao, kholo, volume, namaste, kal, mujhe, chahiye.';
const KEEP_LANGUAGES = ['english', 'hindi'];
// About 2 MB of recording, as base64 (the app stops recording at 2 MB).
const AUDIO_MAX_CHARS = 2_800_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
// The kinds of recording the apps send, by their base type, with the file name Groq tells each one by.
const FILE_NAMES = { 'audio/webm': 'speech.webm', 'audio/ogg': 'speech.ogg', 'audio/mp4': 'speech.mp4', 'audio/wav': 'speech.wav' };
const AUDIO_TYPES = ['audio/webm', 'audio/webm;codecs=opus', 'audio/ogg', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/wav'];

// Segments Whisper itself doubts: probably no speech at all, or a very unsure reading of it.
const NO_SPEECH_OVER = 0.6;
const LOGPROB_UNDER = -1.8;
const ECHO_MIN_WORDS = 3; // a shorter run of the prompt's words may be what the person really said ("Chrome", "volume")

const wordsOf = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ').trim();

/**
 * Whether `text` is Whisper writing its own prompt back (what it does on near-silent audio): the whole prompt, or a run of at
 * least ECHO_MIN_WORDS of its words in order. Such text was never said, and the apps would act on it ("open Chrome").
 */
function echoesPrompt(text) {
  const said = wordsOf(text);
  if (!said) return false;
  const prompt = wordsOf(PROMPT);
  if (said === prompt) return true;
  return said.split(' ').length >= ECHO_MIN_WORDS && ` ${prompt} `.includes(` ${said} `);
}

/**
 * Whether Whisper's own numbers say nothing was said: every segment is probably silence (no_speech_prob over 0.6) or a very
 * unsure reading (avg_logprob under -1.8). Without segments, or with fields that are not numbers, it says nothing is wrong.
 */
function seemsSilent(j) {
  const segments = Array.isArray(j?.segments) ? j.segments : [];
  if (!segments.length) return false;
  return segments.every((seg) => Number.isFinite(seg?.no_speech_prob) && seg.no_speech_prob > NO_SPEECH_OVER
    || Number.isFinite(seg?.avg_logprob) && seg.avg_logprob < LOGPROB_UNDER);
}

const failure = (code) => Object.assign(new Error(`Groq could not write it down: ${code}`), { code });
const baseType = (mime) => mime.split(';')[0];

/**
 * The recording in a request body: { audio: bytes, mime }. One that is missing, too long, not base64, empty, or of a
 * kind Groq does not take is refused in plain words.
 */
function readRecording(body) {
  const { audio, mime } = body;
  const fine = typeof audio === 'string' && audio.length <= AUDIO_MAX_CHARS && BASE64.test(audio) && AUDIO_TYPES.includes(mime);
  const bytes = fine ? Buffer.from(audio, 'base64') : null;
  if (!bytes?.length) throw new BuddyError('bad_request', "That recording didn't come through. Try again.");
  return { audio: bytes, mime };
}

/** One go at Groq: its answer as JSON. `language` fixes the language spoken; without it Whisper detects it. */
async function ask({ apiKey, audio, type, language, fetchImpl, signal }) {
  const form = new FormData();
  form.append('file', new Blob([audio], { type }), FILE_NAMES[type]);
  form.append('model', MODEL);
  form.append('response_format', 'verbose_json'); // has the language it detected, besides the text
  form.append('temperature', '0');
  form.append('prompt', PROMPT);
  if (language) form.append('language', language);
  let res;
  try {
    // No content type here: fetch writes the form's own, with the boundary between its fields.
    res = await fetchImpl(GROQ_URL, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: form, signal });
  } catch (err) {
    throw failure(err?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (res.status === 429) throw failure('rate_limited');
  if (!res.ok) throw failure(`http_${res.status}`);
  let j;
  try {
    j = await res.json(); // the deadline covers reading the answer too
  } catch (err) {
    throw failure(err?.name === 'TimeoutError' ? 'timeout' : 'bad_answer');
  }
  if (typeof j?.text !== 'string') throw failure('bad_answer');
  return j;
}

/**
 * What was said in `audio` (bytes of kind `mime`), trimmed: '' when Whisper heard no words. When Whisper took it for
 * a language other than English or Hindi, it is written down once more as English and that is used.
 */
async function transcribeWithGroq({ apiKey, audio, mime, fetchImpl = fetch, signal = AbortSignal.timeout(TIMEOUT_MS) }) {
  const args = { apiKey, audio, type: baseType(mime), fetchImpl, signal };
  let j = await ask(args);
  const heard = typeof j.language === 'string' ? j.language.trim().toLowerCase() : '';
  if (heard && !KEEP_LANGUAGES.includes(heard)) j = await ask({ ...args, language: 'en' });
  const text = j.text.trim();
  return seemsSilent(j) || echoesPrompt(text) ? '' : text;
}

module.exports = { transcribeWithGroq, readRecording, GROQ_URL, PROMPT, TIMEOUT_MS, AUDIO_MAX_CHARS };
