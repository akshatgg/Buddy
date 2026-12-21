'use strict';

/**
 * "Ask Instinct …": the words that send a request to Instinct (the person's own AI assistant, which they text in
 * Messages), as { kind: 'instinct', text } with what to send in the person's own words, or null for anything else. It
 * only reads text: the Mac sends it (src/main/instinct.js), and the iPhone web app and a later Android port can use the
 * same words. A request is only one that names Instinct as who to ask: "my instinct says no" or "what is Instinct" are
 * for the AI.
 */

const SEP = '[\\s,!?:;.-]+';
// after the word "instinct" a "." only separates when a space or the end follows: "instinct.com" is not Instinct
// ("..." and "…" are separators too)
const ISEP = '(?:[\\s,!?:;…-]|(?:\\.{3}|\\.)(?=\\s|$))+';
const MAX_LENGTH = 2000; // a longer text is not a request, and the patterns below never run on it
const VERBS = '(?:pucho|poocho|puchho|puchiye|puch lo|pooch lo|bolo|bol do|batao|bata do|message karo|msg karo|likho)';
// "(please) (can you) ask / tell / message / text Instinct (to|that) <request>"; but "tell Instinct is slow" is about it
// (only after "tell": "ask Instinct is my flight on time" is a question, and so is "tell Instinct, is it done?")
const STATEMENT = "(?!\\s*(?:is|was|says|said|seems|looks|thinks|isn['’]t|wasn['’]t|has|had)(?![\\w'’]))";
const POLITE = `(?:(?:please${SEP})?(?:can|could|will|would)\\s+you(?:${SEP}please)?${SEP}|please${SEP})?`;
const LEAD = new RegExp(`^${POLITE}(?:(?:ask|message|msg|text|ping)${SEP}instinct(?:${ISEP}|$)|tell${SEP}instinct(?:(?=\\s*[,:])${ISEP}|${ISEP}${STATEMENT}|$))(?:(?:to|that)(?:\\s+|$))?`, 'i');
// "Instinct, <request>" and "hi / ok Instinct, <request>" (a comma or colon after the name: "Instinct is great" and "ok instinct
// says no" are not one), and "hey Instinct <request>"
const CALLED = new RegExp(`^(?:instinct\\s*[,:]\\s*|(?:hi|hello|okay|ok)[\\s,]+instinct\\s*[,:]\\s*|hey[\\s,]+instinct(?:${ISEP}|$))`, 'i');
// "Instinct se pucho <request>", "Instinct ko bolo (ki) <request>"
const HINGLISH_LEAD = new RegExp(`^instinct${ISEP}(?:se|say|ko)${SEP}${VERBS}(?:${SEP}ki)?(?:${SEP}|$)`, 'i');
// "<request> Instinct se pucho", "<request>, Instinct ko bata do"
const HINGLISH_TAIL = new RegExp(`^(.+?)${SEP}instinct${ISEP}(?:se|say|ko)${SEP}${VERBS}[\\s.!?]*$`, 'i');

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text without "hey Buddy," or the buddy's own name in front, as the person may say or type it. */
function withoutName(text, names) {
  const list = [...new Set([...(Array.isArray(names) ? names : [names]), 'buddy'].map((n) => String(n || '').trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  for (const name of list) {
    const re = new RegExp(`^(?:(?:hey|hi|hello|ok|okay)${SEP})?${escape(name)}(?:${SEP}|$)`, 'i');
    if (re.test(text)) return text.replace(re, '');
  }
  return text;
}

/** The text with a capital first letter ('' for nothing). */
function capitalize(text) {
  const s = typeof text === 'string' ? text : '';
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

/** The request as it goes to Instinct: no quotes around it (only when it both starts and ends with one), and a capital first letter. */
function tidy(text) {
  const t = text.trim();
  return capitalize((t.match(/^["'“”]+([\s\S]*?)["'“”]+$/)?.[1] ?? t).trim());
}

function parseInstinct(text, names = []) {
  if (typeof text !== 'string' || text.length > MAX_LENGTH) return null;
  const s = withoutName(text.trim(), names).trim();
  if (!s) return null;
  for (const re of [LEAD, CALLED, HINGLISH_LEAD]) {
    if (re.test(s)) return { kind: 'instinct', text: tidy(s.replace(re, '')) };
  }
  const tail = s.match(HINGLISH_TAIL);
  if (tail) return { kind: 'instinct', text: tidy(tail[1]) };
  return null;
}

// Instinct mode: the whole message is one of these (any case, a "please" in front or behind, and a ".", "!" or "?" at the end).
const MODE_ON = new Set(['instinct mode', 'instinct mode on', 'turn on instinct mode', 'start instinct mode', 'talk to instinct', 'instinct se baat karo', 'instinct se baat kro']);
const MODE_OFF = new Set([
  'instinct mode off', 'turn off instinct mode', 'stop instinct mode', 'exit instinct mode', 'leave instinct mode', 'back to buddy',
  'instinct mode band karo', 'instinct mode band kro',
]);

/**
 * "instinct mode", "back to buddy" …: 'on' or 'off' when the whole message is the words that turn Instinct mode on or off
 * (after "hey Buddy," or the buddy's own name is taken off, the way parseInstinct does), else null. "what is instinct mode"
 * and "instinct mode is cool" are for the AI. "back to <the buddy's name>" turns it off as well.
 */
function parseInstinctMode(text, names = []) {
  if (typeof text !== 'string' || text.length > MAX_LENGTH) return null;
  const s = withoutName(text.trim(), names).toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^please\s+/, '')
    .replace(/[\s.!?,…]+(?:please)?[\s.!?,…]*$/, '')
    .trim();
  if (!s) return null;
  if (MODE_ON.has(s)) return 'on';
  if (MODE_OFF.has(s)) return 'off';
  const back = s.match(/^back to (.+)$/);
  if (back) {
    const own = (Array.isArray(names) ? names : [names]).map((n) => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean);
    if (own.includes(back[1])) return 'off';
  }
  return null;
}

module.exports = { parseInstinct, parseInstinctMode, capitalize };
