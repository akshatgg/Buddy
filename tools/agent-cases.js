'use strict';

/**
 * The cases the Kotlin agent (android/.../agent/) is checked against (docs/superpowers/specs/2026-12-18-all-platforms-design.md
 * §4.5, §6.3): every input is plain data, and every answer is what the JavaScript in shared/agent/ makes of it, so the
 * Kotlin port must answer the same. tools/sync-android-shared.js writes them to android/.../agent-cases.json.
 */

const { parseSteps, createStepReader, ABILITIES } = require('../shared/agent/actions');
const { riskOf } = require('../shared/agent/safety');
const { formatScreen, agentPrompt } = require('../shared/agent/prompt');
const { rankOf, limitsFor, warningFor, maxActionsOf, RANKS } = require('../shared/agent/limits');
const { gridToPixels, gridError, pixelsToGrid, isGridAction } = require('../shared/agent/grid');
const { recordScripts } = require('./agent-script');

const android = ABILITIES.android;
const line = (action, extra = {}) => JSON.stringify({ say: 'Working…', action, ...extra });
const el = (id, role, name, extra = {}) => ({ id, role, name, depth: 0, ...extra });

// ---- Steps: the whole reply, and the reply as it arrives ----

const REPLIES = [
  ['one step', line({ type: 'click', id: 'e12' })],
  ['three steps', [line({ type: 'type', text: 'lofi', id: 'e1' }), line({ type: 'back' }), line({ type: 'scroll', dir: 'down' })].join('\n')],
  ['six steps: the sixth is dropped', Array.from({ length: 6 }, () => line({ type: 'scroll', dir: 'up' })).join('\n')],
  ['a version 1 object over several lines', '{\n  "say": "Tapping…",\n  "risky": "yes",\n  "action": {"type": "click", "id": "e4"}\n}'],
  ['a fence and a list marker', `\`\`\`json\n${line({ type: 'home' })}\n\`\`\`\n- ${line({ type: 'recents' })}\n2) ${line({ type: 'quick_settings' })}`],
  ['a thinking span', `<think>The user wants dark mode.\n{"action": {"type": "back"}}</think>\n${line({ type: 'notifications_shade' })}`],
  ['prose before a step hides it', `Sure! ${line({ type: 'back' })}\n${line({ type: 'home' })}`],
  ['prose lines are skipped', `I will open the settings.\n${line({ type: 'open_settings', page: 'wifi' })}\nThen toggle it.`],
  ['a bad line ends the batch', `${line({ type: 'back' })}\n{"action": {"type": "click"}}\n${line({ type: 'home' })}`],
  ['a cut-off step', `${line({ type: 'back' })}\n{"say": "x", "action": {"type": "cli`],
  ['no steps at all', 'I cannot help with that.'],
  ['empty', ''],
  ['an action this phone cannot do', line({ type: 'run', command: 'ls' })],
  ['a Mac-only action among others', `${line({ type: 'back' })}\n${line({ type: 'keys', combo: 'cmd+t' })}\n${line({ type: 'home' })}`],
  ['an action that does not exist', line({ type: 'teleport' })],
  ['swipe, long_press and the global actions', [line({ type: 'swipe', from: { x: 540.4, y: '1600' }, to: { x: 540, y: 600 } }), line({ type: 'long_press', id: 'e9' })].join('\n')],
  ['swipe with a missing point', line({ type: 'swipe', from: { x: 1, y: 2 } })],
  ['long_press with a bad id', line({ type: 'long_press', id: 'twelve' })],
  ['click_at double and right', line({ type: 'click_at', x: 10.6, y: '20', double: true, right: true })],
  ['click_at with a bad flag', line({ type: 'click_at', x: 1, y: 2, double: 'yes' })],
  ['zoom', line({ type: 'zoom', x: 10, y: 20, w: 300, h: 200 })],
  ['zoom with an empty box', line({ type: 'zoom', x: 10, y: 20, w: 0, h: 200 })],
  ['wait is cut to 3 s', line({ type: 'wait', ms: 99999 })],
  ['a long text is cut', line({ type: 'type', text: 'a'.repeat(5000) })],
  ['a long say is cut', JSON.stringify({ say: 'x'.repeat(200), thought: 'y'.repeat(500), action: { type: 'look' } })],
  ['toggle', line({ type: 'toggle', id: 'e3', on: true })],
  ['toggle needs a real bool', line({ type: 'toggle', id: 'e3', on: 'true' })],
  ['pick', line({ type: 'pick', id: 'e3', option: 'Dark' })],
  ['done and stuck', `${line({ type: 'done', summary: 'All set.' })}\n${line({ type: 'stuck', reason: 'x' })}`],
  ['ask_user and handover', `${line({ type: 'ask_user', question: 'Which one?' })}\n${line({ type: 'handover', why: 'Type the code.' })}`],
  ['open_settings and open_url', `${line({ type: 'open_settings', page: 'wifi' })}\n${line({ type: 'open_url', url: 'https://example.com' })}`],
  ['risky as a word', JSON.stringify({ say: 's', risky: 'no', action: { type: 'back' } })],
  ['extra fields are dropped', line({ type: 'click', id: 'e1', extra: 1, text: 'x' })],
  ['Devanagari text', line({ type: 'type', text: 'नमस्ते', id: 'e2' })],
  ['grid: a point on the grid', line({ type: 'click_at', x: 1000, y: 0 }), true],
  ['grid: a point off the grid', line({ type: 'click_at', x: 1001, y: 0 }), true],
  ['grid: a swipe on the grid', line({ type: 'swipe', from: { x: 500, y: 800 }, to: { x: 500, y: 300 } }), true],
  ['grid: a swipe off the grid', line({ type: 'swipe', from: { x: 500, y: 800 }, to: { x: 500, y: -1 } }), true],
  ['grid: a zoom over the edge', line({ type: 'zoom', x: 900, y: 900, w: 200, h: 100 }), true],
].map(([name, text, grid = false]) => ({ name, text, grid }));

