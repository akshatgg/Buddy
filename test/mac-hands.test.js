'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createMacHands } = require('../src/main/agent/mac-hands');
const { BuddyError } = require('../shared/errors');

const TEXTEDIT = { pid: 42, bundleId: 'com.apple.TextEdit', name: 'TextEdit' };
const TREE = {
  gen: 7, title: 'Untitled', focused: 'e3', secureFocused: false,
  nodes: [
    { id: 'e1', role: 'AXWindow', subrole: 'AXStandardWindow', name: 'Untitled', depth: 0, frame: { x: 100, y: 50, width: 800, height: 600 } },
    { id: 'e2', role: 'AXButton', subrole: '', name: 'Bold', depth: 1, frame: { x: 110, y: 60, width: 20, height: 20 } },
    { id: 'e3', role: 'AXTextArea', subrole: '', name: '', value: 'Hello', depth: 1, frame: { x: 100, y: 100, width: 800, height: 500 } },
    { id: 'e4', role: 'AXCheckBox', subrole: 'AXSwitch', name: 'Wrap', value: '1', depth: 1, disabled: true },
    { id: 'e5', role: 'AXTextField', subrole: 'AXSecureTextField', name: 'Password', secure: true, depth: 1 },
  ],
};

const SETTLED = { changed: true, ms: 120, signals: ['ax', 'pixels'] };
function fakeHelper({ tree = TREE, last = TEXTEDIT, fail = {}, settle = SETTLED, insert = { via: 'ax', verified: true } } = {}) {
  const calls = [];
  return {
    calls,
    lastApp: last,
    async call(cmd, args) {
      calls.push([cmd, args]);
      if (fail[cmd]) throw fail[cmd];
      if (cmd === 'axTree') return tree;
      if (cmd === 'frontmost') return last;
      if (cmd === 'settle') return settle;
      if (cmd === 'insertText') return insert;
      if (cmd === 'screenshotScreen') return { image: 'IMG', width: 1280, height: 800, origin: { x: 0, y: 0 }, pointsPerPixel: 1.125 };
      if (cmd === 'screenshotRegion') return { image: 'ZOOM', width: 800, height: 500, origin: { x: args.x, y: args.y }, pointsPerPixel: args.w / 800 };
      return { ok: true };
    },
  };
}

const Q = 'YES'; // in a test: "the person said yes to whatever act asks"
function yesTo(h) {
  const act = h.act;
  return { ...h, async act(action, o, opts = {}) {
    if (opts.approved !== Q) return act(action, o, opts);
    const first = await act(action, o, { ...opts, approved: null });
    return first.code === 'needs_approval' ? act(action, o, { ...opts, approved: first.question }) : first;
  } };
}

function hands(over = {}) {
  const helper = over.helper || fakeHelper();
  const opened = [];
  const shell = {
    openExternal: async (u) => { opened.push(['url', u]); },
    openPath: async (p) => { opened.push(['path', p]); return ''; },
    trashItem: async (p) => { opened.push(['trash', p]); },
  };
  const apps = { find: (name) => (name === 'TextEdit' ? { kind: 'one', app: { name: 'TextEdit', path: '/System/Applications/TextEdit.app' } } : { kind: 'none', line: `I couldn't find ${name} on this Mac.` }), open: async (p) => { opened.push(['app', p]); return ''; } };
  let t = 0;
  const now = () => { t += 1000; return t; }; // waits for an app to come to the front end in a few fake seconds
  const h = createMacHands({ helper, apps, shell, spawn, home: over.home || os.tmpdir(), sleep: async () => {}, now, ...over });
  return { h: yesTo(h), helper, opened };
}

test('observe: the app, the window, short roles, states, a password field without its value', async () => {
  const { h } = hands();
  const o = await h.observe({ screenshot: false });
  assert.deepStrictEqual(o.app, { name: 'TextEdit', id: 'com.apple.TextEdit', pid: 42 });
  assert.deepStrictEqual(o.window, { title: 'Untitled' });
  assert.strictEqual(o.focused, 'e3');
  assert.deepStrictEqual(o.elements.map((e) => [e.id, e.role, e.name, e.value, e.state]), [
    ['e1', 'window', 'Untitled', undefined, ''],
    ['e2', 'button', 'Bold', undefined, ''],
    ['e3', 'textarea', '', 'Hello', 'focused'],
    ['e4', 'switch', 'Wrap', undefined, 'on disabled'],
    ['e5', 'password-field', 'Password', undefined, ''],
  ]);
  assert.strictEqual(o.treeQuality, 'poor');
  assert.strictEqual(o.screen, undefined);
});

test('observe with a screenshot; none while a password field has the focus', async () => {
  const { h } = hands();
  const o = await h.observe({ screenshot: true });
  assert.deepStrictEqual(o.screen, { image: 'IMG', width: 1280, height: 800, origin: { x: 0, y: 0 }, pointsPerPixel: 1.125 });
  const secret = hands({ helper: fakeHelper({ tree: { ...TREE, secureFocused: true } }) });
  assert.strictEqual((await secret.h.observe({ screenshot: true })).screen, undefined);
});

