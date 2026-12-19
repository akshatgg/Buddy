'use strict';

/**
 * What differs per platform in the safety rules (docs/superpowers/specs/2026-12-18-all-platforms-design.md §4.4): the
 * app lists, link schemes, installer and system folders, settings Buddy never changes, and the PowerShell command rules.
 * safety.js reads `ctx.platform` ('mac' unless a set of hands says 'windows' or 'android') and picks from here. Lists
 * that are a union (password apps, terminals, messaging apps, secret paths, settings never) are one list for every
 * platform: an id only exists on its own. Pure data and pure functions, so the Android app can read the lists from
 * shared.json and port the rest.
 */

const PLATFORM_NAMES = Object.freeze(['mac', 'windows', 'android']);
const platformOf = (platform) => (PLATFORM_NAMES.includes(platform) ? platform : 'mac');

// ---- Apps. Windows ids are the lower-case exe name (what the hands give as `app.id`); Android ids are package names. ----

const PASSWORD_APPS = Object.freeze({
  mac: ['com.dashlane.dashlanephonefinal', 'com.dashlane.Dashlane', 'com.enpass.Enpass', 'io.enpass.Enpass', 'com.callpod.keepermac', 'com.nordpass.macos', 'com.protonpass.pass', 'ch.protonmail.pass', 'com.roboform.roboform', 'com.stickypassword.StickyPassword', 'com.1password.1password', 'com.agilebits.onepassword7', 'com.bitwarden.desktop', 'com.apple.keychainaccess', 'com.apple.Passwords', 'com.lastpass.LastPass', 'org.keepassxc.keepassxc'],
  windows: ['1password.exe', 'bitwarden.exe', 'keepass.exe', 'keepassxc.exe', 'lastpass.exe', 'dashlane.exe', 'enpass.exe', 'nordpass.exe', 'proton pass.exe', 'roboform.exe', 'keeper password manager.exe'],
  android: ['com.x8bit.bitwarden', 'com.agilebits.onepassword', 'com.lastpass.lpandroid', 'com.dashlane', 'keepass2android.keepass2android', 'keepass2android.keepass2android_nonet', 'com.kunzisoft.keepass.free', 'com.kunzisoft.keepass.libre', 'com.nordpass.android.app.password.manager', 'proton.android.pass', 'com.callpod.android_apps.keeper', 'com.siber.roboform'],
});

const TERMINAL_APPS = Object.freeze({
  mac: [
    'com.apple.Terminal', 'com.googlecode.iterm2', 'dev.warp.Warp-Stable', 'dev.warp.Warp', 'com.apple.ScriptEditor2', 'com.mitchellh.ghostty',
    'net.kovidgoyal.kitty', 'com.microsoft.VSCode', 'com.todesktop.230313mzl4w4u92', 'org.alacritty', 'co.zeit.hyper', 'org.tabby',
    'com.github.wez.wezterm', 'com.apple.Automator', 'com.apple.shortcuts',
  ],
  // src/native/windows/Front.cs' terminal programs, lower-cased, with the shells and the editors with a terminal in them.
  windows: [
    'windowsterminal.exe', 'wt.exe', 'openconsole.exe', 'conhost.exe', 'mintty.exe', 'conemu.exe', 'conemu64.exe', 'putty.exe', 'kitty.exe',
    'alacritty.exe', 'wezterm-gui.exe', 'tabby.exe', 'hyper.exe', 'mobaxterm.exe', 'powershell_ise.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe',
    'code.exe', 'cursor.exe',
  ],
  // Termux and the other terminals and shells a phone can have: what is typed there runs as a command.
  android: ['com.termux', 'com.termux.x11', 'jackpal.androidterm', 'com.offsec.nhterm', 'org.connectbot', 'com.sonelli.juicessh', 'com.server.auditor.ssh.client', 'com.googlecode.android_scripting', 'com.android.terminal'],
});

