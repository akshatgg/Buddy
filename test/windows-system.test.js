'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWindowsSystem } = require('../src/main/windows-system');

function make({ reg = {}, windows = [], killFails = [], exists = () => true, spawnEvent = 'spawn', env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' } } = {}) {
  const helperCalls = [];
  const run = [];
  const spawned = [];
  const execFile = async (file, args) => {
    run.push([file, args]);
    if (/reg\.exe$/.test(file)) {
      const hive = args[1].split('\\')[0];
      const exe = args[1].split('\\').at(-1);
      const value = reg[`${hive}:${exe}`];
      if (!value) throw new Error('not found');
      return { stdout: `\r\n${args[1]}\r\n    (Default)    REG_SZ    ${value}\r\n` };
    }
    if (/powershell\.exe$/.test(file)) return { stdout: JSON.stringify(windows) };
    if (/taskkill\.exe$/.test(file)) {
      if (killFails.includes(Number(args[1]))) throw new Error('failed');
      return { stdout: 'SUCCESS' };
    }
    throw new Error(`unexpected ${file}`);
  };
  const spawn = (file, args, opts) => {
    spawned.push([file, args, opts]);
    const child = new EventEmitter();
    child.unref = () => {};
    if (spawnEvent) setImmediate(() => child.emit(spawnEvent, spawnEvent === 'error' ? new Error('ENOENT') : undefined));
    return child;
  };
  const helper = { async call(cmd, args) { helperCalls.push([cmd, args]); return { ok: true }; } };
  return { sys: createWindowsSystem({ helper, execFile, spawn, ownPid: 999, env, exists, spawnWaitMs: 200 }), helperCalls, run, spawned };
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
  const kills = run.filter((r) => /taskkill\.exe$/.test(r[0])).map((r) => r[1]);
  assert.deepStrictEqual(kills, [['/PID', '100'], ['/PID', '101'], ['/PID', '102']]);
});

test('quit: not open is 0; Buddy, the desktop and this very program are protected', async () => {
  const { sys, run } = make({ windows: OPEN });
  assert.deepStrictEqual(await sys.quit(['spotify']), { closed: 0 });
  assert.deepStrictEqual(await sys.quit(['explorer']), { protected: true });
  assert.deepStrictEqual(await sys.quit(['buddy']), { protected: true });
  assert.deepStrictEqual(await sys.quit(['electron']), { protected: true });
  assert.strictEqual(run.some((r) => /taskkill\.exe$/.test(r[0])), false);
});

test('quit: one window alone is a single object, not a list; a close that failed is not counted', async () => {
  const one = make({ windows: OPEN[1] });
  assert.deepStrictEqual(await one.sys.quit(['notepad']), { closed: 1 });
  const bad = make({ windows: OPEN, killFails: [101] });
  assert.deepStrictEqual(await bad.sys.quit(['notepad']), { closed: 0 });
});

test('the system programs start by their full path under the Windows folder, never by a bare name', async () => {
  const a = make({ reg: { 'HKCU:chrome.exe': 'C:\\c\\chrome.exe' }, windows: OPEN });
  await a.sys.openUrlIn('Google Chrome', 'https://example.com');
  await a.sys.quit(['notepad']);
  assert.deepStrictEqual([...new Set(a.run.map((r) => r[0]))].sort(), [
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Windows\\System32\\reg.exe', 'C:\\Windows\\System32\\taskkill.exe',
  ]);
  const b = make({ windows: OPEN, env: { windir: 'D:\\WINNT' } });
  await b.sys.quit(['notepad']);
  assert.ok(b.run.every((r) => r[0].startsWith('D:\\WINNT\\System32\\')));
});