test('observe without Accessibility throws; an app that does not answer gives an empty tree', async () => {
  const noAx = hands({ helper: fakeHelper({ fail: { axTree: new BuddyError('no_accessibility', 'x') } }) });
  await assert.rejects(noAx.h.observe({}), { code: 'no_accessibility' });
  const slow = hands({ helper: fakeHelper({ fail: { axTree: new BuddyError('timeout', 'x') } }) });
  const o = await slow.h.observe({});
  assert.deepStrictEqual([o.elements, o.treeQuality], [[], 'none']);
});

test('element acts go to axAct with the tree\'s gen; type into an element focuses it first', async () => {
  const { h, helper } = hands();
  const o = await h.observe({});
  await h.act({ type: 'click', id: 'e2' }, o);
  await h.act({ type: 'toggle', id: 'e4', on: false }, o);
  await h.act({ type: 'pick', id: 'e2', option: 'Dark' }, o);
  await h.act({ type: 'set_value', id: 'e3', text: 'Hi' }, o);
  await h.act({ type: 'type', text: 'abc', id: 'e3' }, o);
  assert.deepStrictEqual(helper.calls.filter((c) => c[0] !== 'axTree' && c[0] !== 'settle').map((c) => [c[0], c[1]]), [
    ['axAct', { pid: 42, gen: 7, id: 'e2', op: 'press' }],
    ['axAct', { pid: 42, gen: 7, id: 'e4', op: 'toggle', value: false }],
    ['axAct', { pid: 42, gen: 7, id: 'e2', op: 'pick', value: 'Dark' }],
    ['axAct', { pid: 42, gen: 7, id: 'e3', op: 'setValue', value: 'Hi' }],
    ['insertText', { pid: 42, text: 'abc', gen: 7, id: 'e3' }],
  ]);
});

test('click_at maps screenshot pixels to screen points; elementAt finds the smallest element there', async () => {
  const { h, helper } = hands();
  const o = await h.observe({ screenshot: true });
  await h.act({ type: 'click_at', x: 100, y: 60, double: true }, o);
  assert.deepStrictEqual(helper.calls.find((c) => c[0] === 'click'), ['click', { x: 112.5, y: 67.5, right: false, count: 2 }]);
  assert.strictEqual((await h.elementAt(100, 60, o)).id, 'e2');
  assert.strictEqual((await h.elementAt(1000, 700, o)), null);
});

test('scroll at an element\'s centre, or the window\'s; keys and menu go to the front app', async () => {
  const { h, helper } = hands();
  const o = await h.observe({});
  await h.act({ type: 'scroll', dir: 'down', id: 'e3' }, o);
  await h.act({ type: 'scroll', dir: 'up' }, o);
  await h.act({ type: 'keys', combo: 'cmd+t' }, o);
  await h.act({ type: 'menu', path: ['Format', 'Font'] }, o);
  assert.deepStrictEqual(helper.calls.filter((c) => c[0] !== 'axTree' && c[0] !== 'settle'), [
    ['scroll', { x: 500, y: 350, dir: 'down' }], ['scroll', { x: 500, y: 350, dir: 'up' }],
    ['keys', { pid: 42, combo: 'cmd+t' }], ['menu', { pid: 42, path: ['Format', 'Font'] }],
  ]);
});

test('helper errors come back as a failed step, but missing permissions stop the job', async () => {
  const stale = hands({ helper: fakeHelper({ fail: { axAct: new BuddyError('stale_id', 'That is not on the screen any more. Look again.') } }) });
  const o = await stale.h.observe({});
  assert.deepStrictEqual(await stale.h.act({ type: 'click', id: 'e2' }, o), { ok: false, code: 'stale_id', note: 'That is not on the screen any more. Look again.' });
  const noAx = hands({ helper: fakeHelper({ fail: { keys: new BuddyError('no_accessibility', 'x') } }) });
  await assert.rejects(noAx.h.act({ type: 'keys', combo: 'esc' }, o), { code: 'no_accessibility' });
});

test('open_app, open_url, open_file and open_settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hands-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const { h, opened } = hands({ home: dir });
  const o = await h.observe({});
  assert.deepStrictEqual(await h.act({ type: 'open_app', name: 'TextEdit' }, o), { ok: true, note: 'opened TextEdit' });
  assert.deepStrictEqual(await h.act({ type: 'open_app', name: 'Photoshop' }, o), { ok: false, code: 'no_app', note: "I couldn't find Photoshop on this Mac." });
  await h.act({ type: 'open_url', url: 'https://youtube.com' }, o);
  assert.strictEqual((await h.act({ type: 'open_file', path: '~/a.txt' }, o)).ok, true);
  assert.strictEqual((await h.act({ type: 'open_file', path: '~/nope.txt' }, o)).ok, false);
  await h.act({ type: 'open_settings', page: 'appearance' }, o);
  assert.match((await h.act({ type: 'open_settings', page: 'warp' }, o)).note, /appearance/);
  assert.deepStrictEqual(opened, [
    ['app', '/System/Applications/TextEdit.app'], ['url', 'https://youtube.com'], ['path', path.join(fs.realpathSync(dir), 'a.txt')],
    ['url', 'x-apple.systempreferences:com.apple.Appearance-Settings.extension'],
  ]);
});