function buildParseSteps() {
  return REPLIES.map((c) => ({ ...c, expect: parseSteps(c.text, { abilities: android, grid: c.grid }) }));
}

const READER_CASES = [
  ['a line in two pieces', ['{"say": "a", "action": {"type": "ba', `ck"}}\n`]],
  ['two lines in one piece', [`${line({ type: 'back' })}\n${line({ type: 'home' })}\n`]],
  ['the last line has no newline until the end', [line({ type: 'back' })]],
  ['a step over several lines', ['{\n"say": "a",\n', '"action": {"type": "click",\n"id": "e1"}\n}\n']],
  ['a broken step cut off by the next one', ['{"say": "a", "action": {"type": "cli\n', `${line({ type: 'home' })}\n`]],
  ['a brace inside a string', [`{"say": "}{", "action": {"type": "type", "text": "{ not a step }"}}\n`]],
  ['a thinking span over pieces', ['<think>hmm {"action"', ': {"type": "back"}}</think>\n', `${line({ type: 'home' })}\n`]],
  ['a bad line, then steps that are dropped', [`${line({ type: 'back' })}\n{"action": {"type": "click"}}\n`, `${line({ type: 'home' })}\n${line({ type: 'recents' })}\n`]],
  ['more steps than the batch holds', [`${Array.from({ length: 7 }, () => line({ type: 'scroll', dir: 'down' })).join('\n')}\n`]],
  ['prose around the steps', ['Sure.\n', `${line({ type: 'back' })}\n`, 'Done.\n']],
  ['an action the phone cannot do, then another', [`${line({ type: 'menu', path: ['File'] })}\n${line({ type: 'home' })}\n`]],
  ['a grid reader: off the grid', [`${line({ type: 'click_at', x: 2000, y: 2 })}\n`], true],
  ['one character at a time', [...`${line({ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } })}\n`]],
].map(([name, chunks, grid = false]) => ({ name, chunks, grid }));

function buildStepReader() {
  return READER_CASES.map((c) => {
    const reader = createStepReader({ abilities: android, grid: c.grid });
    const events = [...c.chunks.flatMap((chunk) => reader.push(chunk)), ...reader.end()];
    return { ...c, expect: events };
  });
}

// ---- Risk: android abilities only ----

const app = (name, id) => ({ name, id });
const CHROME = app('Chrome', 'com.android.chrome');
const WHATSAPP = app('WhatsApp', 'com.whatsapp');
const SETTINGS = app('Settings', 'com.android.settings');
const target = (role, name, extra = {}) => ({ role, name, ...extra });