test('quit: a short name never closes a different program that only starts with it (note is not Notepad++)', async () => {
  const list = [
    { id: 201, name: 'notepad', product: 'Microsoft® Windows® Operating System', desc: 'Notepad' },
    { id: 202, name: 'notepad++', product: 'Notepad++', desc: 'Notepad++ : a free source code editor' },
    { id: 203, name: 'chrome', product: 'Google Chrome', desc: 'Google Chrome' },
    { id: 204, name: 'chrome', product: 'Google Chrome', desc: 'Google Chrome' },
  ];
  const a = make({ windows: list });
  assert.deepStrictEqual(await a.sys.quit(['notepad']), { closed: 1 });
  assert.deepStrictEqual(a.run.filter((r) => /taskkill/.test(r[0])).map((r) => r[1][1]), ['201'], 'notepad is not notepad++');
  const b = make({ windows: list });
  assert.deepStrictEqual(await b.sys.quit(['notepad++']), { closed: 1 });
  assert.deepStrictEqual(b.run.filter((r) => /taskkill/.test(r[0])).map((r) => r[1][1]), ['202']);
  // two programs begin with it and neither is it: ask which, close nothing
  const c = make({ windows: list });
  assert.deepStrictEqual(await c.sys.quit(['note']), { ambiguous: ['notepad', 'notepad++'] });
  assert.strictEqual(c.run.some((r) => /taskkill/.test(r[0])), false);
  // a single program that begins with it is that program; all of its windows go
  assert.deepStrictEqual(await make({ windows: list }).sys.quit(['chr']), { closed: 0 }, 'three letters are too short to be a prefix');
  const d = make({ windows: list });
  assert.deepStrictEqual(await d.sys.quit(['chrom']), { closed: 2 });
  assert.deepStrictEqual(d.run.filter((r) => /taskkill/.test(r[0])).map((r) => r[1][1]), ['203', '204']);
});

test('quit: the Office and browser names people use are the programs\' own (Word is WINWORD, Edge is msedge)', async () => {
  const list = [
    { id: 301, name: 'WINWORD', product: 'Microsoft Office', desc: 'Microsoft Word' },
    { id: 302, name: 'EXCEL', product: 'Microsoft Office', desc: 'Microsoft Excel' },
    { id: 303, name: 'POWERPNT', product: 'Microsoft Office', desc: 'Microsoft PowerPoint' },
    { id: 304, name: 'OUTLOOK', product: 'Microsoft Office', desc: 'Microsoft Outlook' },
    { id: 305, name: 'msedge', product: 'Microsoft Edge', desc: 'Microsoft Edge' },
    { id: 306, name: 'chrome', product: 'Google Chrome', desc: 'Google Chrome' },
    { id: 307, name: 'Code', product: 'Visual Studio Code', desc: 'Visual Studio Code' },
  ];
  for (const [names, pid] of [[['word', 'Word'], 301], [['excel', 'Excel'], 302], [['powerpoint', 'PowerPoint'], 303], [['outlook'], 304], [['edge', 'Microsoft Edge'], 305], [['chrome', 'Google Chrome'], 306], [['vs code', 'Visual Studio Code'], 307]]) {
    const s = make({ windows: list });
    assert.deepStrictEqual(await s.sys.quit(names), { closed: 1 }, names.join());
    assert.deepStrictEqual(s.run.filter((r) => /taskkill/.test(r[0])).map((r) => r[1][1]), [String(pid)], names.join());
  }
});

test('openUrlIn: a path with %ProgramFiles% is expanded, and a program that is not there is not started', async () => {
  const a = make({ reg: { 'HKLM:chrome.exe': '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe' } });
  assert.deepStrictEqual(await a.sys.openUrlIn('Google Chrome', 'https://example.com'), { ok: true });
  assert.strictEqual(a.spawned[0][0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  const gone = make({ reg: { 'HKCU:chrome.exe': 'C:\\old\\chrome.exe' }, exists: () => false });
  assert.deepStrictEqual(await gone.sys.openUrlIn('Google Chrome', 'https://example.com'), { ok: false });
  assert.deepStrictEqual(gone.spawned, []);
  // the first entry is gone, the second is there
  const second = make({ reg: { 'HKCU:chrome.exe': 'C:\\old\\chrome.exe', 'HKLM:chrome.exe': 'C:\\new\\chrome.exe' }, exists: (p) => p.startsWith('C:\\new') });
  assert.deepStrictEqual(await second.sys.openUrlIn('Google Chrome', 'https://example.com'), { ok: true });
  assert.strictEqual(second.spawned[0][0], 'C:\\new\\chrome.exe');
});

test('openUrlIn: it says ok only once the program has started; a spawn error is not ok (the default browser takes it)', async () => {
  const bad = make({ reg: { 'HKCU:chrome.exe': 'C:\\c\\chrome.exe' }, spawnEvent: 'error' });
  assert.deepStrictEqual(await bad.sys.openUrlIn('Google Chrome', 'https://example.com'), { ok: false });
  const silent = make({ reg: { 'HKCU:chrome.exe': 'C:\\c\\chrome.exe' }, spawnEvent: null });
  assert.deepStrictEqual(await silent.sys.openUrlIn('Google Chrome', 'https://example.com'), { ok: true }, 'no news in a moment: it is running');
});