test('files: list, find by name, read, new folder, copy, move, write a new file, trash through the system', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hands-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  const { h, opened } = hands({ home: dir });
  const o = await h.observe({});
  assert.deepStrictEqual(await h.act({ type: 'files', op: 'list', path: '~' }, o), { ok: true, note: '1 items', output: 'a.txt' });
  assert.strictEqual((await h.act({ type: 'files', op: 'read', path: '~/a.txt' }, o)).output, 'hello');
  assert.strictEqual((await h.act({ type: 'files', op: 'new_folder', path: '~/Trip' }, o)).ok, true);
  assert.strictEqual((await h.act({ type: 'files', op: 'copy', path: '~/a.txt', to: '~/Trip/a.txt' }, o)).ok, true);
  assert.strictEqual((await h.act({ type: 'files', op: 'move', path: '~/Trip/a.txt', to: '~/Trip/b.txt' }, o)).ok, true);
  assert.strictEqual((await h.act({ type: 'files', op: 'write', path: '~/note.txt', text: 'hi' }, o)).ok, true);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'note.txt'), 'utf8'), 'hi');
  assert.deepStrictEqual((await h.act({ type: 'files', op: 'trash', path: '~/note.txt' }, o)).code, 'needs_approval');
  await h.act({ type: 'files', op: 'trash', path: '~/note.txt' }, o, { approved: Q });
  assert.deepStrictEqual(opened.at(-1), ['trash', path.join(fs.realpathSync(dir), 'note.txt')]);
  assert.strictEqual(await h.exists('~/Trip/b.txt'), true);
  assert.strictEqual(await h.exists('~/Trip/a.txt'), false);
});

test('run: a shell command in the home folder, its output, its exit code', async () => {
  const { h } = hands();
  const o = await h.observe({});
  const ok = await h.act({ type: 'run', command: 'echo hi' }, o);
  assert.deepStrictEqual([ok.ok, ok.output.trim()], [true, 'hi']);
  const bad = await h.act({ type: 'run', command: 'exit 3' }, o, { approved: Q });
  assert.deepStrictEqual([bad.ok, bad.note], [false, 'exit code 3']);
});

test('run: stopping the job kills the command at once', async () => {
  const { h } = hands();
  const o = await h.observe({});
  const job = new AbortController();
  const started = Date.now();
  setTimeout(() => job.abort(), 50);
  const r = await h.act({ type: 'run', command: 'sleep 5' }, o, { signal: job.signal, approved: Q });
  assert.deepStrictEqual([r.ok, r.code], [false, 'stopped']);
  assert.ok(Date.now() - started < 3000, 'did not wait for sleep 5');
});

test('rename: a relative new name stays in the file\'s own folder, and exists() finds it there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hands-'));
  fs.mkdirSync(path.join(dir, 'Trip'));
  fs.writeFileSync(path.join(dir, 'Trip', 'a.txt'), 'x');
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  assert.strictEqual(await h.exists('a.txt', { from: '~/Trip/b.txt' }), true);
  assert.strictEqual((await h.act({ type: 'files', op: 'rename', path: '~/Trip/a.txt', to: 'b.txt' }, o)).ok, true);
  assert.strictEqual(fs.existsSync(path.join(dir, 'Trip', 'b.txt')), true);
  assert.strictEqual(fs.existsSync(path.join(dir, 'b.txt')), false, 'not moved to the home folder');
  assert.strictEqual(await h.exists('b.txt', { from: '~/Trip/b.txt' }), true);
  assert.strictEqual(await h.exists('b.txt'), false, 'without from, a relative path is in the home folder');
});

test('a search field is a searchfield', async () => {
  const tree = { ...TREE, nodes: [...TREE.nodes, { id: 'e6', role: 'AXTextField', subrole: 'AXSearchField', name: 'Search', depth: 1 }] };
  const { h } = hands({ helper: fakeHelper({ tree }) });
  assert.strictEqual((await h.observe({})).elements.at(-1).role, 'searchfield');
});

test('a password app is never looked at or acted in', async () => {
  const pw = hands({ helper: fakeHelper({ last: { pid: 9, bundleId: 'com.1password.1password', name: '1Password' } }) });
  const o = await pw.h.observe({ screenshot: true });
  assert.deepStrictEqual([o.elements, o.screen], [[], undefined]);
  assert.strictEqual((await pw.h.act({ type: 'keys', combo: 'cmd+c' }, o)).code, 'password_app');
});

test('helper error codes become clear step results', async () => {
  for (const code of ['focus_unknown', 'secure_field', 'stale_id', 'focus_failed', 'press_failed', 'not_inserted', 'not_frontmost']) {
    const x = hands({ helper: fakeHelper({ fail: { insertText: new BuddyError(code, '') } }) });
    const o = await x.h.observe({});
    const r = await x.h.act({ type: 'type', text: 'a' }, o);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, code);
    assert.ok(r.note.length > 10, `note for ${code}`);
  }
});

