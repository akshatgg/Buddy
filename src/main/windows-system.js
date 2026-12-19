'use strict';

/**
 * What instant commands do to this PC that the Mac does with AppleScript: the volume and the music keys (the helper's
 * `volume` and `media`), closing an app by its name, and a link in one named browser. The helper has the first two; the
 * other two are done here, with a PowerShell look at the windows that are open, `taskkill` without force (a polite
 * WM_CLOSE: an app with unsaved work asks, as it does for its own close button), and the browser's own program from
 * Windows' "App Paths" registry entry started with the link as its one argument. Nothing here runs a shell with
 * words from the person: the names are cleaned and passed as arguments.
 */

const fs = require('node:fs');
const { powershellExe, taskkillExe, regExe } = require('./windows-paths');

const BROWSER_EXES = {
  'Google Chrome': 'chrome.exe', Chrome: 'chrome.exe', Firefox: 'firefox.exe', 'Microsoft Edge': 'msedge.exe', Edge: 'msedge.exe',
  'Brave Browser': 'brave.exe', Brave: 'brave.exe', Opera: 'opera.exe', Vivaldi: 'vivaldi.exe',
};
const PROTECTED_PROCESSES = new Set(['buddy', 'explorer', 'electron', 'applicationframehost', 'systemsettings', 'textinputhost', 'shellexperiencehost', 'searchhost', 'startmenuexperiencehost']);
const WINDOW_LIST = [
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
  "$ErrorActionPreference='SilentlyContinue';",
  'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {',
  "$p=$_; $prod=''; $desc='';",
  'try { $v=$p.MainModule.FileVersionInfo; $prod=$v.ProductName; $desc=$v.FileDescription } catch {};',
  '[pscustomobject]@{ id=$p.Id; name=$p.ProcessName; product=$prod; desc=$desc }',
  '} | ConvertTo-Json -Compress',
].join(' ');

