'use strict';

/**
 * Buddy's natural voice speaks a line chunk by chunk: the first chunk is short, so that the first sound comes soon, and
 * the rest grow, so that the voice keeps ahead of its own playback. speakable() makes the text fit for speaking (no
 * markdown, links or emoji); chunkText() cuts it. Pure, for the main process and for tests.
 */

const FIRST_MAX_WORDS = 8; // the first chunk: its first sentence or clause, at most this many words
const FIRST_MIN_WORDS = 2; // a first sentence shorter than this is joined to the next ("Sure!")
const LIMITS = [FIRST_MAX_WORDS, 16, 28]; // the longest chunk (in words) by its place; the last one goes on for the rest
const MAX_CHARS = 2000; // a line longer than this is cut at a sentence end: nobody listens to a whole page

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'no', 'approx', 'inc', 'ltd']);
const CLAUSE_END = /[,;:–—]$/;

const countWords = (s) => s.split(/\s+/).filter(Boolean).length;

/** The text as it is spoken: markdown, code, links and emoji left out. */
function speakable(text) {
  let s = String(text ?? '');
  s = s.replace(/```[\s\S]*?(```|$)/g, '\n');
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, 'a link');
  s = s.replace(/`+/g, '');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, ''); // headings
  s = s.replace(/^\s{0,3}>\s?/gm, ''); // quotes
  s = s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, ''); // list marks
  s = s.replace(/[*_~]{1,3}(?=\S)/g, '').replace(/(?<=\S)[*_~]{1,3}/g, '');
  s = s.replace(/\p{Extended_Pictographic}/gu, '').replace(/\uFE0F|\u200D|\u20E3/g, '');
  // Lines become sentences: a line that ends with no mark gets a full stop, except the last.
  const lines = s.split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const ended = /[.!?\u2026\u0964]["')\]\u201D\u2019]*$/;
  if (!/[\p{L}\p{N}]/u.test(lines.join(' '))) return ''; // only marks and symbols: nothing to say
  return lines.map((line, i) => (i < lines.length - 1 && !ended.test(line) ? `${line}.` : line)).join(' ');
}

/** Sentences of one run of text, whole (their marks stay on them). */
function sentencesOf(text) {
  const parts = text.split(/(?<=[.!?…।]["')\]”’]*)\s+/);
  const out = [];
  for (const part of parts) {
    const last = out.length ? out[out.length - 1] : null;
    const lastWord = last ? last.split(/\s+/).pop().replace(/[.]+$/, '').toLowerCase() : '';
    if (last && /\.$/.test(last) && ABBREVIATIONS.has(lastWord)) out[out.length - 1] = `${last} ${part}`;
    else out.push(part);
  }
  return out.filter(Boolean);
}

/**
 * Cuts `sentence` into [head, rest] at most `limit` words long. `first`: the first clause end within the limit (the first
 * chunk), else the last clause end in the second half of the limit; with none, at the limit.
 */
function cutAt(sentence, limit, first) {
  const ws = sentence.split(/\s+/).filter(Boolean);
  let at = Math.min(limit, ws.length);
  const ends = [];
  for (let i = 2; i <= at; i++) if (CLAUSE_END.test(ws[i - 1])) ends.push(i);
  if (first && ends.length) at = ends[0];
  else if (!first) {
    const late = ends.filter((i) => i >= Math.ceil(limit / 2));
    if (late.length) at = late[late.length - 1];
  }
  return [ws.slice(0, at).join(' '), ws.slice(at).join(' ')];
}

/** The words as short pieces to be spoken one after the other; [] when there is nothing to say. */
function chunkText(text) {
  let clean = speakable(text);
  if (clean.length > MAX_CHARS) {
    const cut = clean.slice(0, MAX_CHARS);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    clean = end > 0 ? cut.slice(0, end + 1) : cut;
  }
  const queue = sentencesOf(clean);
  const chunks = [];
  while (queue.length) {
    const limit = LIMITS[Math.min(chunks.length, LIMITS.length - 1)];
    const first = chunks.length === 0;
    const parts = [];
    let used = 0;
    while (queue.length) {
      const w = countWords(queue[0]);
      if (!parts.length && w > limit) {
        const [head, rest] = cutAt(queue[0], limit, first);
        parts.push(head);
        if (rest) queue[0] = rest;
        else queue.shift();
        break;
      }
      if (used + w > limit) break;
      parts.push(queue.shift());
      used += w;
      if (first && used >= FIRST_MIN_WORDS) break; // the first chunk is one sentence, unless that was a single word
    }
    chunks.push(parts.join(' '));
  }
  return chunks;
}

module.exports = { speakable, chunkText, FIRST_MAX_WORDS, LIMITS };