test('a truncated tree is flagged', async () => {
  const { h } = hands({ helper: fakeHelper({ tree: { ...TREE, truncated: true } }) });
  assert.strictEqual((await h.observe({})).truncated, true);
});

test('observe: the focused line, subrole, and description stands in for an empty name', async () => {
  const tree = { ...TREE, nodes: [
    { id: 'e1', role: 'AXWindow', subrole: '', name: 'T', depth: 0 },
    { id: 'e3', role: 'AXTextArea', subrole: '', name: '', value: 'one\nls -la\n\n', depth: 1 },
    { id: 'e7', role: 'AXButton', subrole: '', name: '', description: 'Send', depth: 1, frame: { x: 0, y: 0, width: 10, height: 10 } },
  ] };
  const { h } = hands({ helper: fakeHelper({ tree }) });
  const o = await h.observe({});
  assert.strictEqual(o.line, 'ls -la');
  assert.strictEqual(o.elements[2].name, 'Send');
  const ctx = await h.riskContext({ type: 'click', id: 'e7' }, o);
  assert.deepStrictEqual([ctx.target.name, ctx.target.role, ctx.title, ctx.line, ctx.app.name], ['Send', 'button', 'Untitled', 'ls -la', 'TextEdit']);
});

test('canonical: symlinks and disk names are resolved; relative paths are left for the core to ask about', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hands-'));
  fs.mkdirSync(path.join(dir, 'real'));
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'));
  fs.symlinkSync('/etc', path.join(dir, 'etc'));
  const { h } = hands({ home: dir });
  assert.strictEqual((await h.canonical({ type: 'files', op: 'write', path: '~/link/x.txt', text: 'a' })).path, '~/real/x.txt');
  assert.strictEqual((await h.canonical({ type: 'files', op: 'write', path: '~/etc/hosts', text: 'a' })).path, '/private/etc/hosts');
  assert.strictEqual((await h.canonical({ type: 'files', op: 'rename', path: '~/a', to: 'b.txt' })).to, '~/b.txt');
  assert.strictEqual((await h.canonical({ type: 'click', id: 'e1' })).id, 'e1');
});

test('keys with an unknown key or modifier name are refused', async () => {
  const { h, helper } = hands();
  const o = await h.observe({});
  for (const combo of ['cmd+banana', 'meta+t', 'cmd+', '']) {
    assert.strictEqual((await h.act({ type: 'keys', combo }, o, { approved: Q })).code, 'bad_key', combo);
  }
  assert.strictEqual(helper.calls.some((c) => c[0] === 'keys'), false);
  assert.strictEqual((await h.act({ type: 'keys', combo: 'shift+cmd+4' }, o)).ok, true);
});

const real = (p) => fs.realpathSync(p);
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hands-'));

test('files find: no shell, the query is one argument, output cut to 30 lines', async () => {
  const dir = tmpHome();
  const seen = [];
  const rec = (file, args, opts) => { seen.push([file, args, opts]); return spawn(file, args, opts); };
  const { h } = hands({ home: dir, spawn: rec });
  const o = await h.observe({});
  const evil = `x"; touch ${path.join(dir, 'pwned')} #`;
  const r = await h.act({ type: 'files', op: 'find', path: '~', text: evil }, o);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(seen[0].slice(0, 2), ['mdfind', ['-onlyin', real(dir), '-name', evil]]);
  assert.ok(!seen[0][2].shell);
  assert.strictEqual(fs.existsSync(path.join(dir, 'pwned')), false);
});

test('act uses the real path it checked: a link inside home is followed to its target', async () => {
  const dir = tmpHome();
  fs.mkdirSync(path.join(dir, 'real'));
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'));
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  assert.strictEqual((await h.act({ type: 'files', op: 'write', path: '~/link/x.txt', text: 'a' }, o)).ok, true);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'real', 'x.txt'), 'utf8'), 'a');
});

test('a link to a system folder or a secret file is refused or needs a yes, and nothing is written', async () => {
  const dir = tmpHome();
  fs.symlinkSync('/etc', path.join(dir, 'etc'));
  fs.mkdirSync(path.join(dir, '.ssh'));
  fs.writeFileSync(path.join(dir, '.ssh', 'id_rsa'), 'KEY');
  fs.symlinkSync(path.join(dir, '.ssh', 'id_rsa'), path.join(dir, 'innocent.txt'));
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  assert.strictEqual((await h.act({ type: 'files', op: 'write', path: '~/etc/hosts', text: 'a' }, o)).code, 'needs_approval');
  const sec = await h.act({ type: 'files', op: 'read', path: '~/innocent.txt' }, o, { approved: Q });
  assert.deepStrictEqual([sec.ok, sec.code], [false, 'refused']);
  assert.strictEqual(sec.output, undefined);
});

test('a relative path is resolved before the check (a relative rename to a secret name is refused)', async () => {
  const dir = tmpHome();
  fs.mkdirSync(path.join(dir, '.ssh'));
  fs.writeFileSync(path.join(dir, '.ssh', 'a'), 'x');
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  const r = await h.act({ type: 'files', op: 'rename', path: '~/.ssh/a', to: 'id_rsa' }, o, { approved: Q });
  assert.deepStrictEqual([r.ok, r.code], [false, 'refused']);
});

