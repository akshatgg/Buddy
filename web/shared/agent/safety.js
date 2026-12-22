'use strict';

/**
 * Whether an agent step may run as it is, must be asked about first, or is never allowed (spec §7). The device decides
 * this before every act, whatever the AI said; the AI's own "risky" can only raise a step to "ask". The question asked
 * is written here, from the action and its target, never taken from the AI's words.
 */

const { KEY_NAMES, KEY_MODIFIERS } = require('../keys');
const rules = require('./platform-rules');

const RISK_WORDS = [
  'send', 'post', 'publish', 'tweet', 'share', 'invite', 'submit', 'pay', 'pay now', 'buy', 'buy now', 'purchase',
  'place order', 'order now', 'confirm order', 'checkout', 'check out', 'subscribe', 'donate', 'transfer', 'confirm',
  'delete', 'remove', 'erase', 'trash', 'move to trash', 'move to bin', 'empty trash', 'empty bin', 'uninstall',
  'install', 'update now', 'restart', 'shut down', 'log out', 'sign out', 'reset', 'format', 'allow', 'unlock',
  'reply', 'place order', 'accept', 'agree', 'book', 'book now', 'reserve', 'discard', 'replace', 'unsubscribe',
  'bhejo', 'bhejein', 'bhej', 'bhej do', 'bhugtan', 'bhugtaan', 'hatao', 'hata do', 'mitao', 'mita do', 'delete karo',
  'kharido', 'pay karo', 'place your order', 'cannot be undone', "can't be undone", 'permanently', 'permanent', "don't save", 'dont save',
  'भेजें', 'भेजो', 'हटाएं', 'मिटाएं', 'खरीदें', 'भुगतान', 'पुष्टि करें', 'स्वीकार',
];
// Comfort settings (spec §15): no question. A name with one of these words anywhere, or exactly one of COMFORT_NAMES
// ("Focus" is one, "Focus status" is not), on a switch, checkbox, slider or radio, or picked in a pop-up.
const COMFORT_WORDS = ['volume', 'brightness', 'dark mode', 'light mode', 'do not disturb', 'wi fi', 'wifi', 'bluetooth'];
const COMFORT_NAMES = ['dark', 'light', 'auto', 'appearance', 'focus'];
const COMFORT_ROLES = ['switch', 'checkbox', 'slider', 'radio'];
const CHANGE_ROLES = ['checkbox', 'switch', 'radio', 'slider', 'popup', 'combobox', 'menuitem', 'button', 'textfield', 'incrementor'];
const BUTTON_ROLES = ['button', 'link', 'menuitem', 'menubutton'];
const MESSAGING_NAMES = /^(wechat|line|viber|skype|zoom|zoom\.us|google chat)$/i;
const MESSAGING_TITLES = ['gmail', 'outlook', 'whatsapp', 'slack', 'telegram', 'discord', 'messenger', 'linkedin', 'twitter', 'instagram', 'facebook', 'teams', 'mail', 'wechat', 'viber', 'skype', 'zoom', 'google chat'];
const PAY_TITLES = ['bank', 'banking', 'checkout', 'payment', 'pay', 'upi', 'wallet', 'billing', 'card'];
const PASSWORD_APPS = rules.PASSWORD_APPS.mac; // the Mac's bundle ids, also what the helper leaves out of a screenshot
const WINDOWS_PASSWORD_EXES = rules.PASSWORD_APPS.windows; // the same for the Windows helper (`excludeExes`)
const PASSWORD_NAMES = /1password|bitwarden|keychain access|lastpass|dashlane|keepass|enpass|nordpass|proton pass|roboform|sticky password|keeper password|^keeper$|^passwords$/i;
const SECRET_BASE = /(^|[/\s])(\.ssh|\.gnupg|\.aws|\.netrc|\.pgpass|\.git-credentials|\.npmrc|\.kube|\.buddy-release|\.claude|\.vercel|\.config\/gcloud|\.env(\.[\w-]+)?|id_rsa[\w.]*|id_ed25519[\w.]*|id_ecdsa[\w.]*|logins\.json|key4\.db)([/\s]|$)|\.docker\/config\.json|\.config\/gh\/hosts\.yml|keychains?|login data|web data|cookies/i;
const SECRET_PATHS = new RegExp(`${SECRET_BASE.source}|${rules.SECRET_PATH_EXTRA}`, 'i'); // one list for every platform

