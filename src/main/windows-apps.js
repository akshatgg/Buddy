'use strict';

/**
 * The apps on this PC, for "open Notepad": the Start menu's apps, classic programs and Store apps alike, as the helper's
 * `apps` lists them ({ name, id }, src/native/windows/Launch.cs), and opening one through the helper's `openApp`.
 * The same answers as apps.js on the Mac: find(name) -> { kind: 'one', app } or a line to say, and open(path) -> '' when
 * it opened, else the reason. `app.path` is the helper's id of the app, which openApp takes.
 *
 * The list is kept for 10 minutes and read in the background (the shell takes a second or more), so find() answers at
 * once with what is known; it is warmed at start and whenever a new helper starts.
 */

const { pickChat } = require('../../shared/message-pick');
const { appLine } = require('../../shared/pick-lines');

const KEEP_MS = 10 * 60_000;
// What people call a Windows app, when it is not its Start menu name. Matched whole, case and accents ignored, and used
// only when the app is in the list.
const WINDOWS_ALIASES = {
  chrome: 'Google Chrome', 'google chrome': 'Google Chrome', edge: 'Microsoft Edge', 'vs code': 'Visual Studio Code',
  vscode: 'Visual Studio Code', code: 'Visual Studio Code', explorer: 'File Explorer', 'file explorer': 'File Explorer',
  files: 'File Explorer', 'file manager': 'File Explorer', 'system settings': 'Settings', 'task manager': 'Task Manager',
  terminal: 'Terminal', 'command prompt': 'Command Prompt', cmd: 'Command Prompt', calc: 'Calculator',
};
// Not apps to open: the person's own uninstallers, Buddy itself, and the shell's helper entries.
const NOT_APPS = /^(uninstall\b|buddy$|buddy\b.*\bsetup\b)/i;

const plain = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\s+/g, ' ').trim().replace(/ app$/, '');

function createWindowsApps({ helper, now = Date.now, keepMs = KEEP_MS }) {
  let apps = [];
  let at = -Infinity;
  let loading = null;

  /** Reads the list from the helper. One read at a time; a failure keeps what is known. */
  function load() {
    if (loading) return loading;
    loading = helper.call('apps')
      .then((r) => {
        const seen = new Set();
        apps = (Array.isArray(r?.apps) ? r.apps : [])
          .filter((a) => a && typeof a.name === 'string' && typeof a.id === 'string' && a.name.trim() && !NOT_APPS.test(a.name.trim()))
          .map((a) => ({ name: a.name.trim(), path: a.id }))
          .filter((a) => !seen.has(a.path) && seen.add(a.path));
        at = now();
      })
      .catch(() => { at = now() - keepMs + 30_000; }) // not read: asked again in 30 s
      .finally(() => { loading = null; });
    return loading;
  }

  /** What is known now; the list is read again in the background when it is old. */
  function list() {
    if (now() - at >= keepMs) load();
    return apps;
  }

  function find(asked) {
    const all = list();
    const names = all.map((a) => a.name);
    const key = plain(asked);
    const alias = Object.hasOwn(WINDOWS_ALIASES, key) ? WINDOWS_ALIASES[key] : null;
    const pick = alias && names.includes(alias) ? { kind: 'one', name: alias } : pickChat(asked, names);
    if (pick.kind !== 'one') return { kind: pick.kind, line: appLine(asked, pick, 'PC') };
    return { kind: 'one', app: all.find((a) => a.name === pick.name) };
  }

  return {
    list,
    find,
    /** Reads the list now (at start, and for a test); resolves when it is known. */
    warm: load,
    /** '' when it opened, else a reason. */
    async open(id) {
      try {
        await helper.call('openApp', { id });
        return '';
      } catch (err) {
        return err?.message || 'failed';
      }
    },
  };
}

module.exports = { createWindowsApps, WINDOWS_ALIASES };
