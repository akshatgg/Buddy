'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { piecesOf, keywordLine, keywordsText } = require('../shared/wake-tokens');
const fixture = require('./fixtures/wake-pieces.json');

test('every phrase splits into the pieces the official sentencepiece makes', () => {
  const cases = Object.entries(fixture.cases);
  assert.ok(cases.length >= 360);
  for (const [text, pieces] of cases) assert.deepStrictEqual(piecesOf(text), pieces, text);
});

test('case and spacing do not matter', () => {
  assert.deepStrictEqual(piecesOf('  hey   Buddy '), ['▁HE', 'Y', '▁BU', 'D', 'D', 'Y']);
});

test('a keyword line is the pieces, then @ and the phrase as a label', () => {
  assert.strictEqual(keywordLine('hey buddy'), '▁HE Y ▁BU D D Y @hey_buddy');
  assert.strictEqual(keywordLine('Buddy'), '▁BU D D Y @buddy');
});

test('a character the vocabulary lacks gives no pieces and no keyword', () => {
  assert.strictEqual(piecesOf('héllo'), null);
  assert.strictEqual(keywordLine('hey ☃'), null);
  assert.strictEqual(piecesOf('   '), null);
});

test('keywordsText keeps the phrases it could split, one line each', () => {
  const { text, kept } = keywordsText(['hey buddy', 'buddy', 'hey ☃']);
  assert.deepStrictEqual(kept, ['hey buddy', 'buddy']);
  assert.strictEqual(text, '▁HE Y ▁BU D D Y @hey_buddy\n▁BU D D Y @buddy\n');
});

test('another vocabulary can be passed in', () => {
  const vocab = { pieces: [['<unk>', 0], ['▁A', -1], ['▁', -5], ['A', -2], ['B', -2]] };
  assert.deepStrictEqual(piecesOf('ab', vocab), ['▁A', 'B']);
  assert.strictEqual(piecesOf('z', vocab), null);
});

test('a keyword line may carry its own boost and threshold, before the label', () => {
  assert.strictEqual(keywordLine('max', undefined, { boost: 2, threshold: 0.08 }), '▁MA X :2 #0.08 @max');
  assert.strictEqual(keywordLine('max', undefined, { boost: 2 }), '▁MA X :2 @max');
  assert.strictEqual(keywordLine('max', undefined, {}), '▁MA X @max');
});

test('keywordsText applies the tuning by the number of words in the phrase', () => {
  const tune = { one: { boost: 2, threshold: 0.08 } };
  const { text } = keywordsText(['hey max', 'max'], undefined, tune);
  assert.strictEqual(text, '▁HE Y ▁MA X @hey_max\n▁MA X :2 #0.08 @max\n');
});
