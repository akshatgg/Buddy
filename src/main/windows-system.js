'use strict';

/**
 * What instant commands do to this PC that the Mac does with AppleScript: the volume and the music keys (the helper's
 * `volume` and `media`), closing an app by its name, and a link in one named browser. The helper has the first two; the
 * other two are done here, with a PowerShell look at the windows that are open, `taskkill` without force (a polite
 * WM_CLOSE: an app with unsaved work asks, as it does for its own close button), and the browser's own program from
 * Windows' "App Paths" registry entry started with the link as its one argument. Nothing here runs a shell with
 * words from the person: the names are cleaned and passed as arguments.
 */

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

/** A name to compare: lower case, letters and digits only, no ".exe". */
const norm = (s) => String(s || '').toLowerCase().replace(/\.exe$/, '').replace(/[^\p{L}\p{N}]/gu, '');

function createWindowsSystem({ helper, execFile, spawn, ownPid = process.pid }) {
  const regPath = (hive, exe) => `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`;

  /** The browser program's full path from App Paths (this person's entry first, then the PC's), or null. */
  async function browserPath(exe) {
    for (const hive of ['HKCU', 'HKLM']) {
      try {
        const { stdout } = await execFile('reg.exe', ['query', regPath(hive, exe), '/ve'], { timeout: 5000, windowsHide: true });
        const line = String(stdout).split(/\r?\n/).find((l) => /REG_(EXPAND_)?SZ/.test(l));
        const found = line && line.replace(/^.*?REG_(?:EXPAND_)?SZ\s+/, '').trim().replace(/^"|"$/g, '');
        if (found && /\.exe$/i.test(found)) return found;
      } catch { /* not in this hive */ }
    }
    return null;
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
      try {
        const child = spawn(file, [url], { detached: true, stdio: 'ignore' });
        child.on?.('error', () => {});
        child.unref?.();
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },

    /**
     * Closes the program whose name, product name or file name is one of `names` ("chrome", "Google Chrome"), as its own
     * close button does. Answers { closed: n } (0: not open), or { protected: true } for Buddy and the desktop itself.
     */
    async quit(names) {
      const wanted = names.map(norm).filter(Boolean);
      if (!wanted.length) return { closed: 0 };
      const { stdout } = await execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOW_LIST], { timeout: 8000, windowsHide: true });
      let parsed;
      try { parsed = JSON.parse(String(stdout).trim() || '[]'); } catch { return { closed: 0 }; }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const says = (p, w) => [p.name, p.product, p.desc].some((x) => norm(x) === w) || (w.length >= 4 && norm(p.name).startsWith(w));
      const hits = list.filter((p) => p && Number.isInteger(p.id) && wanted.some((w) => says(p, w)));
      const blocked = (p) => p.id === ownPid || PROTECTED_PROCESSES.has(norm(p.name));
      const targets = hits.filter((p) => !blocked(p));
      if (!targets.length) return hits.length ? { protected: true } : { closed: 0 };
      let closed = 0;
      for (const p of targets) {
        try {
          await execFile('taskkill.exe', ['/PID', String(p.id)], { timeout: 5000, windowsHide: true });
          closed += 1;
        } catch { /* it did not close: counted not */ }
      }
      return { closed };
    },
  };
}

module.exports = { createWindowsSystem, BROWSER_EXES };
