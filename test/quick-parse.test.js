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
const { CASES, CHAINS, FAMILIES } = require('../shared/quick-cases');

test('shared/quick-parse.js is a plain module: it runs with no Node, Electron or browser globals at all', () => {
  const source = fs.readFileSync(require.resolve('../shared/quick-parse'), 'utf8');
  const module = { exports: {} };
  const required = [];
  // An empty world: only JavaScript itself, and `require` for the one file next to it.
  const world = vm.createContext({ module, require: (name) => { required.push(name); return require('../shared/keys'); } });
  vm.runInContext(source, world);
  assert.deepStrictEqual(required, ['./keys']);
  assert.deepStrictEqual(Object.keys(module.exports).sort(), [
    'AGAIN_MS', 'KEY_MODIFIERS', 'KEY_NAMES', 'MAX_CHAIN', 'MULTI_SPLIT_RE', 'NOT_IN_A_CHAIN', 'SITES', 'clampVolume', 'cleanPhrase', 'normalize', 'nowAnswer', 'parseCleaned', 'parseCommands',
    'parseQuick', 'parseType', 'searchUrl', 'siteFor',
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

test('parseCommands: every chain is the commands to run in order, or null for the AI', () => {
  assert.ok(CHAINS.length >= 30 && CHAINS.some((c) => c.expected?.length === 4) && CHAINS.some((c) => c.expected === null));
  for (const { text, names, expected } of CHAINS) assert.deepStrictEqual(quickParse.parseCommands(text, names), expected, text);
});

test('parseCommands: one command is a list of one, and is what parseQuick says', () => {
  for (const c of CASES) {
    if (c.expected === null) continue;
    assert.deepStrictEqual(quickParse.parseCommands(c.text, c.names), [c.expected], c.text);
  }
});

test('parseCommands: never more than four parts, never a ui or again part in a chain', () => {
  assert.strictEqual(quickParse.parseCommands('mute, mute, mute, mute, mute'), null);
  assert.strictEqual(quickParse.parseCommands('mute and zoom in'), null);
  assert.strictEqual(quickParse.parseCommands('mute and undo'), null);
  assert.strictEqual(quickParse.parseCommands(undefined), null);
});

test("cleanPhrase: the name misheard by the speech writer is stripped only with punctuation after it; real first words stay", () => {
  const clean = (text) => quickParse.cleanPhrase(text, ['Max']);
  assert.strictEqual(clean('Emax, volume down.'), 'volume down');
  assert.strictEqual(clean('B-Mex, aaj kya date hai'), 'aaj kya date hai');
  assert.strictEqual(clean('Heymax. Open YouTube.'), 'open youtube');
  assert.strictEqual(clean('Hey Macs, mute.'), 'mute');
  assert.strictEqual(clean('Max, mix it'), 'mix it');
  assert.strictEqual(clean('Make a note'), 'make a note');
  assert.strictEqual(clean('Mix it'), 'mix it');
  assert.strictEqual(clean('Emax volume down'), 'emax volume down', 'no punctuation: left as it is');
  assert.strictEqual(clean('Mom, call dad'), 'mom, call dad', 'three letters must be one edit away');
  assert.strictEqual(clean('Mix, it'), 'it', 'one edit from the name');
  assert.strictEqual(quickParse.cleanPhrase('Budy, mute', ['Buddy']), 'mute');
});