test('a dangling link is followed to its missing target, and a write cannot go through it', async () => {
  const dir = tmpHome();
  const outside = path.join(real(os.tmpdir()), `outside-${process.pid}-${Date.now()}`);
  fs.symlinkSync(outside, path.join(dir, 'dangle'));
  const { h } = hands({ home: dir });
  const c = await h.canonical({ type: 'files', op: 'write', path: '~/dangle', text: 'a' });
  assert.notStrictEqual(c.path, '~/dangle');
  assert.strictEqual(await h.exists('~/dangle'), true);
  const o = await h.observe({});
  const r = await h.act({ type: 'files', op: 'write', path: '~/dangle', text: 'a' }, o, { approved: Q });
  // the target is in the temp folder (not a system folder), checked as such; it is written there, not anywhere unchecked
  assert.strictEqual(r.ok, true);
  assert.strictEqual(fs.existsSync(outside), true);
  fs.rmSync(outside);
});

test('act refuses a never step, and an ask step without approved', async () => {
  const dir = tmpHome();
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  assert.strictEqual((await h.act({ type: 'run', command: 'sudo ls' }, o, { approved: Q })).code, 'refused');
  assert.strictEqual((await h.act({ type: 'run', command: 'touch x' }, o)).code, 'needs_approval');
  assert.strictEqual((await h.act({ type: 'run', command: 'touch x' }, o, { approved: Q })).ok, true);
  assert.strictEqual(fs.existsSync(path.join(dir, 'x')), true);
});

test('open_url only opens web links', async () => {
  const { h, opened } = hands();
  const o = await h.observe({});
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'zoommtg://x']) {
    assert.strictEqual((await h.act({ type: 'open_url', url }, o, { approved: Q })).ok, false, url);
  }
  assert.deepStrictEqual(opened, []);
});

test('run: the whole process group is killed on stop, and the env is cut down', async () => {
  const dir = tmpHome();
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  const job = new AbortController();
  setTimeout(() => job.abort(), 300);
  const pidFile = path.join(dir, 'pid');
  const r = await h.act({ type: 'run', command: 'sleep 30 & echo $! > pid; wait' }, o, { signal: job.signal, approved: Q });
  assert.strictEqual(r.code, 'stopped');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  const env = await h.act({ type: 'run', command: 'env' }, o, { approved: Q });
  const names = env.output.split('\n').map((l) => l.split('=')[0]).filter(Boolean);
  assert.ok(names.every((n) => ['PATH', 'HOME', 'LANG', 'TERM', 'USER', 'PWD', 'SHLVL', '_', 'OLDPWD', 'LC_CTYPE', 'LOGNAME'].includes(n)), names.join(','));
  assert.ok(!names.includes('HOME') || env.output.includes(`HOME=${dir}`));
});

test('run: a background grandchild holding the pipe does not hang, and a long command times out with code timeout', async () => {
  const { h } = hands({ runTimeoutMs: 300 });
  const o = await h.observe({});
  const t0 = Date.now();
  const bg = await h.act({ type: 'run', command: 'sleep 20 & echo hi' }, o, { approved: Q });
  assert.strictEqual(bg.output.trim(), 'hi');
  assert.ok(Date.now() - t0 < 2000);
  const slow = await h.act({ type: 'run', command: 'sleep 20' }, o, { approved: Q });
  assert.strictEqual(slow.code, 'timeout');
});

test('riskContext sets exists for a write onto an existing file; /tmp files are not system folders', async () => {
  const dir = tmpHome();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  assert.strictEqual((await h.riskContext({ type: 'files', op: 'write', path: '~/a.txt', text: 'y' }, o)).exists, true);
  assert.strictEqual((await h.riskContext({ type: 'files', op: 'write', path: '~/new.txt', text: 'y' }, o)).exists, false);
  const tmpFile = path.join(real(os.tmpdir()), `t-${process.pid}.txt`);
  const w = await h.act({ type: 'files', op: 'write', path: tmpFile, text: 'z' }, o);
  assert.strictEqual(w.ok, true, w.note); // the temp folder is not a system folder
  fs.rmSync(tmpFile, { force: true });
});

test('approval is bound to the question: a different or true approval is not enough', async () => {
  const dir = tmpHome();
  const { h } = hands({ home: dir });
  const o = await h.observe({});
  const a = { type: 'run', command: 'touch x' };
  const first = await h.act(a, o);
  assert.deepStrictEqual([first.code, typeof first.question], ['needs_approval', 'string']);
  for (const approved of [true, 'Run this command: touch y?', '']) {
    assert.strictEqual((await h.act(a, o, { approved })).code, 'needs_approval');
  }
  assert.strictEqual(fs.existsSync(path.join(dir, 'x')), false);
  assert.strictEqual((await h.act(a, o, { approved: first.question })).ok, true);
  // the same approval does not cover another step
  const other = await h.act({ type: 'run', command: 'touch z' }, o, { approved: first.question });
  assert.strictEqual(other.code, 'needs_approval');
});