const MESSAGING_APPS = Object.freeze({
  mac: [
    'com.apple.mail', 'com.apple.MobileSMS', 'net.whatsapp.WhatsApp', 'com.tinyspeck.slackmacgap', 'ru.keepcoder.Telegram',
    'com.hnc.Discord', 'com.microsoft.teams2', 'com.microsoft.Outlook', 'org.whispersystems.signal-desktop', 'com.facebook.archon',
    'com.tencent.xinWeChat', 'jp.naver.line.mac', 'com.viber.osx', 'com.skype.skype', 'us.zoom.xos',
  ],
  windows: ['whatsapp.exe', 'telegram.exe', 'slack.exe', 'discord.exe', 'ms-teams.exe', 'outlook.exe', 'olk.exe'],
  android: [
    'com.whatsapp', 'com.whatsapp.w4b', 'org.telegram.messenger', 'com.google.android.apps.messaging', 'com.samsung.android.messaging',
    'com.instagram.android', 'com.facebook.orca', 'com.Slack', 'com.discord', 'com.google.android.gm', 'com.microsoft.office.outlook',
    'com.snapchat.android', 'com.twitter.android', 'com.linkedin.android', 'com.microsoft.teams', 'com.google.android.apps.dynamite',
  ],
});

// Where changing a setting asks (comfort settings stay safe). On Android the system UI holds the quick settings.
const SETTINGS_APPS = Object.freeze({
  mac: ['com.apple.systempreferences', 'com.apple.Settings'],
  windows: ['systemsettings.exe'],
  android: ['com.android.settings', 'com.google.android.permissioncontroller', 'com.android.systemui'],
});

const INSTALL_APPS = Object.freeze({
  mac: ['com.apple.installer', 'com.apple.AppStore'],
  windows: ['winstore.app.exe', 'msiexec.exe', 'appinstaller.exe'],
  android: ['com.android.vending', 'com.google.android.packageinstaller', 'com.android.packageinstaller'],
});

// Android only: in these apps every tap, toggle, pick, long press, swipe, scroll, focus and typed word asks, "it may pay".
const PAY_APPS = Object.freeze({
  mac: [],
  windows: [],
  android: [
    // UPI and wallets
    'com.google.android.apps.nbu.paisa.user', 'com.google.android.apps.nbu.paisa.merchant', 'com.google.android.apps.walletnfcrel', 'net.one97.paytm', 'com.phonepe.app',
    'in.org.npci.upiapp', 'in.amazon.mShop.android.shopping', 'com.amazon.mShop.android.shopping', 'com.mobikwik_new', 'com.freecharge.android', 'com.samsung.android.spay',
    // Indian bank, card and money apps
    'com.sbi.lotusintouch', 'com.sbi.SBIFreedomPlus', 'com.sbi.upi', 'com.snapwork.hdfc', 'com.enstage.wibmo.hdfc', 'com.csam.icici.bank.imobile', 'com.icicibank.pockets',
    'com.axis.mobile', 'com.upi.axisbank', 'com.msf.kbank.mobile', 'com.paytmmoney', 'com.dreamplug.androidapp',
  ],
});

/** The ids of one list for every platform, as a Set for a quick test. */
const union = (lists) => new Set(Object.values(lists).flat());
const ALL_PASSWORD_APPS = union(PASSWORD_APPS);
const ALL_TERMINAL_APPS = union(TERMINAL_APPS);
const ALL_MESSAGING_APPS = union(MESSAGING_APPS);

// ---- Names ----

const WINDOWS_TERMINAL_NAMES = 'windows terminal|windowsterminal|powershell|powershell ise|pwsh|command prompt|cmd|conhost|openconsole|git bash|mintty|conemu|putty|mobaxterm';

// ---- Files and links ----

const INSTALLER_FILES = Object.freeze({
  mac: /\.(pkg|mpkg|dmg|app|command|sh|tool|scpt|terminal|workflow|mobileconfig|prefpane|fileloc|webloc|jar|kext|scptd|inetloc|saver|qlgenerator|plugin|bundle)$/i,
  windows: /\.(exe|msi|msix|msixbundle|appx|appxbundle|appinstaller|bat|cmd|com|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|reg|lnk|url|scr|pif|cpl|msc|inf|jar|iso|img|vhd|vhdx|appref-ms|application|msp|chm|search-ms|library-ms|settingcontent-ms|diagcab|xll|wsc|sct|scf|jnlp)$/i,
  android: /\.(apk|xapk|apks|apkm)$/i,
});

