'use strict';

// The Settings page on Windows (all-platforms spec §5.5, §5.7): "Use my PC for me" is the only row of Permissions, and hold
// to talk, "Hey Buddy" and only my voice are there too. The page is a browser script, so this reads its source.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HOLD_KEYS, HOLD_KEYS_WIN } = require('../src/main/modifier-tap');

const dir = path.join(__dirname, '..', 'src', 'renderer', 'settings');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(dir, 'settings.js'), 'utf8');

test('Permissions: the three Mac permissions are marked, the agent row is not, so only it shows on Windows', () => {
  const section = html.slice(html.indexOf('id="section-permissions"'), html.indexOf('id="section-general"'));
  const marked = [...section.matchAll(/<div class="group-row" data-mac-only>\s*<div class="grow">\s*<p class="row-title">([^<]+)</g)].map((m) => m[1]);
  assert.deepStrictEqual(marked, ['Accessibility', 'Screen Recording', 'Microphone']);
  assert.match(section, /<div id="agent-row" class="group-row">/);
  assert.match(section, /id="agent-title"/);
});

test('the page shows the agent row, Permissions, hold, wake and only-my-voice on Windows: none is hidden by onWindows()', () => {
  for (const id of ['agent-row', 'hold-row', 'wake-row', 'myvoice-row']) {
    assert.ok(!new RegExp(`\\$\\('${id}'\\)\\.hidden = [^;]*onWindows\\(\\)`).test(js), `${id} is not hidden on Windows`);
  }
  assert.ok(!/nav-item\[data-section="permissions"\]'\)\.hidden = onWindows/.test(js), 'the Permissions sidebar item stays');
  assert.match(js, /\[data-mac-only\]'\)\) row\.hidden = onWindows\(\)/);
  assert.match(js, /Use my \$\{device\} for me/);
});

test('the keys the page offers for hold to talk are the ones main accepts, on each system', () => {
  const grab = (name) => [...js.slice(js.indexOf(`const ${name} =`)).split('\n')[0].matchAll(/\['(\w+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(grab('HOLD_KEYS_WINDOWS'), HOLD_KEYS_WIN);
  assert.deepStrictEqual(grab('HOLD_KEYS_MAC'), HOLD_KEYS);
  assert.match(js, /AltGr types letters on some keyboards/);
});