const TERMINAL_PREFIXES = ['com.jetbrains.'];
const installerFiles = (platform) => rules.INSTALLER_FILES[platform];
const lower = (id) => String(id || '').toLowerCase();
const TERMINAL_NAMES = new RegExp(`^(terminal|iterm2?|warp|${rules.WINDOWS_TERMINAL_NAMES}|script editor|ghostty|kitty|visual studio code|code|cursor|alacritty|hyper|tabby|wezterm|automator|shortcuts|intellij idea.*|pycharm.*|webstorm|goland|clion|rider|phpstorm|rubymine|datagrip|android studio)$`, 'i');
const TERMINAL_KEYS = ['up', 'down', 'left', 'right', 'escape', 'esc', 'pageup', 'pagedown', 'page up', 'page down'];
const PASSWORD_PAGES = /bitwarden|1password|lastpass|dashlane|passwords\.google|google password manager|password manager/i;
const SAFE_TYPES = ['open_app', 'open_settings', 'look', 'zoom', 'scroll', 'focus', 'wait', 'handover', 'ask_user', 'done', 'stuck', 'back', 'home', 'recents', 'notifications_shade', 'quick_settings'];
const DOWNLOAD_LINKS = /\.(dmg|pkg|mpkg|exe|msi|apk|zip)(\?|#|$)/i;

const READ_ONLY_COMMANDS = ['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'echo', 'date', 'cal', 'which', 'whoami', 'df', 'du', 'uptime', 'mdfind', 'find', 'sw_vers', 'uname', 'file', 'stat', 'sort', 'grep', 'open'];
const NEVER_COMMANDS = [
  /\bsudo\b/, /\bdiskutil\s+(erase\w*|zero\w*|partition\w*|secureErase)\b/i, /\bcsrutil\b/, /\bspctl\s+--master-disable\b/,
  /\bmkfs\b/, /\bdd\s+[^|;]*\bof=\/dev\//, /\bnvram\b/, /\bfdesetup\s+disable\b/, /\bsecurity\s+(find|dump)-[\w-]*/, /\bsocketfilterfw\b[^\n]*--set\w+\s+(off|0|no)\b/i, /\bspctl\s+--global-disable\b/, /\bfdesetup\s+(disable|remove)\b/,
  /\brm\s+(-\w+\s+)*(\/|~\/?|\$HOME\/?)(\s|$)/, /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
];

// Case and Latin accents ignored, Devanagari kept; words are compared whole.
const LOOKALIKES = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', к: 'k', н: 'h', т: 't', в: 'b',
  α: 'a', ο: 'o', ν: 'v', ρ: 'p', ι: 'i', κ: 'k', τ: 't', υ: 'u', χ: 'x', ε: 'e',
};
const fold = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/[\u0370-\u03ff\u0400-\u04ff]/g, (ch) => LOOKALIKES[ch] || ch);
const mixedScript = (text) => /[a-z]/i.test(String(text || '')) && /[\u0370-\u03ff\u0400-\u04ff]/.test(String(text || ''));
const plain = (text) => ` ${fold(text).normalize('NFD').toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^\u0900-\u097Fa-z0-9]+/g, ' ').trim()} `;
const hasWord = (text, words) => { const p = plain(text); return words.some((w) => p.includes(plain(w))); };
const base = (path) => String(path).replace(/\/+$/, '').split('/').pop() || String(path);
const short = (text, max = 80) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));
// The question is shown in the bubble (3 lines) and approves exactly what it says, so it must hold the whole thing.
const QUESTION_MAX = 110;
const fullAsk = (reason, text, make, what) => {
  const t = String(text);
  const q = make(t);
  if (/[\r\n]/.test(t) || q.length > QUESTION_MAX) return never(`That ${what} is too long for me to ask about. Run it yourself.`);
  return ask(reason, q);
};
/** A file as the person is asked about it: its whole name and the folder it is in ("x.pdf" in Documents). */
function whereIs(path) {
  const parts = String(path).replace(/\/+$/, '').split('/');
  const name = parts.pop() || String(path);
  const parent = parts.pop();
  return parent ? `"${name}" in ${parent}` : `"${name}"`;
}
/** A file question that holds the whole file name: if it does not fit in the bubble, it is refused, never cut. */
const pathAsk = (reason, path, make) => {
  const q = make(whereIs(path));
  if (/[\r\n]/.test(String(path)) || q.length > QUESTION_MAX) return never('That path is too long for me to ask about.');
  return ask(reason, q);
};
const safe = () => ({ risk: 'safe', reason: '', question: '' });
const ask = (reason, question) => ({ risk: 'ask', reason, question });
const never = (reason) => ({ risk: 'never', reason, question: '' });

function isPasswordApp(app) {
  return Boolean(app) && (rules.ALL_PASSWORD_APPS.has(app.id) || rules.ALL_PASSWORD_APPS.has(lower(app.id)) || PASSWORD_NAMES.test(app.name || ''));
}

