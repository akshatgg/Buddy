'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { FIXED_LINES } = require('../src/main/fixed-lines');
const { chunkText } = require('../shared/tts-chunks');

test('the fixed lines are the ones Buddy says', () => {
  assert.ok(FIXED_LINES.includes('Yes?'));
  assert.ok(FIXED_LINES.includes("I'm still on the last one. Ask me again in a moment."));
  assert.ok(FIXED_LINES.includes('Okay, not sent.'));
  assert.ok(FIXED_LINES.includes("I didn't catch that."));
  assert.strictEqual(new Set(FIXED_LINES).size, FIXED_LINES.length);
});

test('every fixed line is a plain sentence that is spoken as it is written', () => {
  for (const line of FIXED_LINES) {
    assert.ok(typeof line === 'string' && line.length > 0 && line.length < 80, line);
    assert.ok(chunkText(line).length >= 1, line);
  }
});
