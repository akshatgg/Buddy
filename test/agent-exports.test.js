'use strict';

/** What the agent modules give the ports (the Android app reads these through shared.json): named, frozen data. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loop = require('../shared/agent/loop');
const safety = require('../shared/agent/safety');
const { SETTINGS_PAGES, SYSTEM_AGENT } = require('../shared/agent/prompt');
const { RUNNER_LINES } = require('../shared/agent/runner-lines');

test('the loop gives its numbers, its lines and the words it tells the AI', () => {
  assert.deepStrictEqual(loop.LOOP_NUMBERS, { keepLog: 12, maxFails: 3, maxRepeats: 3, maxBad: 2, maxAsks: 2, submitKeys: ['enter', 'return', 'kp_enter', 'space'] });
  assert.strictEqual(loop.FEEDBACK.stale, 'stale: That element changed; here is the screen now.');
  assert.strictEqual(loop.FEEDBACK.noChange('click e2'), 'No change on the screen after click e2. Check the target, or try another control.');
  assert.deepStrictEqual(Object.keys(loop.WHY_DROPPED), ['screen', 'failed', 'nochange', 'asked', 'output', 'bad', 'cap', 'pause', 'done']);
  assert.strictEqual(loop.WHY_DROPPED.screen, 'the screen changed');
});

test('safety gives its word lists and patterns as data, for a port', () => {
  const d = safety.SAFETY_DATA;
  assert.ok(d.riskWords.includes('delete') && d.riskWords.includes('भेजें'));
  assert.deepStrictEqual(d.comfortRoles, ['switch', 'checkbox', 'slider', 'radio']);
  assert.ok(d.comfortWords.includes('bluetooth') && d.comfortNames.includes('dark'));
  assert.ok(d.payTitles.includes('upi') && d.messagingTitles.includes('whatsapp'));
  assert.ok(d.buttonRoles.includes('button') && d.changeRoles.includes('switch'));
  assert.ok(Object.values(d.lookalikes).every((v) => /^[a-z]$/.test(v)));
  for (const name of ['passwordNames', 'passwordPages', 'secretPaths', 'messagingNames', 'downloadLinks']) {
    const { source, flags } = d[name];
    assert.doesNotThrow(() => new RegExp(source, flags), name);
  }
  assert.ok(new RegExp(d.secretPaths.source, d.secretPaths.flags).test('~/AppData/Roaming/Microsoft/Vault/x'));
  assert.strictEqual(d.questionMax, 110);
  assert.deepStrictEqual(d.android.payApps, require('../shared/agent/platform-rules').PAY_APPS.android);
  assert.ok(d.android.passwordApps.includes('com.x8bit.bitwarden') && d.android.passwordApps.includes('com.bitwarden.desktop'), 'a union');
  assert.ok(d.android.messagingApps.includes('com.whatsapp') && d.android.messagingApps.includes('whatsapp.exe'));
  assert.deepStrictEqual(d.android.settingsApps, ['com.android.settings', 'com.google.android.permissioncontroller', 'com.android.systemui']);
  assert.deepStrictEqual(d.android.safeSchemes, ['http:', 'https:', 'mailto:', 'geo:']);
  assert.ok(d.android.installerFiles.source.includes('apk'));
  assert.ok(d.settingsNever.some((r) => r.words === ' play protect '));
});

test('the settings pages each platform lists, and the prompt says exactly them', () => {
  assert.deepStrictEqual(SETTINGS_PAGES.mac, ['appearance', 'wifi', 'bluetooth', 'sound', 'display', 'notifications', 'privacy', 'battery', 'network', 'focus', 'keyboard', 'general', 'desktop']);
  assert.ok(SETTINGS_PAGES.windows.includes('update') && SETTINGS_PAGES.windows.length === 19);
  assert.deepStrictEqual(SETTINGS_PAGES.android, ['wifi', 'bluetooth', 'sound', 'display', 'appearance', 'notifications', 'privacy', 'battery', 'network', 'location', 'apps', 'airplane', 'date', 'language', 'storage', 'general']);
  for (const platform of ['mac', 'windows', 'android']) assert.ok(SYSTEM_AGENT(platform, { format: 2 }).includes(`opens a settings page: ${SETTINGS_PAGES[platform].join(', ')}.`), platform);
});

test('the runner\'s lines per platform: the Mac\'s are the ones runner.js says; the phone says "phone"', () => {
  const runner = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'agent', 'runner.js'), 'utf8');
  for (const value of Object.values(RUNNER_LINES.mac).flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v)))) {
    assert.ok(runner.includes(JSON.stringify(value).slice(1, -1).replace(/\\"/g, '"')) || runner.includes(value), value);
  }
  assert.match(RUNNER_LINES.android.off, /phone/);
  assert.match(RUNNER_LINES.android.noAccess, /Accessibility/);
  assert.match(RUNNER_LINES.android.freeWeak, /your phone/);
  assert.ok(!('noAccess' in RUNNER_LINES.windows), 'Windows has no Accessibility line');
  assert.match(RUNNER_LINES.windows.off, /PC/);
  for (const platform of ['mac', 'windows', 'android']) {
    for (const key of ['off', 'consent', 'declined', 'freeWeak', 'busy', 'typeAnswer', 'tapYes', 'noRouteElse']) assert.strictEqual(typeof RUNNER_LINES[platform][key], 'string', `${platform} ${key}`);
    assert.deepStrictEqual(Object.keys(RUNNER_LINES[platform].noRoute), ['signed_out', 'blocked', 'network', 'no_key'], platform);
    assert.ok(!/Mac/.test(JSON.stringify(RUNNER_LINES[platform === 'mac' ? 'android' : platform])), platform);
  }
});