const RISK_CASES = [
  // opening, reading, moving: safe
  [{ type: 'open_app', name: 'WhatsApp' }, { app: CHROME }],
  [{ type: 'open_settings', page: 'wifi' }, { app: CHROME }],
  [{ type: 'scroll', dir: 'down' }, { app: CHROME }],
  [{ type: 'look' }, { app: CHROME }],
  [{ type: 'wait', ms: 500 }, { app: CHROME }],
  [{ type: 'back' }, { app: CHROME }], [{ type: 'home' }, { app: CHROME }], [{ type: 'recents' }, { app: CHROME }],
  [{ type: 'notifications_shade' }, { app: CHROME }], [{ type: 'quick_settings' }, { app: CHROME }],
  [{ type: 'done', summary: 'x' }, { app: CHROME }], [{ type: 'ask_user', question: 'x' }, { app: CHROME }], [{ type: 'handover', why: 'x' }, { app: CHROME }],
  // elements: words, names, the page
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'Images') }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'Delete') }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'Place your order') }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'Bhejo') }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'भेजें') }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'Dеlete') }], // a Cyrillic e
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'OK'), title: 'Checkout' }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'OK'), title: 'Pay with UPI' }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'OK'), dialog: 'Do you want to delete this?' }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, target: target('button', 'Images'), risky: true }],
  [{ type: 'long_press', id: 'e1' }, { app: CHROME, target: target('button', 'Photo') }],
  [{ type: 'long_press', id: 'e1' }, { app: CHROME, target: target('button', 'Delete') }],
  [{ type: 'pick', id: 'e1', option: 'Erase everything' }, { app: CHROME, target: target('combobox', 'Choose') }],
  [{ type: 'pick', id: 'e1', option: 'Dark' }, { app: CHROME, target: target('combobox', 'Theme') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: CHROME, target: target('switch', 'Notifications') }],
  [{ type: 'click_at', x: 10, y: 20 }, { app: CHROME }],
  [{ type: 'click_at', x: 10, y: 20 }, { app: CHROME, dialog: 'Allow Chrome to access photos?' }],
  [{ type: 'click_at', x: 10, y: 20 }, { app: CHROME, target: target('button', 'Delete') }],
  [{ type: 'click_at', x: 10, y: 20 }, { app: SETTINGS }],
  [{ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, { app: CHROME }],
  [{ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, { app: CHROME, title: 'Trash' }],
  [{ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, { app: CHROME, title: 'Bin' }],
  [{ type: 'zoom', x: 1, y: 2, w: 3, h: 4 }, { app: CHROME }],
  // typing
  [{ type: 'type', text: 'hello' }, { app: CHROME }],
  [{ type: 'type', text: 'hello', id: 'e2' }, { app: CHROME, target: target('textfield', 'Search') }],
  [{ type: 'type', text: 'secret', id: 'e2' }, { app: CHROME, target: target('password-field', 'Password') }],
  [{ type: 'type', text: 'secret' }, { app: CHROME, secure: true }],
  [{ type: 'set_value', id: 'e2', text: 'x' }, { app: CHROME, target: target('textfield', 'Name') }],
  [{ type: 'type', text: 'hi\nthere' }, { app: WHATSAPP }],
  [{ type: 'type', text: 'hi there' }, { app: WHATSAPP }],
  [{ type: 'click', id: 'e3' }, { app: WHATSAPP, target: target('button', '') }],
  [{ type: 'click', id: 'e3' }, { app: WHATSAPP, target: target('button', 'Attach') }],
  [{ type: 'click', id: 'e3' }, { app: CHROME, title: 'Gmail', target: target('button', '') }],
  // password apps and pages
  [{ type: 'click', id: 'e1' }, { app: app('Bitwarden', 'com.x8bit.bitwarden'), target: target('button', 'Unlock') }],
  [{ type: 'look' }, { app: app('KeePass', 'keepass2android.keepass2android') }],
  [{ type: 'click', id: 'e1' }, { app: app('Vault', 'com.example.vault') }],
  [{ type: 'click', id: 'e1' }, { app: CHROME, title: 'Bitwarden web vault', target: target('button', 'Open') }],
  [{ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, { app: CHROME, title: 'passwords.google.com' }],
  [{ type: 'zoom', x: 1, y: 2, w: 3, h: 4 }, { app: CHROME, title: 'Google Password Manager' }],
  // pay apps
  [{ type: 'click', id: 'e1' }, { app: app('Paytm', 'net.one97.paytm'), target: target('button', 'Scan') }],
  [{ type: 'click_at', x: 1, y: 2 }, { app: app('PhonePe', 'com.phonepe.app') }],
  [{ type: 'type', text: '500' }, { app: app('GPay', 'com.google.android.apps.nbu.paisa.user') }],
  [{ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, { app: app('BHIM', 'in.org.npci.upiapp') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: app('Amazon', 'in.amazon.mShop.android.shopping'), target: target('switch', 'Gift') }],
  [{ type: 'scroll', dir: 'down' }, { app: app('Paytm', 'net.one97.paytm') }],
  [{ type: 'scroll', dir: 'right', id: 'e9' }, { app: app('GPay', 'com.google.android.apps.nbu.paisa.user'), target: target('slider', 'Slide to pay') }],
  [{ type: 'focus', id: 'e9' }, { app: app('GPay', 'com.google.android.apps.nbu.paisa.user'), target: target('textfield', 'Amount') }],
  [{ type: 'click', id: 'e1' }, { app: app('SBI YONO', 'com.sbi.lotusintouch'), target: target('button', 'Open') }],
  [{ type: 'click', id: 'e1' }, { app: app('CRED', 'com.dreamplug.androidapp'), target: target('button', 'Open') }],
  [{ type: 'type', text: 'pip install requests' }, { app: app('Termux', 'com.termux') }],
  [{ type: 'type', text: 'sudo rm -rf /' }, { app: app('Termux', 'com.termux') }],
  [{ type: 'click_at', x: 1, y: 2 }, {}],
  [{ type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, { app: app('', '') }],
  [{ type: 'back' }, { app: app('Paytm', 'net.one97.paytm') }],
  // settings
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'Wi-Fi') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'Bluetooth') }],
  [{ type: 'toggle', id: 'e1', on: false }, { app: SETTINGS, target: target('switch', 'Dark mode') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'Reset Bluetooth') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'Location') }],
  [{ type: 'click', id: 'e1' }, { app: SETTINGS, target: target('button', 'Display') }],
  [{ type: 'click', id: 'e1' }, { app: SETTINGS, target: target('text', 'Display') }],
  [{ type: 'pick', id: 'e1', option: 'Auto' }, { app: SETTINGS, target: target('combobox', 'Theme') }],
  [{ type: 'type', text: 'wifi', id: 'e1' }, { app: SETTINGS, target: target('searchfield', 'Search settings') }],
  [{ type: 'type', text: 'x', id: 'e1' }, { app: SETTINGS, target: target('textfield', 'Device name') }],
  [{ type: 'focus', id: 'e1' }, { app: SETTINGS, target: target('textfield', 'Device name') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: app('System UI', 'com.android.systemui'), target: target('switch', 'Bluetooth') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: app('System UI', 'com.android.systemui'), target: target('switch', 'Airplane mode') }],
  [{ type: 'click', id: 'e1' }, { app: app('Permissions', 'com.google.android.permissioncontroller'), target: target('button', 'Allow') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'Install unknown apps') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'USB debugging') }],
  [{ type: 'toggle', id: 'e1', on: false }, { app: SETTINGS, target: target('switch', 'Play Protect') }],
  [{ type: 'toggle', id: 'e1', on: true }, { app: SETTINGS, target: target('switch', 'Buddy') }],
  [{ type: 'click', id: 'e1' }, { app: SETTINGS, target: target('button', 'Firewall') }],
  // install apps
  [{ type: 'click', id: 'e1' }, { app: app('Play Store', 'com.android.vending'), target: target('button', 'Open') }],
  [{ type: 'click', id: 'e1' }, { app: app('Installer', 'com.google.android.packageinstaller'), target: target('button', 'Next') }],
  [{ type: 'click', id: 'e1' }, { app: app('Installer', 'com.android.packageinstaller'), target: target('text', 'Next') }],
  // links
  [{ type: 'open_url', url: 'https://example.com' }, { app: CHROME }],
  [{ type: 'open_url', url: 'mailto:a@b.co' }, { app: CHROME }],
  [{ type: 'open_url', url: 'geo:0,0?q=pizza' }, { app: CHROME }],
  [{ type: 'open_url', url: 'tel:+911234567890' }, { app: CHROME }],
  [{ type: 'open_url', url: 'sms:+911234567890' }, { app: CHROME }],
  [{ type: 'open_url', url: 'whatsapp://send?phone=1' }, { app: CHROME }],
  [{ type: 'open_url', url: 'javascript:alert(1)' }, { app: CHROME }],
  [{ type: 'open_url', url: 'file:///sdcard/a.txt' }, { app: CHROME }],
  [{ type: 'open_url', url: 'not a link' }, { app: CHROME }],
  [{ type: 'open_url', url: 'https://bitwarden.com/x' }, { app: CHROME }],
  [{ type: 'open_url', url: 'https://vault.bitwarden.com/#/login' }, { app: CHROME }],
  [{ type: 'open_url', url: 'https://example.com/app.apk' }, { app: CHROME }],
  [{ type: 'open_url', url: 'https://example.com/a.zip?x=1' }, { app: CHROME }],
  [{ type: 'open_url', url: 'https://example.com/download?id=2' }, { app: CHROME }],
].map(([action, ctx]) => ({ action, ctx: { platform: 'android', ...ctx } }));