// Where a write asks. Paths are the "view" (lower case, ~ for the home folder): see windowsPathView.
const SYSTEM_DIRS = Object.freeze({
  mac: /^\/(system|library|applications|usr|bin|sbin|etc|private|var|opt)(\/|$)/,
  windows: /^(?:\/[a-z](?:\/(?:windows|program files|program files \(x86\)|programdata)(?:\/|$)|\/?$)|\/\/)/,
  android: /^\/(system|vendor|data|storage\/emulated\/0\/android)(\/|$)/,
});

// Read or write asks; under home. Dot paths ask on every platform.
const HIDDEN_HOME_DIRS = Object.freeze({
  mac: /^~\/library(\/|$)/,
  windows: /^~\/appdata(\/|$)/,
  android: /^~\/library(\/|$)/,
});
// A place that runs code at login: writing there asks.
const LOGIN_DIRS = Object.freeze({
  mac: /^~\/library(\/|$)/,
  windows: /^~\/appdata(\/|$)/,
  android: /^~\/library(\/|$)/,
});

// The windows additions to SECRET_PATHS (one list for all platforms: the others never meet these paths).
const SECRET_PATH_EXTRA = 'appdata\\/(?:local|roaming)\\/microsoft\\/(?:credentials|protect|vault)|ntuser\\.dat|windows\\/system32\\/config\\/(?:sam|system|security)';

const SAFE_SCHEMES = Object.freeze({
  mac: ['http:', 'https:', 'mailto:', 'x-apple.systempreferences:'],
  windows: ['http:', 'https:', 'mailto:', 'ms-settings:'],
  android: ['http:', 'https:', 'mailto:', 'geo:'],
});

// ---- Settings Buddy never changes (a union; a name matched whole words, accents and case ignored) ----

const SETTINGS_NEVER = Object.freeze([
  { words: ' buddy ', why: "I don't change my own permissions" },
  { words: ' firewall ', why: "I don't change the firewall" },
  { words: ' gatekeeper ', why: "I don't change what apps may open" },
  { words: ' anywhere ', why: "I don't change what apps may open" },
  { words: ' windows security ', why: "I don't change Windows Security" },
  { words: ' virus threat ', why: "I don't change Windows Security" },
  { words: ' tamper protection ', why: "I don't change Windows Security" },
  { words: ' user account control ', why: "I don't change what asks for permission" },
  { words: ' install unknown apps ', why: "I don't allow apps from unknown sources" },
  { words: ' unknown sources ', why: "I don't allow apps from unknown sources" },
  { words: ' play protect ', why: "I don't change Play Protect" },
  { words: ' usb debugging ', why: "I don't turn on USB debugging" },
]);

// ---- Keys (Windows) ----

/** A key combo's rule on Windows: 'never' (Ctrl+Alt+Delete, Task Manager) or 'ask' (Alt+F4 closes a window), else null. */
function windowsKeyRule(combo) {
  const keys = String(combo).toLowerCase().split('+').map((p) => p.trim()).sort().join('+');
  if (['alt+ctrl+delete', 'alt+control+delete'].includes(keys)) return { risk: 'never', reason: "I don't press Ctrl+Alt+Delete" };
  if (['ctrl+escape+shift', 'control+escape+shift', 'ctrl+esc+shift', 'control+esc+shift'].includes(keys)) return { risk: 'never', reason: "I don't open Task Manager" };
  if (keys === 'alt+f4') return { risk: 'ask', reason: 'it closes a window', question: 'Close this window?' };
  return null;
}

// ---- Windows paths: the "view" riskOf reads (spec §4.4) ----

/** The segments of a forward-slash path with "." and ".." resolved (a ".." above the top is dropped). */
function resolveSegments(path) {
  const out = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop(); else out.push(seg);
  }
  return out;
}

/**
 * A Windows path as the safety rules read it, with forward slashes: the user folder is "~" (and a path under it "~/a/b",
 * case kept); any other drive path is "/<drive letter, lower case>/rest" ("C:\Windows\x" is "/c/Windows/x"); a UNC path
 * "\\srv\share\x" is "//srv/share/x", which is outside home. "~", "~/x" and relative paths are left for the hands.
 */