test('the AI risky flag raises a safe step to an ask', async () => {
  const { h } = hands();
  const o = await h.observe({});
  assert.strictEqual((await h.act({ type: 'click', id: 'e2' }, o)).ok, true);
  assert.strictEqual((await h.act({ type: 'click', id: 'e2' }, o, { risky: true })).code, 'needs_approval');
});

test('canonical gives the resolved view the act judges, relative paths included', async () => {
  const dir = tmpHome();
  const { h } = hands({ home: dir });
  assert.strictEqual((await h.canonical({ type: 'files', op: 'read', path: 'a.txt' })).path, '~/a.txt');
});

test('open_url: mail and call links ask, file/javascript/data/unknown are refused', async () => {
  const { h, opened } = hands();
  const o = await h.observe({});
  const r = await h.act({ type: 'open_url', url: 'tel:123' }, o);
  assert.strictEqual(r.code, 'needs_approval');
  assert.strictEqual((await h.act({ type: 'open_url', url: 'tel:123' }, o, { approved: Q })).ok, true);
  assert.strictEqual((await h.act({ type: 'open_url', url: 'mailto:a@b.c' }, o)).ok, true);
  assert.deepStrictEqual(opened.map((x) => x[1]), ['tel:123', 'mailto:a@b.c']);
});

test('files find: a query starting with a dash is refused', async () => {
  const { h } = hands();
  const o = await h.observe({});
  assert.strictEqual((await h.act({ type: 'files', op: 'find', path: '~', text: '-onlyin' }, o)).code, 'bad_query');
});

test('look: a screenshot and the screen as text', async () => {
  const { h } = hands();
  const seen = await h.look();
  assert.strictEqual(seen.image, 'IMG');
  assert.match(seen.screenText, /^App: TextEdit\nWindow: Untitled/);
  assert.ok(seen.screenText.length <= 8000);
});

test('look: no picture in a password app or with a password box focused', async () => {
  const pw = hands({ helper: fakeHelper({ last: { pid: 9, bundleId: 'com.1password.1password', name: '1Password' } }) });
  await assert.rejects(() => pw.h.look(), { code: 'capture_failed' });
  const box = hands({ helper: fakeHelper({ tree: { ...TREE, secureFocused: true } }) });
  await assert.rejects(() => box.h.look(), { code: 'capture_failed' });
  assert.ok(!box.helper?.calls?.some?.(([c]) => c === 'screenshotScreen'));
});

test('look: without accessibility the picture still comes, with no text; password apps have their own line', async () => {
  const h1 = hands({ helper: fakeHelper({ fail: { axTree: new BuddyError('no_accessibility', 'x') } }) });
  assert.deepStrictEqual(await h1.h.look(), { image: 'IMG', screenText: '' });
  const pw = hands({ helper: fakeHelper({ last: { pid: 9, bundleId: 'com.1password.1password', name: '1Password' } }) });
  await assert.rejects(() => pw.h.look(), { message: "I don't look at password apps." });
  const pw2 = hands({ helper: fakeHelper({ last: { pid: 9, bundleId: 'com.1password.1password', name: '1Password' }, fail: { axTree: new BuddyError('no_accessibility', 'x') } }) });
  await assert.rejects(() => pw2.h.look(), { message: "I don't look at password apps." });
});

test('Enter or Space on a focused "Place your order" button asks (the focused element is the target), through the real riskContext and riskOf', async () => {
  const { riskOf } = require('../shared/agent/safety');
  const tree = { gen: 1, title: 'Checkout', focused: 'e9', secureFocused: false, nodes: [
    { id: 'e1', role: 'AXWindow', subrole: '', name: 'Checkout', depth: 0 },
    { id: 'e2', role: 'AXButton', subrole: '', name: 'Back', depth: 1 },
    { id: 'e9', role: 'AXButton', subrole: '', name: 'Place your order', depth: 1 },
  ] };
  const { h } = hands({ helper: fakeHelper({ tree, last: { pid: 5, bundleId: 'com.apple.Safari', name: 'Safari' } }) });
  const o = await h.observe({});
  for (const combo of ['enter', 'space', 'return']) {
    const action = { type: 'keys', combo };
    const r = riskOf(await h.canonical(action), await h.riskContext(action, o));
    assert.strictEqual(r.risk, 'ask', combo);
    assert.match(r.question, /Place your order/);
  }
  // The same through act: it will not press without the exact question approved.
  const pressed = await h.act({ type: 'keys', combo: 'enter' }, o, {});
  assert.strictEqual(pressed.code, 'needs_approval');
});

test('a focused terminal element makes Enter a command run (terminal found by the focused subrole)', async () => {
  const { riskOf } = require('../shared/agent/safety');
  const tree = { gen: 1, title: 'x', focused: 'e2', secureFocused: false, nodes: [
    { id: 'e1', role: 'AXWindow', subrole: '', name: 'x', depth: 0 },
    { id: 'e2', role: 'AXTextArea', subrole: 'AXTerminalView', name: '', value: 'ls', depth: 1 },
  ] };
  const { h } = hands({ helper: fakeHelper({ tree, last: { pid: 5, bundleId: 'com.example.Unknown', name: 'Weird' } }) });
  const o = await h.observe({});
  const action = { type: 'keys', combo: 'enter' };
  assert.strictEqual(riskOf(await h.canonical(action), await h.riskContext(action, o)).risk, 'ask');
});

