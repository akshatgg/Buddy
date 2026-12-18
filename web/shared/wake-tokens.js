'use strict';

/**
 * Splits wake phrases into the word pieces of the keyword spotter's model, so any name can be a wake word.
 * sherpa-onnx's KeywordSpotter reads its keywords as lines of pieces ("▁HE Y ▁BU D D Y @hey_buddy") and fails on plain
 * text ("Cannot find ID for token HEY"). The model's pieces come from a sentencepiece UNIGRAM model, so a word is cut by
 * Viterbi: the cut whose pieces' scores add up highest. shared/wake-vocab.json holds the pieces and scores; the tests
 * compare the cuts with what the official sentencepiece makes. Pure JS, no model needed.
 */

const DEFAULT_VOCAB = require('./wake-vocab.json');

const WORD_MARK = '▁'; // ▁, sentencepiece's "a new word starts here"
const SPECIAL = new Set(['<blk>', '<sos/eos>', '<unk>']);

// Vocabularies are turned into piece -> score maps once.
const tables = new WeakMap();
function tableOf(vocab) {
  let table = tables.get(vocab);
  if (!table) {
    table = new Map();
    let longest = 1;
    for (const [piece, score] of vocab.pieces) {
      if (SPECIAL.has(piece)) continue;
      table.set(piece, score);
      longest = Math.max(longest, Array.from(piece).length);
    }
    table.longest = longest;
    tables.set(vocab, table);
  }
  return table;
}

/** The best cut of one "▁WORD" into pieces, or null when some character is in no piece. */
function cutWord(word, table) {
  const chars = Array.from(word);
  const n = chars.length;
  // best[i]: the best cut of the first i characters. Higher score wins; the same score, fewer pieces.
  const best = new Array(n + 1).fill(null);
  best[0] = { score: 0, count: 0, from: -1 };
  for (let end = 1; end <= n; end++) {
    for (let start = Math.max(0, end - table.longest); start < end; start++) {
      if (!best[start]) continue;
      const score = table.get(chars.slice(start, end).join(''));
      if (score === undefined) continue;
      const total = best[start].score + score;
      const count = best[start].count + 1;
      const now = best[end];
      if (!now || total > now.score + 1e-9 || (Math.abs(total - now.score) <= 1e-9 && count < now.count)) {
        best[end] = { score: total, count, from: start };
      }
    }
  }
  if (!best[n]) return null;
  const pieces = [];
  for (let end = n; end > 0; end = best[end].from) pieces.unshift(chars.slice(best[end].from, end).join(''));
  return pieces;
}

/** The pieces of a phrase ("hey buddy" -> ▁HE Y ▁BU D D Y), or null when it cannot be written with the vocabulary. */
function piecesOf(text, vocab = DEFAULT_VOCAB) {
  const words = String(text || '').toUpperCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const table = tableOf(vocab);
  const all = [];
  for (const word of words) {
    const pieces = cutWord(WORD_MARK + word, table);
    if (!pieces) return null;
    all.push(...pieces);
  }
  return all;
}

/** The label the spotter reports for a phrase: "hey buddy" -> "hey_buddy". */
const labelOf = (phrase) => String(phrase).trim().toLowerCase().replace(/\s+/g, '_');

/**
 * One line of the keywords file: "▁HE Y ▁BU D D Y @hey_buddy", or null. `tune` may give this keyword its own boost (":2")
 * and threshold ("#0.08") instead of the spotter's global ones.
 */
function keywordLine(phrase, vocab = DEFAULT_VOCAB, tune = {}) {
  const pieces = piecesOf(phrase, vocab);
  if (!pieces) return null;
  const own = [];
  if (Number.isFinite(tune.boost)) own.push(`:${tune.boost}`);
  if (Number.isFinite(tune.threshold)) own.push(`#${tune.threshold}`);
  return `${[...pieces, ...own].join(' ')} @${labelOf(phrase)}`;
}

/**
 * The keywords file text for these phrases, and which phrases made it in (the ones that could be split). `tune`:
 * { one, many } is a { boost, threshold } for the one-word phrases and for the longer ones.
 */
function keywordsText(phrases, vocab = DEFAULT_VOCAB, tune = {}) {
  const kept = [];
  let text = '';
  for (const phrase of phrases) {
    const line = keywordLine(phrase, vocab, (phrase.trim().split(/\s+/).length === 1 ? tune.one : tune.many) || {});
    if (!line) continue;
    kept.push(phrase);
    text += `${line}\n`;
  }
  return { text, kept };
}

module.exports = { piecesOf, keywordLine, keywordsText, labelOf, DEFAULT_VOCAB };