function windowsPathView(path, home) {
  const raw = String(path ?? '').trim().replace(/\\/g, '/');
  if (raw.startsWith('//')) return `//${resolveSegments(raw.slice(2)).join('/')}`;
  const drive = /^([a-zA-Z]):(?:\/(.*))?$/.exec(raw);
  if (!drive) return raw;
  const letter = drive[1].toLowerCase();
  const segs = resolveSegments(drive[2] || '');
  const homeDrive = /^([a-zA-Z]):(?:\/(.*))?$/.exec(String(home ?? '').replace(/\\/g, '/'));
  if (homeDrive && homeDrive[1].toLowerCase() === letter) {
    const homeSegs = resolveSegments(homeDrive[2] || '');
    if (homeSegs.length && homeSegs.every((s, i) => segs[i] !== undefined && segs[i].toLowerCase() === s.toLowerCase())) {
      const rest = segs.slice(homeSegs.length);
      return rest.length ? `~/${rest.join('/')}` : '~';
    }
  }
  return segs.length ? `/${letter}/${segs.join('/')}` : `/${letter}`;
}

// ---- UWP apps behind ApplicationFrameHost ----

/**
 * Windows runs most Store apps inside one host program (applicationframehost.exe), so a rule that goes by the program
 * (Settings, the Store, the installer) cannot see them. The window's title, or the app's name, says which it is. Answers
 * the program that really is that app, or null for any other app.
 */
function uwpHostId(title, name) {
  for (const text of [title, name]) {
    const t = String(text || '').trim();
    if (/^(windows )?settings\b/i.test(t) || /^windows security\b/i.test(t) || /^windows (update|defender)\b/i.test(t)) return 'systemsettings.exe';
    if (/^(microsoft )?store$/i.test(t) || /^microsoft store\b/i.test(t)) return 'winstore.app.exe';
    if (/^app installer\b/i.test(t)) return 'appinstaller.exe';
  }
  return null;
}

// Text that starts a program that can run anything: typed into any field and followed by Enter, it is a command line.
const COMMAND_START = /^\s*(?:powershell|pwsh|cmd|wscript|cscript|mshta|rundll32|regsvr32)(?:\.exe)?(?=\s|$)/i;

// ---- PowerShell commands (platform 'windows') ----

const PS_NEVER = Object.freeze([
  /\bformat-volume\b/i, /\bclear-disk\b/i, /\binitialize-disk\b/i, /\bremove-partition\b/i, /\bdiskpart\b/i, /(^|[\s;|&])format\s+[a-z]:/i,
  /\bbcdedit\b/i, /\bcipher\s+\/w\b/i, /\bvssadmin\s+delete\b/i, /\bwbadmin\s+delete\b/i,
  /\bset-executionpolicy\b[^\n]*\b(unrestricted|bypass)\b/i, /(^|\s)-(encodedcommand|enc|ec)\b/i, /\bstart-process\b[^\n]*-verb\s+runas\b/i,
  /\brunas\b/i, /\breg(\.exe)?\s+delete\s+["']?hklm\b/i, /\bremove-item\b[^\n]*\bhklm:/i, /\bset-mppreference\b[^\n]*-disable\w*/i,
  /\badd-mppreference\b[^\n]*-exclusion\w*/i, /\bnetsh\b[^\n]*\badvfirewall\b[^\n]*\bset\b[^\n]*\bstate\s+off\b/i,
  /\bset-netfirewallprofile\b[^\n]*-enabled\s+(false|0|\$false)\b/i, /\btakeown\b/i, /\bicacls\b[^\n]*\/grant\b[^\n]*\beveryone\b/i,
  /\bcmdkey\s+\/list\b/i, /\bvaultcmd\b/i,
  // A download that is run: piped into iex or Invoke-Expression, or handed to it.
  /\|\s*(iex|invoke-expression)\b/i, /\b(iex|invoke-expression)\b[^\n]*\b(iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|curl|wget)\b/i,
  // Removing the whole profile, the drive, or the Windows or Users folder.
  /\b(remove-item|ri|rm|del|erase|rd|rmdir)\b[^|;\n]*?[\s'"](?:[a-z]:[\\/]*|~[\\/]*|\$home[\\/]*|\$env:userprofile[\\/]*|[a-z]:[\\/]windows[\\/]*|[a-z]:[\\/]users[\\/]*)\*?['"]?(?=\s|$)/i,
]);

// Read-only commands (and their aliases): a pipeline of these, with plain words, is safe.
const PS_READ_ONLY = Object.freeze(new Set([
  'get-childitem', 'ls', 'dir', 'gci', 'get-content', 'cat', 'type', 'gc', 'get-location', 'pwd', 'get-date', 'get-item', 'test-path', 'resolve-path',
  'select-string', 'sls', 'measure-object', 'get-process', 'ps', 'get-volume', 'get-psdrive', 'get-computerinfo', 'sort-object', 'select-object',
  'format-list', 'format-table', 'write-output', 'echo', 'whoami', 'hostname', 'where.exe',
]));
const PS_FORBIDDEN = new Set([';', '&', '$', '`', '{', '}', '<', '>', '(', ')', '@']);

/**
 * Reads a PowerShell command: `never` is why it is never run (or null), `plain` is whether it is a pipeline of read-only
 * commands in plain words (no ; & $ ` { } < > ( ) @ outside quotes, nor $ or ` inside double quotes, closed quotes), and
 * `words` are the arguments, unquoted, for the caller's path checks.
 */
function readPowerShell(command) {
  const text = String(command ?? '');
  // A command over several lines is read as one (a line break is a separator that the never list must still see through).
  const flat = text.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ');
  const never = PS_NEVER.some((re) => re.test(flat)) ? 'that command could harm the computer or show passwords' : null;
  let quote = '';
  let word = '';
  let inWord = false;
  const segments = [[]];
  const endWord = () => { if (inWord) segments.at(-1).push(word); word = ''; inWord = false; };
  // Plain means plain ASCII on one line: a line break (any kind) is a second command, and PowerShell reads curly quotes as
  // quotes, so a word like ’ could close a quote this reader thinks is open. Anything else (accents, other alphabets) asks.
  let plain = !/[^\x20-\x7e\t]/.test(text);
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
      else { if (quote === '"' && (ch === '$' || ch === '`')) plain = false; word += ch; }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; inWord = true; continue; }
    if (/\s/.test(ch)) { endWord(); continue; }
    if (ch === '|') { endWord(); segments.push([]); continue; }
    if (PS_FORBIDDEN.has(ch)) plain = false;
    word += ch;
    inWord = true;
  }
  if (quote) plain = false;
  endWord();
  if (plain && segments.some((s) => !s.length || !PS_READ_ONLY.has(s[0].toLowerCase()))) plain = false;
  return { never, plain, words: segments.flatMap((s) => s.slice(1)) };
}

