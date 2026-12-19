'use strict';

/**
 * Whisper's prompt (what the server gives it as "words said just before"), and whether a text is that prompt written back.
 * On near-silent audio Whisper writes its prompt back, sometimes garbled ("Cri-Tube, Sotify"): such text was never said, and
 * Buddy would act on it ("open Chrome"). The server (web/lib/transcribe.js) drops it, and so does the device before it acts
 * (src/main/wake.js, actions.js transcribe()), since an older server may still answer with it.
 */

// A list, not sentences, in English and Hinglish: it helps Whisper write Hinglish in English letters, and write Buddy's
// own words (its name, apps, a singer, Hinglish verbs) right. Whisper reads only the last 224 tokens of a prompt.
const PROMPT = 'Buddy, Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, chalao, kholo, volume, namaste, kal, mujhe, chahiye.';
const ECHO_MIN_WORDS = 3; // a shorter run of the prompt's words may be what the person really said ("Chrome", "volume")
const FUZZY_MIN_LETTERS = 4; // a word this long may be a prompt word misspelled
const FUZZY_DISTANCE = 2;
const FUZZY_MIN_MATCHED = 6; // distinct prompt words, in the prompt's order
const FUZZY_MIN_SHARE = 0.7; // of all the words said

const wordsOf = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ').trim();

function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

const PROMPT_WORDS = wordsOf(PROMPT).split(' ');

/** Whether `word` (letters only, hyphens already joined) is a prompt word, or one of 4 letters or more within 2 edits of it. */
const isPromptWord = (word, promptWord) => word === promptWord
  || (word.length >= FUZZY_MIN_LETTERS && promptWord.length >= FUZZY_MIN_LETTERS && distance(word, promptWord) <= FUZZY_DISTANCE);

/** The words said, a hyphenated piece ("Cri-Tube") joined into one word. */
const spokenWords = (text) => String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}'-]+/u)
  .map((w) => w.replace(/-+/g, '').replace(/[^\p{L}\p{N}']/gu, ''))
  .filter(Boolean);

/**
 * Whether `text` is Whisper writing its prompt back: the whole prompt, or a run of at least ECHO_MIN_WORDS of its words in
 * order; or, however garbled, at least FUZZY_MIN_MATCHED different prompt words (each within 2 edits when it has 4 letters or
 * more) in the prompt's order that make up at least 70% of the words said.
 */
function echoesPrompt(text) {
  const said = wordsOf(text);
  if (!said) return false;
  const prompt = PROMPT_WORDS.join(' ');
  if (said === prompt) return true;
  if (said.split(' ').length >= ECHO_MIN_WORDS && ` ${prompt} `.includes(` ${said} `)) return true;
  const words = spokenWords(text);
  let at = 0;
  let matched = 0;
  for (const word of words) {
    const found = PROMPT_WORDS.findIndex((p, i) => i >= at && isPromptWord(word, p));
    if (found !== -1) {
      matched += 1;
      at = found + 1;
    }
  }
  return matched >= FUZZY_MIN_MATCHED && matched / words.length >= FUZZY_MIN_SHARE;
}

module.exports = { PROMPT, echoesPrompt };