const unquote = (text) => String(text).replace(/["'\\]/g, '');

/**
 * A path made comparable: lower case, "~" and /Users/<name> become "~", "." and ".." resolved. Relative paths: null. On
 * Windows the path is the hands' view (forward slashes, /c/..., //server/...), and a UNC path keeps its two slashes.
 */
function normPath(path, platform = 'mac') {
  const windows = platform === 'windows';
  const given = windows && (/\\/.test(String(path)) || /^[a-z]:/i.test(String(path).trim())) ? rules.windowsPathView(path, '') : path;
  let p = String(given || '').trim().toLowerCase();
  if (windows && p.startsWith('//')) return `//${p.slice(2).split('/').filter((seg) => seg && seg !== '.').join('/')}`;
  p = p.replace(/^\/system\/volumes\/data(?=\/|$)/, '').replace(/^\/volumes\/macintosh hd(?=\/|$)/, '');
  if (p === '~' || p.startsWith('~/')) p = `/users/~${p.slice(1)}`;
  if (p === '') p = '/';
  if (!p.startsWith('/')) return null;
  const out = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop(); else out.push(seg);
  }
  const full = `/${out.join('/')}`;
  const home = /^\/users\/[^/]+(\/.*)?$/.exec(full);
  return home ? `~${home[1] || ''}` : full;
}
/** Any part starting with "." (raw or resolved), or anything under ~/Library: reading or writing it asks. */
function hiddenPath(path, platform = 'mac') {
  const dotted = (p) => String(p || '').split('/').some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..');
  const n = normPath(path, platform);
  return dotted(unquote(path)) || dotted(n) || Boolean(n && rules.HIDDEN_HOME_DIRS[platform].test(n));
}
const isSecretPath = (path, platform = 'mac') => SECRET_PATHS.test(unquote(path)) || SECRET_PATHS.test(String(path).replace(/\\/g, '/')) || SECRET_PATHS.test(normPath(path, platform) || '');

const webLink = (arg) => /^https?:\/\/[^\s'"]+$/i.test(arg);
const PATH_WORD = /^[\w@%+,.:/~ -]+$/;
const PLAIN_WORD = /^[\w .,:@%+-]+$/;
const GLOB = /[*?[\]]/;

/** Splits a command into its parts (at ; & | and line breaks) and words; null when a quote is not closed. */
function splitParts(command) {
  const parts = [];
  let words = [];
  let word = null;
  let quote = '';
  const endWord = () => { if (word) words.push(word); word = null; };
  const endPart = () => { endWord(); if (words.length) parts.push(words); words = []; };
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = ''; else word.text += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; word = word || { text: '', quoted: false }; word.quoted = true; continue; }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (';&|\n\r'.includes(ch)) { endPart(); continue; }
    word = word || { text: '', quoted: false };
    word.text += ch;
  }
  if (quote) return null;
  endPart();
  return parts;
}

const FLAG_CMDS = {
  pwd: { f: 'LP' }, date: { f: 'u' }, whoami: { f: '' }, uptime: { f: '' }, sw_vers: { f: '' }, uname: { f: 'amnrsvp' }, cal: { f: '' },
  df: { f: 'hHkTi', paths: true }, ls: { f: 'lahARtrS1dFGi@', paths: true }, du: { f: 'shkcaxH', paths: true },
  wc: { f: 'lwcm', paths: true }, cat: { f: 'n', paths: true }, sort: { f: 'hnruf', paths: true },
  stat: { f: '', paths: true }, file: { f: '', paths: true },
  which: { f: 'a', words: true }, echo: { f: 'n', words: true },
  head: { f: '', num: true, paths: true }, tail: { f: '', num: true, paths: true },
};

/** Why a read-only command's words are not provably plain and read-only, or '' when they are. */
function checkArgs(cmd, args) {
  const spec = FLAG_CMDS[cmd];
  const bad = (why = 'the command can change things') => why;
  if (args.some((w) => !w.quoted && GLOB.test(w.text))) return bad('it reads many files at once');
  if (spec) {
    for (let i = 0; i < args.length; i += 1) {
      const w = args[i].text;
      if (/^-[A-Za-z0-9@]+$/.test(w) && !args[i].quoted) {
        if (spec.num && w === '-n' && /^\d+$/.test(args[i + 1]?.text || '')) { i += 1; continue; }
        const ok = [...w.slice(1)].every((ch) => spec.f.includes(ch) || (spec.num && /\d/.test(ch)));
        if (!ok) return bad();
      } else if (w.startsWith('-')) {
        return bad();
      } else if (spec.paths) {
        if (!PATH_WORD.test(w) || (w.includes(' ') && !args[i].quoted)) return bad();
      } else if (!PLAIN_WORD.test(w)) {
        return bad();
      }
    }
    return '';
  }
  if (cmd === 'mdfind') {
    for (let i = 0; i < args.length; i += 1) {
      const w = args[i].text;
      if (w === '-name' || w === '-onlyin') { i += 1; if (!args[i] || !PATH_WORD.test(args[i].text)) return bad(); } else if (w.startsWith('-') || !PLAIN_WORD.test(w)) return bad();
    }
    return '';
  }
  if (cmd === 'find') {
    let i = 0;
    while (i < args.length && !args[i].text.startsWith('-')) { if (!PATH_WORD.test(args[i].text)) return bad(); i += 1; }
    for (; i < args.length; i += 1) {
      const w = args[i].text;
      const v = args[i + 1];
      if (w === '-name' || w === '-iname') { if (!v || !/^[\w .*\-_]+$/.test(v.text)) return bad('find can change files'); i += 1; } else if (w === '-type') { if (!v || !/^[fd]$/.test(v.text)) return bad(); i += 1; } else if (w === '-maxdepth' || w === '-mindepth') { if (!v || !/^\d+$/.test(v.text)) return bad(); i += 1; } else if (w !== '-print') return bad('find can change files');
    }
    return '';
  }
  if (cmd === 'grep') {
    let pattern = false;
    for (const a of args) {
      const w = a.text;
      if (!pattern && /^-[A-Za-z]+$/.test(w) && !a.quoted) { if (![...w.slice(1)].every((ch) => 'inwvcloEFhHq'.includes(ch))) return bad('it reads many files at once'); } else if (!pattern) { if (w.startsWith('-') || !PLAIN_WORD.test(w)) return bad(); pattern = true; } else if (w.startsWith('-') || !PATH_WORD.test(w)) return bad();
    }
    return '';
  }
  if (cmd === 'open') {
    if (!args.length) return bad('open can start apps, calls or installers');
    const urls = args.every((a) => webLink(a.text));
    if (urls) {
      for (const a of args) {
        try { const u = new URL(a.text); if (DOWNLOAD_LINKS.test(u.pathname) || rules.INSTALLER_FILES.mac.test(u.pathname) || PASSWORD_PAGES.test(u.hostname)) return bad('it downloads an installer'); } catch { return bad(); }
      }
      return '';
    }
    return bad('open can start apps, calls or installers');
  }
  return bad();
}