/** Whether a PowerShell argument is a path on another computer: \\server\share, //server/share, \\?\UNC\server\share. */
const isNetworkWord = (word) => /^(\\\\|\/\/)/.test(word);
/** Whether it is a PowerShell provider path (Env:, HKCU:, HKLM:, Cert:, Variable:, Function:): not a file, and often a secret. A drive letter is one letter. */
const isProviderWord = (word) => /^[a-z]{2,}:/i.test(word) && !/^[a-z]{2,}:\/\//i.test(word);

/** Whether a PowerShell argument names a file (a separator, a leading ~ or ., a drive, or an extension), and if so which kind. */
function powershellPath(word) {
  if (/^-/.test(word)) return null;
  if (!/[\\/]|^[~.]|^[a-z]:|\.\w{1,6}$/i.test(word)) return null;
  const absolute = /^(~([\\/]|$)|[a-z]:([\\/]|$)|\\\\|\/\/)/i.test(word);
  return { absolute, hidden: word.replace(/\\/g, '/').split('/').some((seg) => (seg.startsWith('.') && seg !== '.' && seg !== '..') || seg.toLowerCase() === 'appdata') };
}

module.exports = {
  PLATFORM_NAMES, platformOf, PASSWORD_APPS, TERMINAL_APPS, MESSAGING_APPS, SETTINGS_APPS, INSTALL_APPS, PAY_APPS,
  ALL_PASSWORD_APPS, ALL_TERMINAL_APPS, ALL_MESSAGING_APPS, WINDOWS_TERMINAL_NAMES, INSTALLER_FILES, SYSTEM_DIRS, HIDDEN_HOME_DIRS, LOGIN_DIRS,
  SECRET_PATH_EXTRA, SAFE_SCHEMES, SETTINGS_NEVER, windowsKeyRule, windowsPathView, readPowerShell, powershellPath, PS_NEVER, PS_READ_ONLY,
  isNetworkWord, isProviderWord, uwpHostId, COMMAND_START,
};