/** A name to compare: lower case, letters, digits, + and # only (Notepad++ is not Notepad), no ".exe". */
const norm = (s) => String(s || '').toLowerCase().replace(/\.exe$/, '').replace(/[^\p{L}\p{N}+#]/gu, '');
// What people call a program, and the program's own name (its process name, normalised): the Office programs are not called
// by their names, and "Edge" is msedge.
const PROGRAM_NAMES = {
  word: ['winword'], microsoftword: ['winword'], excel: ['excel'], microsoftexcel: ['excel'], powerpoint: ['powerpnt'], microsoftpowerpoint: ['powerpnt'],
  outlook: ['outlook', 'olk'], microsoftoutlook: ['outlook', 'olk'], onenote: ['onenote'], microsoftonenote: ['onenote'],
  edge: ['msedge'], microsoftedge: ['msedge'], chrome: ['chrome'], googlechrome: ['chrome'], vscode: ['code'], visualstudiocode: ['code'],
  teams: ['ms-teams', 'msteams', 'teams'], microsoftteams: ['ms-teams', 'msteams', 'teams'],
};
const MIN_PREFIX = 4; // a name that only begins another program's name must be at least this long

/** %VAR% in a registry path, from the environment (REG_EXPAND_SZ); a name that is not known is left as it is. */
const expand = (text, env) => String(text).replace(/%([^%]+)%/g, (m, name) => {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : m;
});

function createWindowsSystem({
  helper, execFile, spawn, ownPid = process.pid, env = process.env, exists = fs.existsSync, spawnWaitMs = 1500,
}) {
  const regPath = (hive, exe) => `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`;

  /** The browser program's full path from App Paths (this person's entry first, then the PC's): one that is really there, or null. */
  async function browserPath(exe) {
    for (const hive of ['HKCU', 'HKLM']) {
      try {
        const { stdout } = await execFile(regExe(env), ['query', regPath(hive, exe), '/ve'], { timeout: 5000, windowsHide: true });
        const line = String(stdout).split(/\r?\n/).find((l) => /REG_(EXPAND_)?SZ/.test(l));
        const found = line && expand(line.replace(/^.*?REG_(?:EXPAND_)?SZ\s+/, '').trim().replace(/^"|"$/g, ''), env);
        if (found && /\.exe$/i.test(found) && exists(found)) return found;
      } catch { /* not in this hive */ }
    }
    return null;
  }

  /** Starts a program and waits to hear that it started (or failed to): true when it is running, or gave no news in a moment. */
  function started(file, args) {
    return new Promise((resolve) => {
      let child;
      try { child = spawn(file, args, { detached: true, stdio: 'ignore' }); } catch { resolve(false); return; }
      let timer = null;
      const end = (value) => { clearTimeout(timer); resolve(value); };
      child.once?.('spawn', () => end(true));
      child.once?.('error', () => end(false));
      timer = setTimeout(() => end(true), spawnWaitMs);
      child.unref?.();
    });
  }

  return {
    /** `change`: up, down, mute, unmute or set (with `level` 0-100): the helper's. */
    volume: (change, level) => helper.call('volume', level === undefined ? { change } : { change, level }),
    /** `change`: play, pause, next or previous: the helper's media keys (play and pause are one key on Windows). */
    media: (change) => helper.call('media', { change }),

    /**
     * The link in the named browser ("Google Chrome", "Microsoft Edge"...). Answers { ok: true }, or { ok: false } when
     * the browser is not known or not installed, so that the default browser can take it. Only web links.
     */
    async openUrlIn(browser, url) {
      const exe = Object.hasOwn(BROWSER_EXES, browser) ? BROWSER_EXES[browser] : null;
      let scheme;
      try { scheme = new URL(url).protocol; } catch { return { ok: false }; }
      if (!exe || (scheme !== 'https:' && scheme !== 'http:')) return { ok: false };
      const file = await browserPath(exe);
      if (!file) return { ok: false };
      return { ok: await started(file, [url]) };
    },

    /**
     * Closes the program whose name, product name, description or file name is one of `names` ("chrome", "Google Chrome";
     * "word" is WINWORD), as its own close button does, with all its windows. Never one that only begins with the name
     * unless it is the only program that does. Answers { closed: n } (0: not open), { protected: true } for Buddy and the
     * desktop itself, or { ambiguous: [process names] } when more than one program begins with the name: nothing is closed.
     */
    async quit(names) {
      const asked = names.map(norm).filter(Boolean);
      if (!asked.length) return { closed: 0 };
      const wanted = [...new Set(asked.flatMap((n) => [n, ...(Object.hasOwn(PROGRAM_NAMES, n) ? PROGRAM_NAMES[n] : [])]))];
      const { stdout } = await execFile(powershellExe(env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOW_LIST], { timeout: 8000, windowsHide: true });
      let parsed;
      try { parsed = JSON.parse(String(stdout).trim() || '[]'); } catch { return { closed: 0 }; }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const open = list.filter((p) => p && Number.isInteger(p.id));
      let hits = open.filter((p) => [p.name, p.product, p.desc].some((x) => wanted.includes(norm(x))));
      if (!hits.length) {
        // Only a name that begins the program's name, and only when that is one program (all its windows) and not several.
        const begins = open.filter((p) => asked.some((w) => w.length >= MIN_PREFIX && norm(p.name).startsWith(w)));
        const programs = [...new Set(begins.map((p) => norm(p.name)))];
        if (programs.length > 1) return { ambiguous: [...new Set(begins.map((p) => p.name))] };
        hits = begins;
      }
      const blocked = (p) => p.id === ownPid || PROTECTED_PROCESSES.has(norm(p.name));
      const targets = hits.filter((p) => !blocked(p));
      if (!targets.length) return hits.length ? { protected: true } : { closed: 0 };
      let closed = 0;
      for (const p of targets) {
        try {
          await execFile(taskkillExe(env), ['/PID', String(p.id)], { timeout: 5000, windowsHide: true });
          closed += 1;
        } catch { /* it did not close: counted not */ }
      }
      return { closed };
    },
  };
}

module.exports = { createWindowsSystem, BROWSER_EXES };