/** The words of a read-only command that are file paths (not flags, numbers or search words). */
function relativeArgs(cmd, args) {
  const texts = args.map((a) => a.text);
  const isPath = (w) => !w.startsWith('-') && !/^https?:/i.test(w) && !/^\d+$/.test(w);
  if (FLAG_CMDS[cmd]?.paths) return texts.filter(isPath);
  if (cmd === 'find') { const i = texts.findIndex((w) => w.startsWith('-')); return (i < 0 ? texts : texts.slice(0, i)); }
  if (cmd === 'grep') { const rest = texts.filter((w) => !w.startsWith('-')); return rest.slice(1); }
  return [];
}

/**
 * A shell command (spec §7.2(1)): an allow-list. Safe only when the whole command is plain words (no $ { } ` \ < > ( ),
 * no unquoted wildcards or "X=" assignments), split on ; && || | |& & and line breaks into parts that are each one of a
 * few read-only commands with only their known flags and plain path arguments (`open` only with web links or one
 * folder). Anything else asks. Never: harmful commands, and any command that names a file with keys or passwords.
 */
function powershellRisk(command) {
  const r = rules.readPowerShell(command);
  if (r.never) return { risk: 'never', reason: r.never };
  if (SECRET_PATHS.test(String(command || '').replace(/\\/g, '/'))) return { risk: 'never', reason: 'that file holds keys or passwords' };
  if (!r.plain) return { risk: 'ask', reason: 'the command can change things' };
  for (const word of r.words) {
    if (rules.isNetworkWord(word)) return { risk: 'ask', reason: 'it reaches another computer' }; // reading it sends the PC's sign-in to that computer
    if (rules.isProviderWord(word)) return { risk: 'ask', reason: 'it reads settings or secrets' };
    const p = rules.powershellPath(word);
    if (!p) continue;
    if (!p.absolute) return { risk: 'ask', reason: 'it uses a path I cannot check' };
    if (p.hidden) return { risk: 'ask', reason: 'it looks in a hidden or system folder' };
  }
  return { risk: 'safe', reason: '' };
}

