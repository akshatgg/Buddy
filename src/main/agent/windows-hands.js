'use strict';

/**
 * The agent's hands and eyes on a Windows PC (spec 2026-12-18 §5.4): the helper's tree, acts and screenshot
 * (src/native/windows), and the rest in Node: PowerShell commands, files, links and apps. It is mac-hands.js with
 * Windows' differences: the helper names the elements with the Mac's roles (so the tree reads the same), paths are
 * Windows paths that the safety core sees as POSIX-style ones (`canonical`, shared/agent/platform-rules.js
 * windowsPathView), `run` is PowerShell, files go to the Recycle Bin, keys use Ctrl where a Mac says Cmd, and an app that
 * runs as administrator or the secure desktop (UAC, the lock screen) ends the job with a line, since neither can be
 * driven. It never decides risk (shared/agent/safety.js does, before every act, with platform 'windows'). Nothing it
 * reads is logged.
 */

const path = require('node:path');
const fsp = require('node:fs/promises');
const { BuddyError } = require('../../../shared/errors');
const { formatScreen } = require('../../../shared/agent/prompt');
const { WINDOWS_PASSWORD_EXES, isPasswordApp, riskOf, KEY_NAMES, KEY_MODIFIERS } = require('../../../shared/agent/safety');
const { windowsPathView } = require('../../../shared/agent/platform-rules');
const { toElement, lastLine, STEP_NOTES: MAC_NOTES } = require('./mac-hands');
const { powershellExe, taskkillExe } = require('../windows-paths');

const win = path.win32;
const MAX_NODES = 600;
const SHOT_EDGE = 1280;
const RUN_TIMEOUT_MS = 30_000;
const RUN_OUTPUT = 2000;
const RUN_BUFFER = 64 * 1024;
const READ_MAX = 8000;
const LIST_MAX = 100;
const OPEN_WAIT_MS = 6000;
// Waiting for the screen, not the clock: the same numbers as the Mac (mac-hands.js).
const SETTLE_MS = 400;
const SETTLE_TIMEOUT_MS = 1500;
const OPEN_SETTLE_MS = 4000;
const SETTLE_QUIET_MS = 150;
const SETTLE_AFTER = { click: SETTLE_TIMEOUT_MS, click_at: SETTLE_TIMEOUT_MS, keys: SETTLE_TIMEOUT_MS, pick: SETTLE_TIMEOUT_MS, toggle: SETTLE_TIMEOUT_MS, drag: SETTLE_TIMEOUT_MS, scroll: SETTLE_MS };
const FRONT_WAIT_MS = 500;
const ZOOM_EDGE = 1024;
const ZOOM_KEEP_MS = 30_000;
const DRAIN_MS = 100;
const FIND_DEPTH = 6;
const FIND_HITS = 30;
const FIND_MS = 5000;
// Ends the job at once, in the helper's words: an app that runs as administrator (Windows will not let a normal program
// drive it) and the secure desktop (UAC, the lock screen).
const STOP_LINES = {
  elevated: "This app runs as administrator, so I can't control it.",
  secure_desktop: 'Windows is asking for permission. Answer it yourself, then ask me again.',
};
const STOPPERS = Object.keys(STOP_LINES);
const STEP_NOTES = { ...MAC_NOTES };
// What a PowerShell command gets to know of this PC. Not Buddy's own environment (it may hold keys).
const SHELL_ENV = ['SystemRoot', 'SystemDrive', 'windir', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'COMPUTERNAME', 'ComSpec', 'PSModulePath', 'OS',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'LANG'];

// The Settings page of each name open_settings takes (spec §5.6): ms-settings:<this>.
const WINDOWS_SETTINGS_PAGES = {
  appearance: 'colors', wifi: 'network-wifi', bluetooth: 'bluetooth', sound: 'sound', display: 'display', notifications: 'notifications',
  privacy: 'privacy', battery: 'batterysaver', network: 'network-status', focus: 'quiethours', keyboard: 'keyboard', general: '',
  desktop: 'personalization-background', update: 'windowsupdate', apps: 'appsfeatures', mouse: 'mousetouchpad', power: 'powersleep',
  date: 'dateandtime', language: 'regionlanguage',
};
const URL_SCHEMES = ['http:', 'https:', 'mailto:'];
const MODIFIER_WORDS = { cmd: 'ctrl', command: 'ctrl', control: 'ctrl', ctrl: 'ctrl', option: 'alt', opt: 'alt', alt: 'alt', shift: 'shift', fn: 'fn' };

