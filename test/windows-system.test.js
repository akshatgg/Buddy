'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsSystem } = require('../src/main/windows-system');

function make({ reg = {}, windows = [], killFails = [] } = {}) {
  const helperCalls = [];
  const run = [];
  const spawned = [];
  const execFile = async (file, args) => {
    run.push([file, args]);
    if (file === 'reg.exe') {
      const hive = args[1].split('\\')[0];
      const exe = args[1].split('\\').at(-1);
      const value = reg[`${hive}:${exe}`];
      if (!value) throw new Error('not found');
      return { stdout: `\r\n${args[1]}\r\n    (Default)    REG_SZ    ${value}\r\n` };
    }
    if (file === 'powershell.exe') return { stdout: JSON.stringify(windows) };
    if (file === 'taskkill.exe') {
      if (killFails.includes(Number(args[1]))) throw new Error('failed');
      return { stdout: 'SUCCESS' };
    }
    throw new Error(`unexpected ${file}`);
  };
  const spawn = (file, args, opts) => { spawned.push([file, args, opts]); return { unref() {}, on() {} }; };
  const helper = { async call(cmd, args) { helperCalls.push([cmd, args]); return { ok: true }; } };
  return { sys: createWindowsSystem({ helper, execFile, spawn, ownPid: 999 }), helperCalls, run, spawned };
}

test('volume and media go to the helper as they are', async () => {
  const { sys, helperCalls } = make();
  await sys.volume('up');
  await sys.volume('set', 40);
  await sys.media('next');
  assert.deepStrictEqual(helperCalls, [['volume', { change: 'up' }], ['volume', { change: 'set', level: 40 }], ['media', { change: 'next' }]]);
});

test('openUrlIn: the browser\'s program from App Paths gets the link as its one argument; this person\'s entry first', async () => {
  const a = make({ reg: { 'HKCU:chrome.exe': 'C:\\Users\\a\\Chrome\\chrome.exe', 'HKLM:chrome.exe': 'C:\\Program Files\\chrome.exe' } });
  assert.deepStrictEqual(await a.sys.openUrlIn('Google Chrome', 'https://www.youtube.com/watch?v=abc&t=1'), { ok: true });
  assert.deepStrictEqual(a.spawned.map((s) => [s[0], s[1]]), [['C:\\Users\\a\\Chrome\\chrome.exe', ['https://www.youtube.com/watch?v=abc&t=1']]]);
  const b = make({ reg: { 'HKLM:msedge.exe': '"C:\\Program Files (x86)\\Microsoft\\Edge\\msedge.exe"' } });
  assert.deepStrictEqual(await b.sys.openUrlIn('Microsoft Edge', 'https://example.com'), { ok: true });
  assert.strictEqual(b.spawned[0][0], 'C:\\Program Files (x86)\\Microsoft\\Edge\\msedge.exe');
});

test('openUrlIn: not installed, not known (Safari), or not a web link: { ok: false }, nothing started', async () => {
  const { sys, spawned } = make();
  assert.deepStrictEqual(await sys.openUrlIn('Google Chrome', 'https://example.com'), { ok: false });
  assert.deepStrictEqual(await sys.openUrlIn('Safari', 'https://example.com'), { ok: false });
  const { sys: s2, spawned: sp2 } = make({ reg: { 'HKCU:chrome.exe': 'C:\\c\\chrome.exe' } });
  assert.deepStrictEqual(await s2.openUrlIn('Google Chrome', 'file:///C:/secret'), { ok: false });
  assert.deepStrictEqual(await s2.openUrlIn('Google Chrome', 'not a url'), { ok: false });
  assert.deepStrictEqual([spawned, sp2], [[], []]);
});

const OPEN = [
  { id: 100, name: 'chrome', product: 'Google Chrome', desc: 'Google Chrome' },
  { id: 101, name: 'notepad', product: 'Microsoft® Windows® Operating System', desc: 'Notepad' },
  { id: 102, name: 'CalculatorApp', product: 'Microsoft® Windows® Operating System', desc: 'Calculator' },
  { id: 103, name: 'explorer', product: 'Microsoft® Windows® Operating System', desc: 'Windows Explorer' },
  { id: 104, name: 'Buddy', product: 'Buddy', desc: 'Buddy' },
  { id: 999, name: 'electron', product: 'Electron', desc: 'Electron' },
];

test('quit: closes by program name or product name, politely (no force)', async () => {
  const { sys, run } = make({ windows: OPEN });
  assert.deepStrictEqual(await sys.quit(['chrome', 'Google Chrome']), { closed: 1 });
  assert.deepStrictEqual(await sys.quit(['notepad']), { closed: 1 });
  assert.deepStrictEqual(await sys.quit(['calculator']), { closed: 1 }); // CalculatorApp starts with it
  const kills = run.filter((r) => r[0] === 'taskkill.exe').map((r) => r[1]);
  assert.deepStrictEqual(kills, [['/PID', '100'], ['/PID', '101'], ['/PID', '102']]);
});

test('quit: not open is 0; Buddy, the desktop and this very program are protected', async () => {
  const { sys, run } = make({ windows: OPEN });
  assert.deepStrictEqual(await sys.quit(['spotify']), { closed: 0 });
  assert.deepStrictEqual(await sys.quit(['explorer']), { protected: true });
  assert.deepStrictEqual(await sys.quit(['buddy']), { protected: true });
  assert.deepStrictEqual(await sys.quit(['electron']), { protected: true });
  assert.strictEqual(run.some((r) => r[0] === 'taskkill.exe'), false);
});

test('quit: one window alone is a single object, not a list; a close that failed is not counted', async () => {
  const one = make({ windows: OPEN[1] });
  assert.deepStrictEqual(await one.sys.quit(['notepad']), { closed: 1 });
  const bad = make({ windows: OPEN, killFails: [101] });
  assert.deepStrictEqual(await bad.sys.quit(['notepad']), { closed: 0 });
});