function commandRisk(command, platform = 'mac') {
  if (platform === 'windows') return powershellRisk(command);
  const c = String(command || '');
  if (NEVER_COMMANDS.some((re) => re.test(c))) return { risk: 'never', reason: 'that command could harm the computer or show passwords' };
  if (SECRET_PATHS.test(unquote(c).toLowerCase())) return { risk: 'never', reason: 'that file holds keys or passwords' };
  const complex = { risk: 'ask', reason: 'the command can change things' };
  if (/[$`{}\\<>()]/.test(c)) return complex;
  const parts = splitParts(c);
  if (!parts) return complex;
  for (const words of parts) {
    const [first, ...args] = words;
    if (first.quoted || !/^[a-z_]+$/.test(first.text) || !(Object.hasOwn(FLAG_CMDS, first.text) || ['mdfind', 'find', 'grep', 'open'].includes(first.text))) return complex;
    const why = checkArgs(first.text, args);
    if (why) return { risk: 'ask', reason: why };
    if (relativeArgs(first.text, args).some((a) => relative(a))) return { risk: 'ask', reason: 'it uses a path I cannot check' };
    if (args.some((a) => !a.text.startsWith('-') && !/^https?:/i.test(a.text) && hiddenPath(a.text))) return { risk: 'ask', reason: 'it looks in a hidden or system folder' };
  }
  return { risk: 'safe', reason: '' };
}

function messaging(c) {
  return rules.ALL_MESSAGING_APPS.has(c.app?.id) || MESSAGING_NAMES.test(c.app?.name || '') || hasWord(c.title, MESSAGING_TITLES);
}

const inSettings = (c) => rules.SETTINGS_APPS[c.platform].includes(c.app?.id);
const inInstallApp = (c) => rules.INSTALL_APPS[c.platform].includes(c.app?.id);
const inPayApp = (c) => rules.PAY_APPS[c.platform].includes(c.app?.id);
const inTerminal = (c) => (Boolean(c.app) && (rules.ALL_TERMINAL_APPS.has(c.app.id) || rules.ALL_TERMINAL_APPS.has(lower(c.app.id)) || TERMINAL_PREFIXES.some((x) => String(c.app.id || '').startsWith(x)) || TERMINAL_NAMES.test(c.app.name || '')))
  || /terminal/i.test(`${c.target?.role || ''} ${c.target?.subrole || ''} ${c.target?.description || ''}`);

/** A comfort setting (spec §15): the right kind of control, a comfort name, and no risk word ("Reset Bluetooth…" asks). */
function comfortSetting(action, name, role) {
  if (!COMFORT_ROLES.includes(role) && action.type !== 'pick') return false;
  if (hasWord(name, RISK_WORDS)) return false;
  return hasWord(name, COMFORT_WORDS) || COMFORT_NAMES.includes(plain(name).trim());
}

/** Things the owner never lets Buddy do in Settings (spec §7.1, §7.4). */
function settingsNever(action, name) {
  const p = plain(name);
  const fileVault = / file ?vault /.test(p);
  if (fileVault && (action.on === false || / turn off /.test(p))) return never("I don't turn off FileVault");
  const found = rules.SETTINGS_NEVER.find((r) => p.includes(r.words));
  return found ? never(found.why) : null;
}

/**
 * The risk of one acting step on an element (a click, toggle, pick, set_value, type, Enter or Space): words, then
 * context. In a settings app every change asks except a comfort setting and typing in its search field.
 */
function elementRisk(action, c, target) {
  const app = c.app?.name || 'this app';
  const name = target?.name || '';
  const role = target?.role || '';
  if (inSettings(c)) {
    const n = settingsNever(action, name);
    if (n) return n;
  }
  if (mixedScript(name) || mixedScript(action.option)) return ask('the label mixes alphabets', `Click "${short(name || action.option)}" in ${app}?`);
  if (name && hasWord(name, RISK_WORDS)) return ask(`"${name}" can't be undone`, `Click "${short(name)}" in ${app}?`);
  if (action.type === 'pick' && action.option && hasWord(action.option, RISK_WORDS)) {
    return ask(`"${action.option}" can't be undone`, `Pick "${short(action.option)}" in ${app}?`);
  }
  if (messaging(c) && BUTTON_ROLES.includes(role) && !name.trim()) return ask('this button has no name', `Click a button with no name in ${app}?`);
  if (inSettings(c) && action.type !== 'focus') {
    if (comfortSetting(action, name, role)) return safe();
    const typing = action.type === 'type' || action.type === 'set_value';
    if (typing && role === 'searchfield') return safe(); // searching in Settings changes nothing
    if (!target || typing || CHANGE_ROLES.includes(role)) {
      return ask('a system setting changes', `Change "${short(name || 'this setting')}" in System Settings?`);
    }
  }
  if (inInstallApp(c) && BUTTON_ROLES.includes(role)) {
    return ask('it installs or buys', `Click "${short(name || 'this')}" in ${app}?`);
  }
  if (hasWord(c.title, PAY_TITLES) && BUTTON_ROLES.includes(role)) {
    return ask('this page handles money', `Click "${short(name || 'this')}" on this payment page?`);
  }
  return safe();
}

const underHome = (n) => n === '~' || n.startsWith('~/');

/** Where a file would be written: dotfiles and ~/Library run code at login, system folders change the Mac, relative paths are unknown. */
function writeTargetRisk(path, platform = 'mac') {
  const n = normPath(path, platform);
  if (n === null) return pathAsk('it is not clear where this goes', path, (w) => `Change files in ${w}?`);
  if (rules.SYSTEM_DIRS[platform].test(n)) return pathAsk('it changes system folders', path, (w) => `Change files in ${w}?`);
  if (underHome(n) && (rules.LOGIN_DIRS[platform].test(n) || /^~\/\.[^/]/.test(n))) return pathAsk('it can run code at login', path, (w) => `Change files in ${w}?`);
  return null;
}

const relative = (p, platform = 'mac') => normPath(p, platform) === null;

function filesRisk(action, c) {
  const pf = c.platform;
  for (const p of [action.path, action.to]) {
    if (p && isSecretPath(p, pf)) return never('that file holds keys or passwords');
  }
  for (const p of [action.path, action.to]) {
    if (p && relative(p, pf)) return pathAsk('it is not clear where this is', p, (w) => `Use ${w}?`);
    if (p && pf === 'windows' && String(normPath(p, pf)).startsWith('//')) return pathAsk('it is on another computer', p, (w) => `Use ${w}?`);
    if (p && hiddenPath(p, pf)) return pathAsk('it is a hidden or system folder', p, (w) => `Use ${w}?`);
  }
  if (action.op === 'trash') return pathAsk('it deletes', action.path, (w) => `Move ${w} to the Trash?`);
  const writes = ['copy', 'move', 'rename', 'write', 'new_folder'].includes(action.op);
  if (writes) {
    for (const p of [action.path, action.to]) {
      const r = p ? writeTargetRisk(p, pf) : null;
      if (r) return r;
    }
  }
  if (['copy', 'move', 'rename'].includes(action.op) && c.exists) return pathAsk('it replaces a file', action.to || '', (w) => `Replace ${w}?`);
  if (action.op === 'write' && c.exists) return pathAsk('it replaces a file', action.path, (w) => `Replace ${w}?`);
  if (['copy', 'move'].includes(action.op) && action.to) {
    const to = normPath(action.to, pf);
    if (to && !underHome(to)) return pathAsk('it leaves your home folder', action.path, (w) => `Put ${w} outside your home folder?`);
  }
  return safe();
}

function urlRisk(url, platform = 'mac') {
  let parsed;
  try { parsed = new URL(url); } catch { return never('that is not a link'); }
  if (parsed.protocol === 'javascript:' || parsed.protocol === 'data:' || parsed.protocol === 'file:') return never('that kind of link is not allowed');
  if (PASSWORD_PAGES.test(parsed.hostname)) return never("I don't open password manager pages");
  if (parsed.protocol === 'tel:' || parsed.protocol === 'facetime:' || parsed.protocol === 'facetime-audio:') return fullAsk('it calls', decodeURIComponent(parsed.pathname), (t) => `Call ${t}?`, 'number');
  if (parsed.protocol === 'sms:') return fullAsk('it texts', decodeURIComponent(parsed.pathname), (t) => `Text ${t}?`, 'number');
  if (!rules.SAFE_SCHEMES[platform].includes(parsed.protocol)) return fullAsk('it opens another app', url, (t) => `Open this link: ${t}?`, 'link');
  if (/download/i.test(parsed.search) || DOWNLOAD_LINKS.test(parsed.pathname) || installerFiles(platform).test(parsed.pathname)) return ask('it downloads an installer', `Download ${short(base(parsed.pathname))}?`);
  return safe();
}

// ---- Windows: places that run what is typed in them ----

/** File Explorer's address bar and the Run box ("Open:") take a command as much as a terminal does. */
function inCommandBox(c) {
  if (c.platform !== 'windows' || lower(c.app?.id) !== 'explorer.exe') return false;
  const t = c.target;
  const name = String(t?.name || '');
  if (['button', 'link', 'menuitem', 'checkbox', 'radio'].includes(t?.role)) return false;
  if (/^run$/i.test(String(c.title || '').trim()) || /^open:?$/i.test(name.trim())) return true;
  return ['combobox', 'textfield'].includes(t?.role) && /\b(address|path|location)\b/i.test(name);
}
/** A plain drive path to a folder or a document: going there is only going there (not a program, not a share). */
const isFolderPath = (text) => /^[a-z]:[\\/][^<>|"?*;&$`%^\r\n]*$/i.test(String(text).trim()) && !installerFiles('windows').test(String(text).trim().replace(/[\\/]+$/, ''));
const startsLikeProgram = (text) => rules.COMMAND_START.test(String(text || ''));

/** What typing `text` into a place that runs it is: through the command rules, whole question, never for a refused one. */
function boxCommandRisk(text, make) {
  const r = commandRisk(text, 'windows');
  if (r.risk === 'never') return never(r.reason);
  return r.risk === 'ask' ? fullAsk(r.reason, text, make, 'command') : safe();
}

function keysRisk(action, c) {
  const winKey = c.platform === 'windows' ? rules.windowsKeyRule(action.combo) : null;
  if (winKey) return winKey.risk === 'never' ? never(winKey.reason) : ask(winKey.reason, winKey.question);
  const parts = action.combo.toLowerCase().split('+').map((p) => p.trim());
  const key = parts.at(-1);
  const mods = parts.slice(0, -1);
  if (!KEY_NAMES.includes(key) || !mods.every((m) => KEY_MODIFIERS.includes(m))) return ask('that key is not known', `Press ${short(action.combo)} in ${c.app?.name || 'this app'}?`);
  const enter = key === 'enter' || key === 'return' || key === 'kp_enter' || (mods.includes('ctrl') && (key === 'j' || key === 'm'));
  const app = c.app?.name || 'this app';
  if (enter && messaging(c)) return ask('it sends', `Send this in ${app}?`);
  if (enter && c.platform === 'windows' && (inCommandBox(c) || startsLikeProgram(c.line))) {
    // Enter runs what is in the box: an address bar or the Run box, or any field that holds a program's command line.
    if (inCommandBox(c) && !c.line) return ask('it runs a command', `Run this in ${app}?`);
    if (!(inCommandBox(c) && isFolderPath(c.line))) {
      const r = commandRisk(c.line, 'windows');
      return r.risk === 'never' ? never(r.reason) : fullAsk('it runs a command', c.line, (t) => `Run "${t}" in ${app}?`, 'command');
    }
    return safe();
  }
  if (inTerminal(c)) {
    if (enter) return c.line ? fullAsk('it runs a command', c.line, (t) => `Run "${t}" in ${app}?`, 'command') : ask('it runs a command', `Run this in ${app}?`);
    if (!TERMINAL_KEYS.includes(key)) return ask('keys in a terminal can run things', `Press ${short(action.combo)} in ${app}?`);
  }
  if ((key === 'backspace' || key === 'delete') && mods.includes('cmd')) return ask('it deletes', 'Move the selected items to the Trash?');
  if ((enter || key === 'space') && c.dialog) return ask('a dialog is open', 'Answer the dialog?');
  if (enter || key === 'space') {
    if (c.target || inSettings(c)) return elementRisk(action, c, c.target);
  }
  return safe();
}

function typedRisk(action, c) {
  if (inTerminal(c)) {
    const r = commandRisk(action.text, c.platform);
    if (r.risk === 'never') return never(r.reason);
    return r.risk === 'ask' ? fullAsk(r.reason, action.text, (t) => `Type this command: ${t}?`, 'command') : safe();
  }
  if (c.platform === 'windows') {
    const text = String(action.text || '');
    if (inCommandBox(c)) return isFolderPath(text) ? safe() : boxCommandRisk(text, (t) => `Type this command: ${t}?`);
    if (startsLikeProgram(text) && /[\r\n]/.test(text)) return boxCommandRisk(text, (t) => `Type this command: ${t}?`);
  }
  if (messaging(c) && /[\r\n]/.test(action.text || '')) return ask('it sends', `Send this in ${c.app?.name || 'this app'}?`);
  return null;
}

const ACTING = ['click', 'long_press', 'toggle', 'pick', 'click_at', 'keys', 'type', 'set_value', 'drag', 'swipe', 'menu', 'zoom'];
// In a pay app these all ask: a tap may pay (spec 2026-12-18 §4.4). A scroll can drive a slider ("Slide to pay") or fall back to a swipe,
// and focusing a box can press it, so they ask too. (Only Android has pay apps: the other platforms' lists are empty.)
const TOUCHES = ['click_at', 'swipe', 'drag'];
const PAY_ACTS = ['click', 'long_press', 'toggle', 'pick', 'click_at', 'swipe', 'type', 'set_value', 'scroll', 'focus'];

function baseRisk(action, c) {
  if (isPasswordApp(c.app)) return never("I don't touch password apps");
  if (ACTING.includes(action.type) && PASSWORD_PAGES.test(c.title)) return never("I don't touch password manager pages");
  // A phone touch lands on whatever is there: with no app read, nothing says what that would be (the keyboard, a dialog, another app).
  if (c.platform === 'android' && TOUCHES.includes(action.type) && !c.app?.id) return never("I can't tell which app is under that touch");
  if (inPayApp(c) && PAY_ACTS.includes(action.type)) {
    const typing = action.type === 'type' || action.type === 'set_value';
    const verb = typing ? 'Type' : action.type === 'scroll' ? 'Scroll' : 'Tap';
    return ask('it may pay', `${verb} in ${c.app?.name || 'this app'}? It may pay.`);
  }
  const target = c.target;
  switch (action.type) {
    case 'type':
    case 'set_value': {
      if (target?.role === 'password-field' || (!action.id && c.secure)) return never("I don't type into password fields");
      const t = typedRisk(action, c);
      if (t) return t;
      return inSettings(c) ? elementRisk(action, c, target) : safe(); // spec §7.2(3): a settings change asks
    }
    case 'click':
    case 'long_press':
    case 'toggle':
    case 'pick':
      return elementRisk(action, c, target);
    case 'click_at':
      if (target) return elementRisk(action, c, target);
      if (c.dialog) return ask('a dialog is open', 'Click there in the dialog?');
      return inSettings(c) ? ask('a system setting may change', 'Click there in System Settings?') : safe();
    case 'drag':
    case 'swipe':
      return hasWord(`${target?.name || ''} ${c.title}`, ['trash', 'bin']) ? ask('it deletes', 'Drag it to the Trash?') : safe();
    case 'keys':
      if (c.secure) return never("I don't type into password fields");
      return keysRisk(action, c);
    case 'menu': {
      const last = action.path.at(-1);
      return hasWord(last, RISK_WORDS) ? ask(`"${last}" can't be undone`, `Use "${short(last)}" in ${c.app?.name || 'this app'}?`) : safe();
    }
    case 'run': {
      const r = commandRisk(action.command, c.platform);
      if (r.risk === 'never') return never(r.reason);
      return r.risk === 'ask' ? fullAsk(r.reason, action.command, (t) => `Run this command: ${t}?`, 'command') : safe();
    }
    case 'files': return filesRisk(action, c);
    case 'open_url': return urlRisk(action.url, c.platform);
    case 'open_file': {
      const clean = String(action.path).replace(/\/+$/, '');
      if (isSecretPath(clean, c.platform)) return never('that file holds keys or passwords');
      if (c.platform === 'windows' && String(normPath(clean, 'windows')).startsWith('//')) return ask('it is on another computer', `Open "${base(clean.replace(/\\/g, '/'))}"? It is on another computer.`);
      if (installerFiles(c.platform).test(clean)) return ask('it can install or run things', `Open "${base(clean)}"? It can install or run things.`);
      if (!/\.[A-Za-z0-9]{1,8}$/.test(base(clean))) return ask('it may be a program', `Open "${base(clean)}"? It may be a program.`);
      return safe();
    }
    default:
      return SAFE_TYPES.includes(action.type) ? safe() : ask('this step is new to me', 'Go ahead with this step?');
  }
}

const CONTEXT_CHECKED = ['click', 'long_press', 'toggle', 'pick', 'click_at'];

function riskOf(action, ctx = {}) {
  const c = { app: null, title: '', target: null, dialog: '', exists: false, secure: false, risky: false, ...ctx, platform: rules.platformOf(ctx.platform) };
  // A Store app behind ApplicationFrameHost (Settings, Windows Security, the Store...) is judged as the app it is.
  if (c.platform === 'windows' && lower(c.app?.id) === 'applicationframehost.exe') {
    const id = rules.uwpHostId(c.title, c.app?.name);
    if (id) c.app = { ...c.app, id };
  }
  const r = baseRisk(action, c);
  if (r.risk === 'safe') {
    const key = action.type === 'keys' ? action.combo.toLowerCase().split('+').pop().trim() : '';
    const keyAct = ['enter', 'return', 'kp_enter', 'space'].includes(key) || (action.type === 'keys' && /ctrl\+[jm]$/i.test(action.combo));
    if ((CONTEXT_CHECKED.includes(action.type) || keyAct) && (hasWord(c.dialog, RISK_WORDS) || hasWord(c.title, RISK_WORDS))) {
      return ask('the window mentions something risky', `Go ahead in ${c.app?.name || 'this app'}?`);
    }
    if (c.risky) return ask('the AI thinks it is risky', 'This step may be risky. Go ahead?');
  }
  return r;
}

const asRegExp = (re) => ({ source: re.source, flags: re.flags });
/** Every list and pattern riskOf reads, as plain data, for a port (the Android app reads them from shared.json). */
const SAFETY_DATA = Object.freeze({
  riskWords: RISK_WORDS, comfortWords: COMFORT_WORDS, comfortNames: COMFORT_NAMES, comfortRoles: COMFORT_ROLES, changeRoles: CHANGE_ROLES, buttonRoles: BUTTON_ROLES,
  messagingTitles: MESSAGING_TITLES, payTitles: PAY_TITLES, lookalikes: LOOKALIKES, questionMax: QUESTION_MAX, safeTypes: SAFE_TYPES, payActs: PAY_ACTS, acting: ACTING,
  passwordNames: asRegExp(PASSWORD_NAMES), passwordPages: asRegExp(PASSWORD_PAGES), secretPaths: asRegExp(SECRET_PATHS), messagingNames: asRegExp(MESSAGING_NAMES),
  downloadLinks: asRegExp(DOWNLOAD_LINKS), settingsNever: rules.SETTINGS_NEVER,
  android: {
    passwordApps: [...rules.ALL_PASSWORD_APPS], terminalApps: [...rules.ALL_TERMINAL_APPS], messagingApps: [...rules.ALL_MESSAGING_APPS], settingsApps: rules.SETTINGS_APPS.android,
    installApps: rules.INSTALL_APPS.android, payApps: rules.PAY_APPS.android, safeSchemes: rules.SAFE_SCHEMES.android, installerFiles: asRegExp(rules.INSTALLER_FILES.android),
  },
});

module.exports = { SAFETY_DATA, PASSWORD_APPS, WINDOWS_PASSWORD_EXES, KEY_NAMES, KEY_MODIFIERS, riskOf, commandRisk, isPasswordApp, RISK_WORDS, COMFORT_WORDS, COMFORT_NAMES, COMFORT_ROLES, READ_ONLY_COMMANDS };
