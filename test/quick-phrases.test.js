'use strict';

/**
 * A phrase matrix for the instant commands (no AI): per family, realistic English and Hinglish phrasings that MUST
 * match with this exact result, and near misses that must NOT match (they go to the AI).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseQuick } = require('../src/main/quick');
const { PHRASES: FAMILIES, helpers: { open, yt } } = require('../shared/quick-cases'); // the phrases live in shared/, where every platform's parser is checked against them

for (const [family, { yes, no }] of Object.entries(FAMILIES)) {
  test(`phrases: ${family} matches`, () => {
    for (const [phrase, expected] of yes) {
      assert.deepStrictEqual(parseQuick(phrase), expected, phrase);
    }
  });
  test(`phrases: ${family} near misses go to the AI`, () => {
    for (const phrase of no) {
      assert.strictEqual(parseQuick(phrase), null, phrase);
    }
  });
}

test('phrases: play keeps song titles that hold small words, and drops Hinglish fillers', () => {
  assert.deepStrictEqual(parseQuick('play stand by me'), yt('stand by me'));
  assert.deepStrictEqual(parseQuick('play call me maybe'), yt('call me maybe'));
  assert.deepStrictEqual(parseQuick('play tom and jerry theme'), yt('tom and jerry theme'));
  assert.deepStrictEqual(parseQuick('play arijit singh album karo'), yt('arijit singh album'));
  assert.deepStrictEqual(parseQuick('hey buddy play kesariya', ['Buddy']), yt('kesariya'));
  assert.deepStrictEqual(parseQuick('arijit singh ka naya gaana chalao'), yt('arijit singh new'));
  assert.strictEqual(parseQuick('pehla gaana sunao'), null);
  assert.strictEqual(parseQuick('kesariya me chalao'), null);
  assert.strictEqual(parseQuick('play lofi and open spotify'), null);
  assert.strictEqual(parseQuick('play hold on tight'), null);
});

test('phrases: "X chalao" for an app or a site still opens it', () => {
  assert.deepStrictEqual(parseQuick('instagram chalao'), open('instagram'));
  assert.deepStrictEqual(parseQuick('spotify chalao'), open('spotify'));
  assert.deepStrictEqual(parseQuick('chrome chalao'), open('chrome'));
  assert.deepStrictEqual(parseQuick('google chrome chalao'), open('google chrome'));
  assert.deepStrictEqual(parseQuick('notes chalao'), { kind: 'open', target: 'notes', orPlay: true });
});
