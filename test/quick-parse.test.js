'use strict';

/**
 * Every case in shared/quick-cases.js, run against shared/quick-parse.js directly (no Mac, no Electron): the parser the
 * Mac and Windows app, the iPhone web app and (through quick-cases.json) the Android app must all agree with.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const quickParse = require('../shared/quick-parse');
const { CASES, FAMILIES } = require('../shared/quick-cases');

test('shared/quick-parse.js is a plain module: it runs with no Node, Electron or browser globals at all', () => {
  const source = fs.readFileSync(require.resolve('../shared/quick-parse'), 'utf8');
  const module = { exports: {} };
  const required = [];
  // An empty world: only JavaScript itself, and `require` for the one file next to it.
  const world = vm.createContext({ module, require: (name) => { required.push(name); return require('../shared/keys'); } });
  vm.runInContext(source, world);
  assert.deepStrictEqual(required, ['./keys']);
  assert.deepStrictEqual(Object.keys(module.exports).sort(), [
    'KEY_MODIFIERS', 'KEY_NAMES', 'MULTI_SPLIT_RE', 'NOT_IN_A_CHAIN', 'SITES', 'clampVolume', 'cleanPhrase', 'normalize', 'parseCleaned', 'parseQuick',
    'parseType', 'searchUrl', 'siteFor',
  ]);
  assert.strictEqual(JSON.stringify(module.exports.parseQuick('open instagram')), JSON.stringify({ kind: 'open', target: 'instagram' })); // (made in another world, so compared as text)
});

test('the cases are many, in every family, and each says what must happen', () => {
  assert.ok(CASES.length > 500, `${CASES.length} cases`);
  for (const family of Object.keys(FAMILIES)) assert.ok(CASES.some((c) => c.family === family), family);
  assert.ok(CASES.some((c) => c.expected === null) && CASES.some((c) => c.expected?.kind === 'ui') && CASES.some((c) => c.names.length));
  for (const c of CASES) assert.ok(typeof c.text === 'string' && Array.isArray(c.names) && c.expected !== undefined, c.text);
});

for (const [family, { yes, no }] of Object.entries(FAMILIES)) {
  test(`quick-parse: ${family}: every phrase parses as it must, and the near misses do not`, () => {
    assert.ok(yes.length + no.length > 0);
    for (const c of CASES.filter((x) => x.family === family)) {
      if (c.expected === null) assert.strictEqual(quickParse.parseQuick(c.text, c.names), null, c.text);
      else assert.deepStrictEqual(quickParse.parseQuick(c.text, c.names), c.expected, c.text);
    }
  });
}