/**
 * A Mac combo as Windows presses it: Cmd is Ctrl, Option is Alt, and Cmd+[ / Cmd+] (back and forward) are Alt+Left and
 * Alt+Right. A name it does not know is left as it is for the key check to refuse.
 */
function winCombo(combo) {
  const parts = String(combo || '').toLowerCase().split('+').map((x) => x.trim());
  const key = parts.at(-1);
  const mods = parts.slice(0, -1).map((m) => (Object.hasOwn(MODIFIER_WORDS, m) ? MODIFIER_WORDS[m] : m));
  const cmdOnly = parts.slice(0, -1).length === 1 && ['cmd', 'command'].includes(parts[0]);
  if (cmdOnly && key === '[') return 'alt+left';
  if (cmdOnly && key === ']') return 'alt+right';
  return [...mods, key].join('+');
}

const centre = (f) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
const failed = (code, note) => ({ ok: false, code, note });
const isUnc = (s) => /^[\\/]{2}[^\\/]/.test(s);
const isDrive = (s) => /^[a-zA-Z]:([\\/]|$)/.test(s);

function createWindowsHands({
  helper, apps, shell, fsp: files = fsp, spawn, home, runTimeoutMs = RUN_TIMEOUT_MS, env = process.env,
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), now = Date.now,
}) {
  let map = null; // the last screenshot's { origin, pointsPerPixel }: click_at, drag and zoom work in its pixels
  let zoomed = null; // a picture taken by `zoom`, served to the next screenshot look: { shot, at }

  const homePath = win.normalize(home);
  const relative = (s) => !win.isAbsolute(s) && s !== '~' && !/^~[\\/]/.test(s);
  /** A path as the AI wrote it: ~ is home; a relative one is in the home folder, or in `from`'s folder when given. */
  const resolvePath = (p, from = null) => {
    const s = String(p || '').trim();
    if (s === '~') return homePath;
    if (/^~[\\/]/.test(s)) return win.join(homePath, s.slice(2));
    if (isUnc(s) || isDrive(s)) return win.normalize(s);
    if (win.isAbsolute(s)) return win.join(win.parse(homePath).root, s); // "\Users\a": on the home drive
    return from ? win.join(win.dirname(resolvePath(from)), s) : win.join(homePath, s);
  };

  /** The disk path with every link followed, also a dangling one (its target, even if missing); a missing tail is kept. */
  async function deepReal(q, hops = 0) {
    if (isUnc(q)) return q; // a share is reached over the network (and Windows sends the PC's sign-in to it): never looked at before a yes
    try { return await files.realpath(q); } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return q;
      let link = null;
      try { if ((await files.lstat(q)).isSymbolicLink()) link = await files.readlink(q); } catch { /* not a link */ }
      if (link !== null) {
        if (hops > 20) return q;
        return deepReal(win.resolve(win.dirname(q), link), hops + 1);
      }
      const up = win.dirname(q);
      if (up === q) return q;
      return win.join(await deepReal(up, hops + 1), win.basename(q));
    }
  }

  /** `real` is where the step acts; `view` is the same place as the safety core should see it (windowsPathView: "~/x", "/c/Windows/x", "//srv/share"). */
  async function realOf(p, from = null) {
    const given = resolvePath(p, from);
    if (isUnc(given)) return { real: given, view: windowsPathView(given, homePath) }; // the view only: the safety core asks about it
    const real = await deepReal(given);
    const realHome = await deepReal(homePath);
    return { real, view: windowsPathView(real, realHome) };
  }

  const FILE_KEYS = ['path', 'to'];
  async function resolveFiles(action) {
    const view = { ...action };
    const real = { ...action };
    if (action.type === 'keys') view.combo = winCombo(action.combo); // the safety core judges the key Windows will press
    if (action.type !== 'files' && action.type !== 'open_file') return { view, real };
    for (const key of FILE_KEYS) {
      if (typeof action[key] !== 'string') continue;
      const r = await realOf(action[key].trim(), key === 'to' && action.op === 'rename' ? action.path : null);
      view[key] = r.view;
      real[key] = r.real;
    }
    return { view, real };
  }

  /** The action as act will judge it: file paths resolved and in the POSIX-style view, keys as Windows presses them. The loop calls riskOf on this. */
  async function canonical(action) {
    return (await resolveFiles(action)).view;
  }

  /** The context shared/agent/safety.js's riskOf reads, from the last look: app, window title, dialog, line, target. */
  async function riskContext(action, observation, { risky = false } = {}) {
    const focusedId = (action.type === 'keys' || ((action.type === 'type' || action.type === 'set_value') && !action.id)) ? observation.focused : null;
    const el = action.id ? (observation.elements || []).find((e) => e.id === action.id)
      : (action.type === 'click_at' ? await elementAt(action.x, action.y, observation)
        : (focusedId ? (observation.elements || []).find((e) => e.id === focusedId) : null));
    const target = el ? { role: el.role, subrole: el.subrole || '', name: el.name || '', description: el.description || '' } : null;
    let overwrites = false;
    if (action.type === 'files' && ['copy', 'move', 'rename', 'write'].includes(action.op)) {
      const dest = action.op === 'write' ? action.path : action.to;
      overwrites = Boolean(dest) && await exists(dest, { from: action.op === 'rename' ? action.path : null });
    }
    return {
      platform: 'windows',
      app: observation.app, title: observation.window?.title || '', target, dialog: observation.dialog || '',
      line: observation.line || '', secure: observation.secureFocused === true, exists: overwrites, risky: risky === true,
    };
  }

  const stopper = (err) => new BuddyError(err.code, STOP_LINES[err.code]);

  async function target() {
    return helper.lastApp || helper.call('frontmost');
  }

  const appOf = (app) => ({ name: app?.name || '', id: String(app?.bundleId || '').toLowerCase(), pid: app?.pid || 0 });

  async function observe({ screenshot = false, full = false } = {}) {
    const app = await target();
    const base = { app: appOf(app), window: { title: '' }, focused: null, secureFocused: false, elements: [], treeQuality: 'none', dialog: '' };
    if (!app?.pid || isPasswordApp(base.app)) return base;
    let tree;
    try {
      tree = await helper.call('axTree', { pid: app.pid, maxNodes: MAX_NODES });
    } catch (err) {
      if (STOPPERS.includes(err.code)) throw stopper(err);
      tree = { gen: 0, title: '', nodes: [], focused: null, secureFocused: false };
    }
    const elements = tree.nodes.map((n) => toElement(n, tree.focused));
    const named = elements.filter((e) => e.name).length;
    const dialogAt = elements.findIndex((e) => e.role === 'sheet' || e.role === 'dialog');
    const observation = {
      ...base,
      gen: tree.gen,
      window: { title: tree.title || '' },
      focused: tree.focused || null,
      secureFocused: tree.secureFocused === true,
      elements,
      treeQuality: named >= 5 ? 'good' : named > 0 ? 'poor' : 'none',
      truncated: tree.truncated === true,
      line: lastLine(elements.find((e) => e.id === tree.focused)),
      dialog: dialogAt >= 0 ? elements.slice(dialogAt, dialogAt + 12).map((e) => e.name).filter(Boolean).join(' ').slice(0, 300) : '',
    };
    if (screenshot && !observation.secureFocused) {
      const zoom = zoomed;
      zoomed = null;
      const shot = !full && zoom && now() - zoom.at < ZOOM_KEEP_MS
        ? zoom.shot
        : await helper.call('screenshotScreen', { pid: app.pid, maxEdge: SHOT_EDGE, excludeExes: [...WINDOWS_PASSWORD_EXES] });
      observation.screen = { image: shot.image, width: shot.width, height: shot.height, origin: shot.origin, pointsPerPixel: shot.pointsPerPixel };
      map = { origin: shot.origin, pointsPerPixel: shot.pointsPerPixel };
    } else if (screenshot) zoomed = null;
    return observation;
  }

  // Points are physical pixels of the whole desktop: the picture's pixel (x, y) is origin + (x, y) * pointsPerPixel.
  const toPoints = (x, y) => ({ x: map.origin.x + x * map.pointsPerPixel, y: map.origin.y + y * map.pointsPerPixel });

  async function elementAt(x, y, observation) {
    if (!map) return null;
    const p = toPoints(x, y);
    const under = (observation.elements || []).filter((e) => e.frame && p.x >= e.frame.x && p.x < e.frame.x + e.frame.width && p.y >= e.frame.y && p.y < e.frame.y + e.frame.height);
    under.sort((a, b) => a.frame.width * a.frame.height - b.frame.width * b.frame.height);
    return under[0] || null;
  }

  /** Waits for the screen to change and go quiet. A helper that cannot settle never fails the step. */
  async function settle(pid, timeoutMs) {
    if (!pid) return {};
    try {
      const r = await helper.call('settle', { pid, timeoutMs, quietMs: SETTLE_QUIET_MS });
      const out = {};
      if (Array.isArray(r?.signals) && r.signals.length && typeof r.changed === 'boolean') out.changed = r.changed;
      if (Number.isFinite(r?.ms)) out.ms = r.ms;
      return out;
    } catch (err) {
      if (STOPPERS.includes(err?.code)) throw stopper(err);
      return {};
    }
  }

  async function frontAfterOpen(before, fallback) {
    const until = now() + FRONT_WAIT_MS;
    while (helper.lastApp?.pid === before && now() < until) await sleep(100);
    return helper.lastApp?.pid || fallback;
  }

  /** Until the app in front is not the one `before` (or is the one called `name`), for a moment. */
  async function waitForApp(name, before) {
    const until = now() + OPEN_WAIT_MS;
    const wanted = String(name || '').toLowerCase();
    while (now() < until) {
      const front = helper.lastApp;
      if (front && ((before !== undefined && front.pid !== before) || (wanted && String(front.name || '').toLowerCase().includes(wanted)))) return;
      await sleep(200);
    }
  }

  /** Kills a PowerShell and everything it started (no process groups on Windows). */
  function killTree(child) {
    if (!child?.pid) return;
    try {
      const k = spawn(taskkillExe(env), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k?.on?.('error', () => {});
    } catch { try { child.kill(); } catch { /* gone */ } }
  }

  /**
   * Runs one PowerShell command in the home folder, never as administrator (nothing here asks Windows to elevate). The
   * job's `signal` and the timeout end the whole tree; it resolves on exit plus a short drain.
   */
  function runCommand(command, signal) {
    return new Promise((resolve) => {
      let out = '';
      let done = false;
      let child = null;
      let exited = false;
      let timer = null;
      let drain = null;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(drain);
        signal?.removeEventListener('abort', onAbort);
        if (!exited) killTree(child);
        resolve(result);
      };
      const onAbort = () => finish(failed('stopped', 'Stopped.'));
      if (signal?.aborted) { resolve(failed('stopped', 'Stopped.')); return; }
      const childEnv = {};
      for (const name of SHELL_ENV) if (env[name] !== undefined) childEnv[name] = env[name];
      try {
        child = spawn(powershellExe(env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], {
          cwd: home, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) { resolve(failed('run_failed', err.message)); return; }
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => finish(failed('timeout', 'It took too long, so I stopped it.')), runTimeoutMs);
      const take = (d) => { if (out.length < RUN_BUFFER) out += d; };
      child.stdout.on('data', take);
      child.stderr.on('data', take);
      child.on('error', (err) => finish(failed('run_failed', err.message)));
      const text = () => out.slice(-RUN_OUTPUT);
      const result = (code) => (code === 0
        ? { ok: true, note: 'done', output: text() }
        : { ok: false, code: 'exit', note: `exit code ${code}`, output: text() });
      child.on('exit', (code) => { exited = true; drain = setTimeout(() => finish(result(code)), DRAIN_MS); });
      child.on('close', (code) => finish(result(code)));
    });
  }

  async function exists(p, { from = null } = {}) {
    const s = String(p || '').trim();
    const at = resolvePath(s, from && relative(s) ? from : null);
    if (isUnc(at)) return false; // not looked for: a share may only be reached after the person said yes
    try { await files.lstat(at); return true; } catch { return false; }
  }

  /** A bounded search in Node (depth 6, 30 hits, 5 s), never a shell: names that hold the query, links not followed. */
  async function findFiles(root, query) {
    const wanted = query.toLowerCase();
    const hits = [];
    const until = now() + FIND_MS;
    async function walk(dir, depth) {
      if (hits.length >= FIND_HITS || now() > until) return;
      let entries;
      try { entries = await files.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (hits.length >= FIND_HITS || now() > until) return;
        if (entry.name.startsWith('.')) continue;
        const full = win.join(dir, entry.name);
        if (entry.name.toLowerCase().includes(wanted)) hits.push(full);
        if (depth < FIND_DEPTH && entry.isDirectory() && !entry.isSymbolicLink()) await walk(full, depth + 1);
      }
    }
    await walk(root, 0);
    return hits;
  }

  async function moveFile(from, to) {
    try { await files.rename(from, to); } catch (err) {
      if (err?.code !== 'EXDEV') throw err;
      await files.cp(from, to, { recursive: true }); // another drive: copy, then remove
      await files.rm(from, { recursive: true, force: true });
    }
  }

  async function filesAct(a) {
    const p = resolvePath(a.path);
    const to = a.to ? resolvePath(a.to, a.op === 'rename' ? a.path : null) : null;
    switch (a.op) {
      case 'list': {
        const names = (await files.readdir(p)).filter((n) => !n.startsWith('.') && n.toLowerCase() !== 'desktop.ini').sort();
        return { ok: true, note: `${names.length} items`, output: names.slice(0, LIST_MAX).join('\n') };
      }
      case 'find': {
        const query = String(a.text || win.basename(p));
        if (query.startsWith('-')) return failed('bad_query', 'That search word is not allowed.');
        const found = await findFiles(p, query);
        return { ok: true, note: 'found', output: found.join('\n').slice(-RUN_OUTPUT) };
      }
      case 'read': {
        const stat = await files.stat(p);
        if (stat.size > 1024 * 1024) return failed('too_big', 'That file is too big to read.');
        const text = await files.readFile(p, 'utf8');
        if (text.includes('\u0000')) return failed('binary', 'That is not a text file.');
        return { ok: true, note: `${text.length} characters`, output: text.slice(0, READ_MAX) };
      }
      case 'new_folder': await files.mkdir(p, { recursive: true }); return { ok: true };
      case 'copy': await files.cp(p, to, { recursive: true }); return { ok: true };
      case 'move':
      case 'rename': await moveFile(p, to); return { ok: true };
      case 'write': {
        const flag = (await files.lstat(p).then(() => true, () => false)) ? 'w' : 'wx'; // 'wx' for a new file: a link made since the check never creates a file elsewhere
        await files.writeFile(p, a.text || '', { flag });
        return { ok: true };
      }
      case 'trash': await shell.trashItem(p); return { ok: true }; // the Recycle Bin
      default: return failed('bad_op', `Unknown file op ${a.op}.`);
    }
  }

  async function doAct(a, o, signal) {
    const pid = o.app?.pid;
    const find = (id) => (o.elements || []).find((e) => e.id === id);
    const ax = (id, op, value) => helper.call('axAct', value === undefined ? { pid, gen: o.gen, id, op } : { pid, gen: o.gen, id, op, value });
    switch (a.type) {
      case 'open_app': {
        const found = apps.find(a.name);
        if (found.kind !== 'one') return failed('no_app', found.line);
        const before = helper.lastApp?.pid;
        const problem = await apps.open(found.app.path);
        if (problem) return failed('open_failed', `I couldn't open ${found.app.name}.`);
        await waitForApp(found.app.name, before);
        return { ok: true, note: `opened ${found.app.name}` };
      }
      case 'open_url': {
        let scheme;
        try { scheme = new URL(a.url).protocol; } catch { return failed('bad_url', 'That is not a link.'); }
        if (!URL_SCHEMES.includes(scheme)) return failed('bad_url', 'I only open web and mail links.');
        const before = helper.lastApp?.pid;
        await shell.openExternal(a.url);
        return { ok: true, ...(await settle(await frontAfterOpen(before, pid), OPEN_SETTLE_MS)) };
      }
      case 'open_file': {
        const p = resolvePath(a.path);
        if (!isUnc(p) && !(await exists(p))) return failed('no_file', `There is no ${a.path}.`); // a share was asked about; opening it is the yes
        const before = helper.lastApp?.pid;
        const problem = await shell.openPath(p);
        return problem ? failed('open_failed', problem) : { ok: true, ...(await settle(await frontAfterOpen(before, pid), OPEN_SETTLE_MS)) };
      }
      case 'open_settings': {
        if (!Object.hasOwn(WINDOWS_SETTINGS_PAGES, a.page)) return failed('no_page', `Pages: ${Object.keys(WINDOWS_SETTINGS_PAGES).join(', ')}.`);
        const before = helper.lastApp?.pid;
        await shell.openExternal(`ms-settings:${WINDOWS_SETTINGS_PAGES[a.page]}`);
        await waitForApp('Settings', before);
        return { ok: true };
      }
      case 'keys': {
        const combo = winCombo(a.combo);
        const parts = combo.split('+');
        if (!KEY_NAMES.includes(parts.at(-1)) || !parts.slice(0, -1).every((m) => KEY_MODIFIERS.includes(m)) || parts.includes('fn')) return failed('bad_key', 'I do not know that key.');
        await helper.call('keys', { pid, combo }); return { ok: true };
      }
      case 'type': {
        // Through UI Automation where it can, read back by the helper; never sent twice (`not_inserted` is the step's failure).
        const r = await helper.call('insertText', a.id ? { pid, text: a.text, gen: o.gen, id: a.id } : { pid, text: a.text });
        return r?.verified === true ? { ok: true } : { ok: true, note: 'typed, not confirmed' };
      }
      case 'run': return runCommand(a.command, signal);
      case 'files': return filesAct(a);
      case 'click': await ax(a.id, 'press'); return { ok: true };
      case 'set_value': await ax(a.id, 'setValue', a.text); return { ok: true };
      case 'toggle': await ax(a.id, 'toggle', a.on); return { ok: true };
      case 'pick': await ax(a.id, 'pick', a.option); return { ok: true };
      case 'focus': await ax(a.id, 'focus'); return { ok: true };
      case 'scroll': {
        const frame = (a.id && find(a.id)?.frame) || (o.elements || [])[0]?.frame;
        if (!frame) return failed('no_frame', 'I could not find where to scroll.');
        await helper.call('scroll', { ...centre(frame), dir: a.dir });
        return { ok: true };
      }
      case 'click_at': {
        if (!map) return failed('no_screenshot', 'Needs a screenshot first.');
        const plain = a.right !== true && !a.double;
        await helper.call('click', { ...toPoints(a.x, a.y), right: a.right === true, count: a.double ? 2 : 1, ...(plain && pid ? { pid } : {}) });
        return { ok: true };
      }
      case 'zoom': {
        if (!map) return failed('no_screenshot', 'Needs a screenshot first.');
        const at = toPoints(a.x, a.y);
        const shot = await helper.call('screenshotRegion', {
          x: at.x, y: at.y, w: a.w * map.pointsPerPixel, h: a.h * map.pointsPerPixel, maxEdge: ZOOM_EDGE, pid, excludeExes: [...WINDOWS_PASSWORD_EXES],
        });
        zoomed = { shot, at: now() };
        return { ok: true };
      }
      case 'drag':
        if (!map) return failed('no_screenshot', 'Needs a screenshot first.');
        await helper.call('drag', { from: toPoints(a.from.x, a.from.y), to: toPoints(a.to.x, a.to.y) });
        return { ok: true };
      default:
        return failed('bad_action', `The PC cannot do ${a.type}.`);
    }
  }

  /** As mac-hands' act: it works out its own risk and goes on only when safe or an "ask" whose question is `approved`; a "never" is always refused. */
  async function act(action, observation, { signal, approved = null, risky = false } = {}) {
    if (isPasswordApp(observation.app)) return failed('password_app', "I don't touch password apps.");
    try {
      const { view, real } = await resolveFiles(action);
      const r = riskOf(view, await riskContext(real, observation, { risky }));
      if (r.risk === 'never') return failed('refused', `I won't do that: ${r.reason}.`);
      if (r.risk === 'ask' && (typeof approved !== 'string' || approved !== r.question)) {
        return { ok: false, code: 'needs_approval', note: `I need a yes first: ${r.question}`, question: r.question };
      }
      const result = await doAct(real, observation, signal);
      if (!result.ok || !SETTLE_AFTER[action.type]) return result;
      return { ...result, ...(await settle(observation.app?.pid, SETTLE_AFTER[action.type])) };
    } catch (err) {
      if (STOPPERS.includes(err?.code)) throw stopper(err);
      if (err instanceof BuddyError) return failed(err.code, err.message || STEP_NOTES[err.code] || 'It did not work.');
      if (STEP_NOTES[err?.code]) return failed(err.code, STEP_NOTES[err.code]);
      return failed(err?.code || 'failed', err?.code === 'ENOENT' ? 'That file or folder is not there.' : 'It did not work.');
    }
  }

  /** Eyes: the whole screen without Buddy, and the front window's text. Never in a password app or box. */
  async function look() {
    const o = await observe({ screenshot: true, full: true });
    if (isPasswordApp(o.app)) throw new BuddyError('capture_failed', "I don't look at password apps.");
    if (!o.screen) throw new BuddyError('capture_failed', "I can't look while a password box is in use.");
    return { image: o.screen.image, screenText: formatScreen(o, READ_MAX) };
  }

  return { look, observe, act, exists, elementAt, canonical, riskContext, platform: 'windows' };
}

module.exports = { createWindowsHands, winCombo, WINDOWS_SETTINGS_PAGES, STOP_LINES };