function buildRisk() {
  return RISK_CASES.map((c) => ({ ...c, expect: riskOf(c.action, c.ctx) }));
}

// ---- The screen as text ----

const rows = (n) => Array.from({ length: n }, (_, i) => el(`e${100 + i}`, 'row', `File ${i}`, { depth: 2, frame: { x: 0, y: 400 + i * 40, width: 1000, height: 36 } }));
const SCREENS = [
  ['a settings page with a switch and text', {
    app: { name: 'Settings' }, window: { title: 'Display' }, focused: 'e2', screen: { width: 1080, height: 2400, origin: { x: 0, y: 0 }, pointsPerPixel: 1 },
    elements: [
      el('e1', 'button', 'Back', { frame: { x: 0, y: 100, width: 120, height: 120 } }), el('e2', 'searchfield', 'Search settings', { value: 'dark', frame: { x: 140, y: 100, width: 800, height: 120 } }),
      el('e3', 'switch', 'Dark mode', { state: 'off', frame: { x: 900, y: 500, width: 140, height: 80 } }), el('e4', 'text', 'Display', { frame: { x: 40, y: 300, width: 300, height: 60 } }),
      el('e5', 'text', 'Colors and themes', { frame: { x: 40, y: 380, width: 600, height: 60 } }), el('e6', 'button', 'Font size', { state: 'disabled', frame: { x: 40, y: 700, width: 900, height: 90 } }),
    ],
  }],
  ['the same without a picture: no @x,y', {
    app: { name: 'Settings' }, window: { title: 'Display' }, focused: null,
    elements: [el('e1', 'button', 'Back'), el('e2', 'switch', 'Dark mode', { state: 'on' }), el('e3', 'text', 'Display')],
  }],
  ['a dialog and an open menu come first', {
    app: { name: 'Chrome' }, window: { title: 'Page' }, focused: null, dialog: 'Allow Chrome to send you notifications?',
    elements: [
      el('e1', 'button', 'Reload', { depth: 1 }), el('e2', 'dialog', 'Allow notifications?', { depth: 1 }), el('e3', 'button', 'Allow', { depth: 2 }), el('e4', 'button', 'Block', { depth: 2 }),
      el('e5', 'menu', '', { depth: 1 }), el('e6', 'menuitem', 'Share', { depth: 2 }), el('e7', 'text', 'A very long article title that goes on', { depth: 1 }),
    ],
  }],
  ['a password field never shows its value', {
    app: { name: 'Login' }, window: { title: 'Sign in' }, focused: 'e2',
    elements: [el('e1', 'textfield', 'Email', { value: 'a@b.co' }), el('e2', 'password-field', 'Password', { value: 'hunter2' }), el('e3', 'button', 'Sign in')],
  }],
  ['a long list is cut to thirty rows', {
    app: { name: 'Files' }, window: { title: 'Downloads' }, focused: null,
    elements: [el('e1', 'list', 'Files', { depth: 1 }), ...rows(45), el('e999', 'button', 'Done')],
  }],
  ['names and values are cut and flattened', {
    app: { name: 'Notes' }, window: { title: 'Note' }, focused: 'e1',
    elements: [el('e1', 'textarea', 'Body', { value: `${'word '.repeat(80)}\nsecond line` }), el('e2', 'button', `${'long name '.repeat(20)}`), el('e3', 'button', 'Say "hi"')],
  }],
  ['a button with no name says where it is', {
    app: { name: 'Chat' }, window: { title: 'Priya' }, focused: null,
    elements: [el('e1', 'group', 'Message bar', { depth: 1 }), el('e2', 'button', '', { depth: 2 }), el('e3', 'textfield', 'Message', { depth: 2 })],
  }],
  ['elements off the picture have no @x,y', {
    app: { name: 'Map' }, window: { title: 'Map' }, focused: null, screen: { width: 1080, height: 2400, origin: { x: 0, y: 0 }, pointsPerPixel: 1 },
    elements: [el('e1', 'button', 'Search', { frame: { x: 100, y: 100, width: 100, height: 100 } }), el('e2', 'button', 'Hidden', { frame: { x: 5000, y: 100, width: 100, height: 100 } }), el('e3', 'button', 'Own point', { at: { x: 10, y: 20 } })],
  }],
  ['nothing on the screen', { app: { name: 'Blank' }, window: { title: '' }, focused: null, elements: [] }],
  ['no app at all', {}],
  ['a hundred and sixty controls: the first hundred and fifty', {
    app: { name: 'Big' }, window: { title: 'Big' }, focused: null,
    elements: Array.from({ length: 160 }, (_, i) => el(`e${i + 1}`, 'button', `Button ${i + 1}`, { frame: { x: (i % 4) * 200, y: Math.floor(i / 4) * 50, width: 190, height: 40 } })),
  }],
];