test('screenshots leave out Buddy and the password apps (the list goes to the helper)', async () => {
  const { PASSWORD_APPS } = require('../shared/agent/safety');
  const { h, helper } = hands();
  await h.observe({ screenshot: true });
  const shot = helper.calls.find(([cmd]) => cmd === 'screenshotScreen');
  assert.deepStrictEqual(shot[1].excludeBundles, PASSWORD_APPS);
  assert.ok(shot[1].excludeBundles.includes('com.1password.1password'));
});

// ---- the fast agent's hands (spec §6): settle, insertText, AX-first click_at, zoom ----

const callsOf = (helper, ...names) => helper.calls.filter((c) => names.includes(c[0]));

test('type goes through insertText, never typeText; an element is named with its gen; unconfirmed text is still ok', async () => {
  const { h, helper } = hands({ helper: fakeHelper({ insert: { via: 'keys', verified: null } }) });
  const o = await h.observe({});
  assert.deepStrictEqual(await h.act({ type: 'type', text: 'abc' }, o), { ok: true, note: 'typed, not confirmed' });
  const sure = hands();
  assert.deepStrictEqual(await sure.h.act({ type: 'type', text: 'abc', id: 'e3' }, await sure.h.observe({})), { ok: true });
  assert.deepStrictEqual(callsOf(helper, 'insertText', 'typeText'), [['insertText', { pid: 42, text: 'abc' }]]);
  assert.deepStrictEqual(callsOf(sure.helper, 'insertText')[0], ['insertText', { pid: 42, text: 'abc', gen: 7, id: 'e3' }]);
  assert.strictEqual(callsOf(sure.helper, 'settle').length, 0, 'typing does not settle');
});

test('not_inserted is a failed step with its own words and is never tried again', async () => {
  const { h, helper } = hands({ helper: fakeHelper({ fail: { insertText: new BuddyError('not_inserted', "The text didn't go in.") } }) });
  const o = await h.observe({});
  assert.deepStrictEqual(await h.act({ type: 'type', text: 'abc' }, o), { ok: false, code: 'not_inserted', note: "The text didn't go in." });
  assert.strictEqual(callsOf(helper, 'insertText', 'typeText').length, 1);
});

test('settle replaces the fixed pause: 1500 ms after click, click_at, keys, pick, toggle; none for type, set_value, focus', async () => {
  const slept = [];
  const { h, helper } = hands({ sleep: async (ms) => { slept.push(ms); } });
  const o = await h.observe({ screenshot: true });
  for (const a of [{ type: 'click', id: 'e2' }, { type: 'click_at', x: 10, y: 10 }, { type: 'keys', combo: 'cmd+t' },
    { type: 'pick', id: 'e2', option: 'x' }, { type: 'toggle', id: 'e4', on: true }]) {
    const r = await h.act(a, o);
    assert.deepStrictEqual([r.ok, r.changed, r.ms], [true, true, 120], a.type);
  }
  assert.deepStrictEqual(callsOf(helper, 'settle').map((c) => c[1]), Array(5).fill({ pid: 42, timeoutMs: 1500, quietMs: 150 }));
  await h.act({ type: 'set_value', id: 'e3', text: 'x' }, o);
  await h.act({ type: 'focus', id: 'e3' }, o);
  await h.act({ type: 'type', text: 'x' }, o);
  assert.strictEqual(callsOf(helper, 'settle').length, 5);
  assert.deepStrictEqual(slept, [], 'no fixed pause any more');
});

test('settle: changed false is reported; with no signals "changed" means nothing and is left out; a failed settle never fails the step', async () => {
  const quiet = hands({ helper: fakeHelper({ settle: { changed: false, ms: 1500, signals: ['ax'] } }) });
  const o = await quiet.h.observe({});
  assert.deepStrictEqual(await quiet.h.act({ type: 'click', id: 'e2' }, o), { ok: true, changed: false, ms: 1500 });
  const blind = hands({ helper: fakeHelper({ settle: { changed: false, ms: 1500, signals: [] } }) });
  const r = await blind.h.act({ type: 'click', id: 'e2' }, await blind.h.observe({}));
  assert.deepStrictEqual(r, { ok: true, ms: 1500 });
  assert.ok(!('changed' in r));
  const broken = hands({ helper: fakeHelper({ fail: { settle: new BuddyError('failed', 'x') } }) });
  assert.deepStrictEqual(await broken.h.act({ type: 'click', id: 'e2' }, await broken.h.observe({})), { ok: true });
});

test('a failed act does not wait for the screen', async () => {
  const { h, helper } = hands({ helper: fakeHelper({ fail: { axAct: new BuddyError('press_failed', '') } }) });
  const r = await h.act({ type: 'click', id: 'e2' }, await h.observe({}));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(callsOf(helper, 'settle').length, 0);
});

