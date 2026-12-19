'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { speakable, chunkText, FIRST_MAX_WORDS } = require('../shared/tts-chunks');

const words = (s) => s.split(/\s+/).filter(Boolean).length;

test('speakable drops markdown, code, links and emoji, and keeps the words', () => {
  assert.strictEqual(speakable('**Done!** I opened `Chrome` for you 🎉'), 'Done! I opened Chrome for you');
  assert.strictEqual(speakable('See [the docs](https://example.com/a) now'), 'See the docs now');
  assert.strictEqual(speakable('Go to https://example.com/x?y=1 please'), 'Go to a link please');
  assert.strictEqual(speakable('Before\n```js\nconst a = 1;\n```\nAfter'), 'Before. After');
  assert.strictEqual(speakable('# Title\n- one\n- two'), 'Title. one. two');
  assert.strictEqual(speakable('  too   many\t spaces  '), 'too many spaces');
  assert.strictEqual(speakable(''), '');
  assert.strictEqual(speakable(null), '');
  assert.strictEqual(speakable(42), '42');
});

test('nothing to say gives no chunks', () => {
  assert.deepStrictEqual(chunkText(''), []);
  assert.deepStrictEqual(chunkText('   \n '), []);
  assert.deepStrictEqual(chunkText('🎉🎉'), []);
  assert.deepStrictEqual(chunkText('🎉 ***'), []);
  assert.deepStrictEqual(chunkText('... ?!'), []);
  assert.deepStrictEqual(chunkText(undefined), []);
});

test('a short line is one chunk, unchanged', () => {
  assert.deepStrictEqual(chunkText('Yes?'), ['Yes?']);
  assert.deepStrictEqual(chunkText('Done. Your volume is down to thirty percent.'), ['Done. Your volume is down to thirty percent.']);
});

test('the first chunk is short: the first sentence, or its first clause, or about eight words', () => {
  const a = chunkText("Sure! I've opened YouTube in Chrome for you. Anything else?");
  assert.strictEqual(a[0], "Sure! I've opened YouTube in Chrome for you.");
  assert.ok(words(a[0]) <= FIRST_MAX_WORDS);
  assert.deepStrictEqual(a.slice(1), ['Anything else?']);

  const long = chunkText('Well, since you asked me to look at the weather for tomorrow in Pune, it will rain.');
  assert.strictEqual(long[0], 'Well, since you asked me to look at');
});

test('a long first sentence is cut at its first comma when that is within eight words', () => {
  const chunks = chunkText('Because you asked me earlier today, I looked at the weather for tomorrow in Pune and it will rain.');
  assert.strictEqual(chunks[0], 'Because you asked me earlier today,');
  assert.strictEqual(chunks.join(' '), 'Because you asked me earlier today, I looked at the weather for tomorrow in Pune and it will rain.');
});

test('a long first sentence with no early comma is cut at eight words', () => {
  const chunks = chunkText('one two three four five six seven eight nine ten eleven twelve.');
  assert.strictEqual(chunks[0], 'one two three four five six seven eight');
  assert.strictEqual(chunks.join(' '), 'one two three four five six seven eight nine ten eleven twelve.');
});

test('a one-word first sentence is joined to the next so that the first chunk is not a single word', () => {
  const chunks = chunkText('Sure! Opening it now.');
  assert.deepStrictEqual(chunks, ['Sure! Opening it now.']);
  assert.deepStrictEqual(chunkText('Okay. Done.'), ['Okay. Done.']);
});

test('later chunks grow, and hold whole sentences', () => {
  const s = (n, label) => `${Array.from({ length: n }, (_, i) => `${label}${i}`).join(' ')}.`;
  const text = [s(5, 'a'), s(10, 'b'), s(9, 'c'), s(12, 'd'), s(20, 'e'), s(6, 'f')].join(' ');
  const chunks = chunkText(text);
  assert.strictEqual(chunks[0], s(5, 'a'));
  assert.ok(chunks.length >= 3);
  assert.strictEqual(chunks.join(' '), text, 'nothing is lost or reordered');
  for (const c of chunks.slice(1)) assert.ok(words(c) <= 28, c);
  assert.ok(words(chunks[1]) <= 16);
});

test('a very long sentence is cut at a comma near the end of its allowance, else at the word limit', () => {
  const body = Array.from({ length: 70 }, (_, i) => `w${i}`);
  body[19] += ',';
  const text = `Hello there. ${body.join(' ')}.`;
  const chunks = chunkText(text);
  assert.strictEqual(chunks.join(' '), text);
  for (const c of chunks) assert.ok(words(c) <= 28, `${words(c)} words`);
  assert.ok(chunks.length >= 4);
});

test('numbers, abbreviations and quotes are not sentence ends', () => {
  assert.deepStrictEqual(chunkText('It costs 3.5 dollars. Mr. Rao paid. e.g. cash.'), ['It costs 3.5 dollars.', 'Mr. Rao paid. e.g. cash.']);
  assert.deepStrictEqual(chunkText('He said "stop." Then left.'), ['He said "stop."', 'Then left.']);
});

test('the Hindi full stop and new lines end a sentence', () => {
  const chunks = chunkText('Theek hai, main kar deta hoon। Ho gaya\nAur kuch?');
  assert.strictEqual(chunks.join(' ').replace(/\s+/g, ' '), 'Theek hai, main kar deta hoon। Ho gaya. Aur kuch?');
});

test('a huge text is cut at the limit, at a sentence end', () => {
  const text = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  const chunks = chunkText(text);
  const total = chunks.join(' ').length;
  assert.ok(total <= 2000 && total > 1500, String(total));
  assert.ok(chunks.at(-1).endsWith('here.'));
});
