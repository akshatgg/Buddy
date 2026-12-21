'use strict';

/**
 * "Ask Instinct …": the words that send a request to Instinct (the person's own AI assistant, which they text in
 * Messages), as { kind: 'instinct', text } with what to send in the person's own words, or null for anything else. It
 * only reads text: the Mac sends it (src/main/instinct.js), and the iPhone web app and a later Android port can use the
 * same words. A request is only one that names Instinct as who to ask: "my instinct says no" or "what is Instinct" are
 * for the AI.
 */

const SEP = '[\\s,!?:;.-]+';
const VERBS = '(?:pucho|poocho|puchho|puchiye|puch lo|pooch lo|bolo|bol do|batao|bata do|message karo|msg karo|likho)';
// "ask / tell / message / text Instinct (to|that) <request>"
const LEAD = new RegExp(`^(?:please${SEP})?(?:ask|tell|message|msg|text|ping)${SEP}instinct(?:${SEP}|$)(?:(?:to|that)\\s+)?`, 'i');
// "Instinct, <request>" (a comma or colon after the name: "Instinct is great" is not one) and "hey Instinct <request>"
const CALLED = /^(?:instinct\s*[,:]\s*|hey[\s,]+instinct(?:[\s,:!.-]+|$))/i;
// "Instinct se pucho <request>", "Instinct ko bolo (ki) <request>"
const HINGLISH_LEAD = new RegExp(`^instinct${SEP}(?:se|say|ko)${SEP}${VERBS}(?:${SEP}ki)?(?:${SEP}|$)`, 'i');
// "<request> Instinct se pucho", "<request>, Instinct ko bata do"
const HINGLISH_TAIL = new RegExp(`^(.+?)${SEP}instinct${SEP}(?:se|say|ko)${SEP}${VERBS}[\\s.!?]*$`, 'i');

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

/** The request as it goes to Instinct: no quotes around it, and a capital first letter. */
function tidy(text) {
  const s = text.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

function parseInstinct(text, names = []) {
  if (typeof text !== 'string') return null;
  const s = withoutName(text.trim(), names).trim();
  if (!s) return null;
  for (const re of [LEAD, CALLED, HINGLISH_LEAD]) {
    if (re.test(s)) return { kind: 'instinct', text: tidy(s.replace(re, '')) };
  }
  const tail = s.match(HINGLISH_TAIL);
  if (tail) return { kind: 'instinct', text: tidy(tail[1]) };
  return null;
}

module.exports = { parseInstinct };