function buildFormatScreen() {
  const out = [];
  for (const [name, observation] of SCREENS) {
    for (const coords of ['pixels', 'grid']) {
      for (const maxChars of [24000, 700]) out.push({ name, observation, coords, maxChars, expect: formatScreen(observation, maxChars, { version: 2, coords }) });
    }
  }
  return out;
}

// ---- The user turn of a step ----

const BASE_INPUT = { goal: 'Turn on dark mode', screen: 'App: Settings\nWindow: Display', step: 1, maxSteps: 10, jobId: 'job-12345678', platform: 'android', format: 2 };
const INPUTS = [
  ['the plainest', BASE_INPUT],
  ['the name, facts, a log, the last output and a note', {
    ...BASE_INPUT, userName: ' Priya ', facts: ['Likes dark mode.', '  ', 'Lives in Pune.'], log: ['1. open_app "Settings" → ok', '2. click e4 → ok'], lastOutput: 'x'.repeat(3000), note: 'No change on the screen.', step: 3,
  }],
  ['a picture in pixels', { ...BASE_INPUT, image: 'IMG', imageSize: { width: 1080, height: 2400 } }],
  ['a picture on the grid', { ...BASE_INPUT, image: 'IMG', imageSize: { width: 1080, height: 2400 }, coords: 'grid' }],
  ['a picture with no size', { ...BASE_INPUT, image: 'IMG' }],
  ['the screen and the job cannot close their own blocks', { ...BASE_INPUT, goal: 'x >>> y <<< z', screen: 'a <<<SCREEN b SCREEN>>>' }],
  ['more than forty log lines keep the last forty, each cut', { ...BASE_INPUT, log: Array.from({ length: 50 }, (_, i) => `${i}. ${'step '.repeat(100)}`) }],
  ['twenty-one facts keep the last twenty', { ...BASE_INPUT, facts: Array.from({ length: 21 }, (_, i) => `Fact ${i}`) }],
  ['no format: the old wording of the note', { ...BASE_INPUT, format: undefined }],
  ['no goal', { ...BASE_INPUT, goal: '  ' }],
  ['a goal that is too long', { ...BASE_INPUT, goal: 'g'.repeat(1001) }],
  ['a screen that is too long', { ...BASE_INPUT, screen: 's'.repeat(24001) }],
  ['a job id that is not valid', { ...BASE_INPUT, jobId: 'x' }],
  ['a step beyond the maximum', { ...BASE_INPUT, step: 11 }],
  ['a step that is not a whole number', { ...BASE_INPUT, step: 1.5 }],
].map(([name, input]) => ({ name, input }));

