'use strict';

/**
 * The agent core for more than the Mac (docs/superpowers/specs/2026-12-18-all-platforms-design.md §4.3): one abilities
 * list per platform, the phone actions, and the system prompt that lists only what a platform can do. The Mac's prompt is
 * the one it always was, word for word, in all four forms.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ABILITIES, MAC_ABILITIES, PHONE_ONLY, ACTION_TYPES, BATCH_ENDERS, V2_ONLY, parseStep, parseSteps, createStepReader, describe,
} = require('../shared/agent/actions');
const { SYSTEM_AGENT, agentPrompt } = require('../shared/agent/prompt');
const { gridError, gridToPixels, isGridAction } = require('../shared/agent/grid');
const { CHANGE_CHECKED, NEEDS_PICTURE } = require('../shared/agent/loop');

const reply = (action) => JSON.stringify({ say: 'x…', action });
const listed = (system) => [...system.matchAll(/^- ([a-z_]+): \{"type"/gm)].map((m) => m[1]);

test('the Mac prompt is byte for byte what it was, in all four forms (a snapshot of the system prompt before the other platforms)', () => {
  for (const [format, coords] of [[1, 'pixels'], [1, 'grid'], [2, 'pixels'], [2, 'grid']]) {
    const file = path.join(__dirname, 'snapshots', `agent-system-mac-v${format}-${coords}.txt`);
    assert.strictEqual(SYSTEM_AGENT('mac', { format, coords }), fs.readFileSync(file, 'utf8'), `v${format} ${coords}`);
  }
  assert.strictEqual(SYSTEM_AGENT(), fs.readFileSync(path.join(__dirname, 'snapshots', 'agent-system-mac-v1-pixels.txt'), 'utf8'));
  assert.strictEqual(agentPrompt({ goal: 'g', screen: 's', step: 1, maxSteps: 3, jobId: 'job-12345678', platform: 'mac', format: 2 }).system,
    fs.readFileSync(path.join(__dirname, 'snapshots', 'agent-system-mac-v2-pixels.txt'), 'utf8'));
});

test('ABILITIES: the Mac is today\'s list in today\'s order, Windows has no menu, Android is the phone list', () => {
  assert.deepStrictEqual(Object.keys(ABILITIES), ['mac', 'windows', 'android']);
  assert.strictEqual(ABILITIES.mac, MAC_ABILITIES);
  assert.deepStrictEqual(MAC_ABILITIES.slice(0, 5), ['open_app', 'open_url', 'open_file', 'open_settings', 'menu']);
  assert.strictEqual(MAC_ABILITIES.length, 24);
  assert.deepStrictEqual(ABILITIES.windows, MAC_ABILITIES.filter((t) => t !== 'menu'));
  assert.deepStrictEqual(ABILITIES.android, [
    'open_app', 'open_url', 'open_settings', 'type', 'click', 'long_press', 'set_value', 'toggle', 'pick', 'scroll', 'focus', 'click_at', 'swipe',
    'zoom', 'back', 'home', 'recents', 'notifications_shade', 'quick_settings', 'look', 'wait', 'handover', 'ask_user', 'done', 'stuck',
  ]);
  for (const list of Object.values(ABILITIES)) {
    assert.ok(Object.isFrozen(list));
    assert.ok(list.every((t) => Object.hasOwn(ACTION_TYPES, t)), 'every ability is an action type');
  }
  assert.deepStrictEqual(PHONE_ONLY, ['swipe', 'long_press', 'back', 'home', 'recents', 'notifications_shade', 'quick_settings']);
  assert.deepStrictEqual(Object.keys(ACTION_TYPES).slice(-7), PHONE_ONLY, 'added at the end, so the Mac prompt does not change');
  assert.ok(!MAC_ABILITIES.some((t) => PHONE_ONLY.includes(t)) && !ABILITIES.windows.some((t) => PHONE_ONLY.includes(t)));
  for (const t of ['run', 'files', 'keys', 'open_file', 'menu', 'drag']) assert.ok(!ABILITIES.android.includes(t), t);
});

test('the phone actions are read: swipe takes two points, long_press an element, the global ones nothing', () => {
  const android = { abilities: ABILITIES.android };
  assert.deepStrictEqual(parseStep(reply({ type: 'swipe', from: { x: 540, y: 1600.4 }, to: { x: 540, y: '600' } }), android).action,
    { type: 'swipe', from: { x: 540, y: 1600 }, to: { x: 540, y: 600 } });
  assert.match(parseStep(reply({ type: 'swipe', from: { x: 1, y: 2 } }), android).error, /"to"/);
  assert.match(parseStep(reply({ type: 'swipe', from: { x: 'a', y: 2 }, to: { x: 1, y: 1 } }), android).error, /"from"/);
  assert.deepStrictEqual(parseStep(reply({ type: 'long_press', id: 'e12' }), android).action, { type: 'long_press', id: 'e12' });
  assert.match(parseStep(reply({ type: 'long_press', id: 'twelve' }), android).error, /element id/);
  for (const type of ['back', 'home', 'recents', 'notifications_shade', 'quick_settings']) {
    assert.deepStrictEqual(parseStep(reply({ type, id: 'e1', extra: 1 }), android).action, { type }, type);
  }
  assert.deepStrictEqual(parseStep(reply({ type: 'click_at', x: 1, y: 2, double: true, right: true }), android).action, { type: 'click_at', x: 1, y: 2, double: true, right: true });
});

test('a platform cannot do what is not in its list: the Mac no swipe, the phone no run', () => {
  assert.strictEqual(parseStep(reply({ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } })).error, 'This device cannot do "swipe".');
  assert.strictEqual(parseStep(reply({ type: 'back' })).error, 'This device cannot do "back".');
  assert.strictEqual(parseStep(reply({ type: 'run', command: 'ls' }), { abilities: ABILITIES.android }).error, 'This device cannot do "run".');
  assert.strictEqual(parseStep(reply({ type: 'files', op: 'list', path: '~' }), { abilities: ABILITIES.android }).error, 'This device cannot do "files".');
  assert.strictEqual(parseStep(reply({ type: 'menu', path: ['File'] }), { abilities: ABILITIES.windows }).error, 'This device cannot do "menu".');
  assert.ok(parseStep(reply({ type: 'run', command: 'ls' }), { abilities: ABILITIES.windows }).ok);
  const steps = parseSteps(`${reply({ type: 'back' })}\n${reply({ type: 'run', command: 'ls' })}`, { abilities: ABILITIES.android });
  assert.deepStrictEqual(steps.steps.map((s) => s.action.type), ['back']);
  assert.match(steps.error, /cannot do "run"/);
  const reader = createStepReader({ abilities: ABILITIES.android });
  assert.deepStrictEqual(reader.push(`${reply({ type: 'home' })}\n`).map((e) => e.step?.action.type), ['home']);
});

test('the phone actions in the log, and as the loop sees them', () => {
  assert.strictEqual(describe({ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }), 'swipe 1,2 to 3,4');
  assert.strictEqual(describe({ type: 'long_press', id: 'e12' }), 'long_press e12');
  assert.strictEqual(describe({ type: 'back' }), 'back');
  for (const t of ['back', 'home', 'recents', 'notifications_shade', 'quick_settings']) assert.ok(BATCH_ENDERS.includes(t), t);
  assert.ok(!BATCH_ENDERS.includes('swipe') && !BATCH_ENDERS.includes('long_press'));
  assert.deepStrictEqual(CHANGE_CHECKED, ['click', 'click_at', 'keys', 'pick', 'toggle', 'long_press', 'swipe']);
  assert.deepStrictEqual(NEEDS_PICTURE, ['click_at', 'drag', 'zoom', 'swipe']);
  assert.ok(V2_ONLY.includes('zoom'));
});

test('swipe is on the 0-1000 grid like drag', () => {
  assert.ok(isGridAction({ type: 'swipe' }));
  assert.strictEqual(gridError({ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 1000, y: 0 } }), null);
  assert.match(gridError({ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 1001, y: 0 } }), /swipe: points must be on the 0-1000 grid/);
  assert.deepStrictEqual(gridToPixels({ type: 'swipe', from: { x: 500, y: 500 }, to: { x: 0, y: 1000 } }, { width: 1080, height: 2400 }),
    { type: 'swipe', from: { x: 540, y: 1200 }, to: { x: 0, y: 2399 } });
});

test('Windows: the same actions but menu; Notepad, PowerShell, ctrl and alt, no cmd', () => {
  for (const [format, coords] of [[1, 'pixels'], [2, 'pixels'], [2, 'grid']]) {
    const system = SYSTEM_AGENT('windows', { format, coords });
    const list = listed(system);
    assert.deepStrictEqual(list, ABILITIES.windows.filter((t) => format === 2 || !V2_ONLY.includes(t)), `v${format} ${coords}`);
    assert.doesNotMatch(system, /^- menu:|\(.*\bmenu,/m);
    assert.match(system, /uses a Windows PC/);
    assert.match(system, /"name": "Notepad"/);
    assert.match(system, /PowerShell command/);
    assert.match(system, /Never as administrator/);
    assert.match(system, /modifiers \(ctrl, alt, shift\)/);
    assert.doesNotMatch(system, /\bcmd\b|\bfn\b|\bsudo\b|shell command/);
    assert.match(system, /"page": "appearance"[^\n]*update/);
    assert.match(system, /~ is the user folder/);
  }
  assert.match(SYSTEM_AGENT('windows', { format: 2 }), /Prefer, in this order: direct actions \(open_app, open_url, open_file, open_settings, keys, run, files\)/);
});

test('Android: only its abilities, in its order, with the phone wording and its own pages', () => {
  const grid = SYSTEM_AGENT('android', { format: 2, coords: 'grid' });
  for (const system of [SYSTEM_AGENT('android', { format: 2 }), grid]) {
    assert.deepStrictEqual(listed(system), ABILITIES.android);
    for (const gone of ['run', 'files', 'keys', 'menu', 'open_file', 'drag']) assert.doesNotMatch(system, new RegExp(`^- ${gone}:`, 'm'), gone);
    assert.match(system, /uses an Android phone/);
    assert.match(system, /"name": "WhatsApp"/);
    assert.match(system, /"page": "wifi"[^\n]*airplane/);
    for (const t of PHONE_ONLY) assert.match(system, new RegExp(`^- ${t}: \\{"type": "${t}"`, 'm'), t);
    assert.match(system, /taps a point[^\n]*"double": true[^\n]*"right": true/);
    assert.doesNotMatch(system, /\bcmd\b|Safari|~\/Downloads/);
    assert.match(system, /Prefer, in this order: direct actions \(open_app, open_url, open_settings, back, home, recents, notifications_shade, quick_settings\), then elements by id \(click, set_value, toggle, pick, scroll, focus, type, long_press\), and click_at or swipe only when nothing else works\./);
  }
  assert.match(grid, /swipe[^\n]*0-1000 grid/);
  assert.match(grid, /Points are on a 0-1000 grid/);
  assert.doesNotMatch(SYSTEM_AGENT('android', { format: 2 }), /0-1000/);
  assert.match(SYSTEM_AGENT('android', { format: 2 }), /swipe[^\n]*in its pixels/);
});

test('agentPrompt builds the platform\'s prompt from the input platform; an unknown one is the Mac', () => {
  const input = { goal: 'g', screen: 's', step: 1, maxSteps: 3, jobId: 'job-12345678', format: 2 };
  assert.strictEqual(agentPrompt({ ...input, platform: 'android' }).system, SYSTEM_AGENT('android', { format: 2 }));
  assert.strictEqual(agentPrompt({ ...input, platform: 'windows' }).system, SYSTEM_AGENT('windows', { format: 2 }));
  assert.strictEqual(agentPrompt({ ...input, platform: 'toString' }).system, SYSTEM_AGENT('mac', { format: 2 }));
  assert.strictEqual(SYSTEM_AGENT('constructor', { format: 2 }), SYSTEM_AGENT('mac', { format: 2 }));
});