test('open_url and open_file settle up to 4 s on the app that opens them, instead of a fixed wait', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hands-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const slept = [];
  const helper = fakeHelper();
  const { h } = hands({ helper, home: dir, sleep: async (ms) => { slept.push(ms); } });
  const o = await h.observe({});
  const r = await h.act({ type: 'open_url', url: 'https://youtube.com' }, o);
  assert.deepStrictEqual([r.ok, r.changed], [true, true]);
  await h.act({ type: 'open_file', path: '~/a.txt' }, o);
  assert.deepStrictEqual(callsOf(helper, 'settle').map((c) => c[1].timeoutMs), [4000, 4000]);
  assert.ok(!slept.includes(1200), 'no fixed 1.2 s wait');
});

test('stale_id from the helper comes back as stale_id with the helper\'s own words', async () => {
  const words = 'That is not on the screen any more (the button moved). Look again.';
  const { h } = hands({ helper: fakeHelper({ fail: { axAct: new BuddyError('stale_id', words) } }) });
  assert.deepStrictEqual(await h.act({ type: 'click', id: 'e2' }, await h.observe({})), { ok: false, code: 'stale_id', note: words });
});

test('click_at: a plain click carries the pid so the helper tries Accessibility first; right and double clicks stay the mouse', async () => {
  const { h, helper } = hands();
  const o = await h.observe({ screenshot: true });
  await h.act({ type: 'click_at', x: 100, y: 60 }, o);
  await h.act({ type: 'click_at', x: 100, y: 60, right: true }, o);
  await h.act({ type: 'click_at', x: 100, y: 60, double: true }, o);
  assert.deepStrictEqual(callsOf(helper, 'click').map((c) => c[1]), [
    { x: 112.5, y: 67.5, right: false, count: 1, pid: 42 },
    { x: 112.5, y: 67.5, right: true, count: 1 },
    { x: 112.5, y: 67.5, right: false, count: 2 },
  ]);
});

test('zoom: a region of the picture is looked at in full detail, the next screenshot look serves it and the map follows it, then the screen returns', async () => {
  const { h, helper } = hands();
  const o = await h.observe({ screenshot: true });
  assert.deepStrictEqual((await h.act({ type: 'zoom', x: 400, y: 80, w: 400, h: 250 }, o)).ok, true);
  assert.deepStrictEqual(callsOf(helper, 'screenshotRegion')[0][1], {
    x: 450, y: 90, w: 450, h: 281.25, maxEdge: 1024, pid: 42, excludeBundles: require('../shared/agent/safety').PASSWORD_APPS,
  });
  assert.strictEqual(callsOf(helper, 'settle').length, 0);
  const zoomed = await h.observe({ screenshot: true });
  assert.deepStrictEqual(zoomed.screen, { image: 'ZOOM', width: 800, height: 500, origin: { x: 450, y: 90 }, pointsPerPixel: 450 / 800 });
  assert.strictEqual(callsOf(helper, 'screenshotScreen').length, 1, 'no full-screen picture for the zoomed look');
  // click_at now uses the zoom's pixels: (800, 500) is the region's bottom-right corner in points.
  await h.act({ type: 'click_at', x: 400, y: 250 }, zoomed);
  assert.deepStrictEqual(callsOf(helper, 'click')[0][1], { x: 450 + 400 * (450 / 800), y: 90 + 250 * (450 / 800), right: false, count: 1, pid: 42 });
  const back = await h.observe({ screenshot: true });
  assert.deepStrictEqual([back.screen.image, back.screen.width], ['IMG', 1280]);
});

test('zoom needs a picture first; a password app is never zoomed; a look made for the chat is always the whole screen', async () => {
  const { h, helper } = hands();
  const o = await h.observe({});
  assert.strictEqual((await h.act({ type: 'zoom', x: 1, y: 1, w: 5, h: 5 }, o)).code, 'no_screenshot');
  await h.observe({ screenshot: true });
  await h.act({ type: 'zoom', x: 1, y: 1, w: 5, h: 5 }, o);
  assert.strictEqual((await h.look()).image, 'IMG');
  assert.strictEqual(callsOf(helper, 'screenshotRegion').length, 1);
  const pw = hands({ helper: fakeHelper({ last: { pid: 9, bundleId: 'com.1password.1password', name: '1Password' } }) });
  assert.strictEqual((await pw.h.act({ type: 'zoom', x: 1, y: 1, w: 5, h: 5 }, await pw.h.observe({}))).code, 'password_app');
});

test('the screen carries its map and element frames in points, so formatScreen v2 can print each centre', async () => {
  const { formatScreen } = require('../shared/agent/prompt');
  const { h } = hands();
  const o = await h.observe({ screenshot: true });
  const text = formatScreen(o, undefined, { version: 2, coords: 'pixels' });
  assert.match(text, /e2 button "Bold" @/);
  const grid = formatScreen(o, undefined, { version: 2, coords: 'grid' });
  assert.match(grid, /e2 button "Bold" @\d+,\d+/);
});