function buildAgentUser() {
  return INPUTS.map((c) => {
    try {
      const { system, user, image } = agentPrompt(c.input);
      return { ...c, expect: { user, image, systemIsPlatformPrompt: system.includes('Android phone') } };
    } catch (err) {
      return { ...c, expect: { error: { code: err.code, message: err.message } } };
    }
  });
}

// ---- Limits and the grid ----

function buildLimits() {
  const combos = [
    ['anthropic', 'claude-sonnet-4-5'], ['anthropic', 'claude-opus-4-1'], ['anthropic', 'claude-haiku-4-5'], ['anthropic', 'claude-3-5-sonnet'], ['anthropic', 'weird'],
    ['openai', 'gpt-5'], ['openai', 'gpt-5-mini'], ['openai', 'gpt-4.1'], ['openai', 'gpt-4o-mini'], ['openai', 'o3'], ['openai', 'davinci'],
    ['gemini', 'gemini-2.5-pro'], ['gemini', 'gemini-2.5-flash'], ['gemini', 'gemini-2.5-flash-lite'], ['gemini', 'palm'],
    ['groq', 'llama-3.3-70b'], ['claude-code', 'sonnet'], ['claude-code', 'opus'], ['claude-code', 'haiku'], ['claude-code', 'x'], ['', ''], [null, undefined],
  ];
  const limits = [{ maxSteps: 20, maxMs: 1, maxShots: 1 }, { maxSteps: 20, maxMs: 1, maxShots: 1, maxActions: 7 }, { maxSteps: 4, maxMs: 1, maxShots: 0, maxActions: 0 }, { maxSteps: 30, maxMs: 1, maxShots: 1, maxActions: 2.5 }];
  return {
    ranks: RANKS,
    rankOf: combos.map(([provider, model]) => ({ provider, model, rank: rankOf(provider, model) })),
    limitsFor: ['best', 'hard', 'ok', 'weak', 'nonsense', undefined].flatMap((rank) => [true, false].map((vision) => ({ rank, vision, limits: limitsFor(rank, { vision }) }))),
    warningFor: [
      { label: 'GPT-5 mini', rank: 'weak', vision: true }, { label: 'Llama', rank: 'weak', vision: false }, { label: 'Some model', rank: 'ok', vision: false },
      { label: 'Claude Sonnet', rank: 'best', vision: true }, { label: 'Gemini Pro', rank: 'ok', vision: true },
    ].map((info) => ({ info, warning: warningFor(info) })),
    maxActionsOf: limits.map((l) => ({ limits: l, max: maxActionsOf(l) })),
  };
}

