'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { shortFollowAllowed } = require('../shared/follow-short');

test('shortFollowAllowed: a goodbye or an instant command is real, even with little voice', () => {
  for (const said of ['thanks', 'Thank you.', 'bas', 'stop', 'thanks Max', 'pause', 'next', 'mute', 'volume up', 'louder', 'quieter', 'open youtube']) {
    assert.strictEqual(shortFollowAllowed(said, ['Max']), true, said);
  }
});

test('shortFollowAllowed: filler words and anything that is not a goodbye or an instant command are dropped', () => {
  for (const said of ['you', 'hmm', 'yeah', 'what', 'ok', 'the', 'Max', '', '   ', 'what is the weather']) {
    assert.strictEqual(shortFollowAllowed(said, ['Max']), false, JSON.stringify(said));
  }
});

test('shortFollowAllowed: names may be missing or one string', () => {
  assert.strictEqual(shortFollowAllowed('pause'), true);
  assert.strictEqual(shortFollowAllowed('thanks Max', 'Max'), true);
  assert.strictEqual(shortFollowAllowed('hmm', null), false);
});