function buildGrid() {
  const size = { width: 1080, height: 2400 };
  const actions = [
    { type: 'click_at', x: 0, y: 0 }, { type: 'click_at', x: 1000, y: 1000 }, { type: 'click_at', x: 500, y: 500, double: true }, { type: 'click_at', x: 333, y: 667 },
    { type: 'swipe', from: { x: 500, y: 800 }, to: { x: 500, y: 300 } }, { type: 'drag', from: { x: 100, y: 200 }, to: { x: 300, y: 400 } },
    { type: 'zoom', x: 400, y: 200, w: 300, h: 200 }, { type: 'zoom', x: 900, y: 900, w: 100, h: 100 }, { type: 'zoom', x: 900, y: 900, w: 200, h: 50 },
    { type: 'click_at', x: 1001, y: 5 }, { type: 'click_at', x: -1, y: 5 }, { type: 'swipe', from: { x: 1, y: 2 }, to: { x: 3, y: 1001 } }, { type: 'drag', from: { x: 1, y: 2 }, to: { x: 3, y: -4 } },
    { type: 'zoom', x: 10, y: 10, w: 0, h: 5 }, { type: 'scroll', dir: 'down' }, { type: 'click', id: 'e1' }, { type: 'back' },
  ];
  return {
    size,
    actions: actions.map((action) => ({ action, isGrid: isGridAction(action), error: gridError(action), pixels: gridToPixels(action, size) })),
    pixelsToGrid: [[0, 0], [540, 1200], [1079, 2399], [1080, 2400], [-5, 10], [100, 100]].map(([x, y]) => ({ x, y, grid: pixelsToGrid(x, y, size) })),
    otherSize: { size: { width: 720, height: 1280 }, pixels: gridToPixels({ type: 'click_at', x: 250, y: 750 }, { width: 720, height: 1280 }) },
  };
}

/** Every agent case, with the answers the JavaScript gives. */
async function buildAgentCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/agent/ and tools/agent-script.js. Do not edit: run npm run sync:android.',
    abilities: android,
    parseSteps: buildParseSteps(),
    stepReader: buildStepReader(),
    riskOf: buildRisk(),
    formatScreen: buildFormatScreen(),
    agentUser: buildAgentUser(),
    limits: buildLimits(),
    grid: buildGrid(),
    loop: await recordScripts(),
  };
}

module.exports = { buildAgentCases, REPLIES, READER_CASES, RISK_CASES, SCREENS, INPUTS };
