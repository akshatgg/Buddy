'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsApps } = require('../src/main/windows-apps');
const { BuddyError } = require('../shared/errors');

const LIST = [
  { name: 'Notepad', id: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
  { name: 'Google Chrome', id: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { name: 'Visual Studio Code', id: 'Microsoft.VisualStudioCode' },
  { name: 'Spotify', id: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
  { name: 'Uninstall Foo', id: 'C:\\foo\\unins000.exe' },
  { name: 'Buddy', id: 'com.akshatgg.buddy' },
  { name: 'Calculator', id: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' },
  { name: 'Calendar', id: 'Microsoft.WindowsCalendar_8wekyb3d8bbwe!App' },
];

function make(over = {}) {
  const calls = [];
  let t = 0;
  const helper = {
    calls,
    async call(cmd, args) {
      calls.push([cmd, args]);
      if (cmd === 'apps') {
        if (over.failApps) throw new BuddyError('timeout', 'slow');
        return { apps: over.list || LIST };
      }
      if (cmd === 'openApp') {
        if (over.failOpen) throw new BuddyError('open_failed', "I couldn't open that app.");
        return { ok: true };
      }
      return {};
    },
  };
  const apps = createWindowsApps({ helper, now: () => t });
  return { apps, helper, calls, clock: (ms) => { t = ms; } };
}

test('find: nothing is known before the list is read, then the Start menu apps are', async () => {
  const { apps } = make();
  assert.deepStrictEqual(apps.find('notepad'), { kind: 'none', line: "I couldn't find notepad on this PC." });
  await apps.warm();
  assert.deepStrictEqual(apps.find('notepad'), { kind: 'one', app: { name: 'Notepad', path: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' } });
});

test('find: aliases (chrome, vs code, explorer), and no uninstallers or Buddy itself', async () => {
  const { apps } = make();
  await apps.warm();
  assert.strictEqual(apps.find('chrome').app.name, 'Google Chrome');
  assert.strictEqual(apps.find('VS Code').app.name, 'Visual Studio Code');
  assert.strictEqual(apps.find('spotify').app.name, 'Spotify');
  assert.deepStrictEqual(apps.list().map((a) => a.name).filter((n) => /uninstall|buddy/i.test(n)), []);
});

test('find: an app that is not there, and a name that fits two, say so in a line', async () => {
  const { apps } = make();
  await apps.warm();
  assert.strictEqual(apps.find('photoshop').kind, 'none');
  assert.strictEqual(apps.find('photoshop').line, "I couldn't find photoshop on this PC.");
  const two = apps.find('cal');
  assert.notStrictEqual(two.kind, 'one');
  assert.match(two.line, /Which one: Calculator or Calendar\?|lots of apps/);
});

test('the list is read once, kept for 10 minutes, then read again in the background', async () => {
  const { apps, calls, clock } = make();
  await apps.warm();
  apps.find('notepad');
  apps.find('spotify');
  assert.strictEqual(calls.filter((c) => c[0] === 'apps').length, 1);
  clock(11 * 60_000);
  assert.strictEqual(apps.find('notepad').kind, 'one'); // answered at once with what is known
  await apps.warm();
  assert.strictEqual(calls.filter((c) => c[0] === 'apps').length, 2);
});

test('a list that could not be read keeps what was known and is asked again in 30 seconds', async () => {
  const bad = make({ failApps: true });
  await bad.apps.warm();
  assert.deepStrictEqual(bad.apps.list(), []);
  bad.clock(20_000);
  bad.apps.list();
  assert.strictEqual(bad.calls.filter((c) => c[0] === 'apps').length, 1);
  bad.clock(31_000);
  bad.apps.list();
  assert.strictEqual(bad.calls.filter((c) => c[0] === 'apps').length, 2);
});

test('open: the helper opens it by its id; "" when it opened, the reason when not', async () => {
  const ok = make();
  assert.strictEqual(await ok.apps.open('Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'), '');
  assert.deepStrictEqual(ok.calls.at(-1), ['openApp', { id: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' }]);
  const bad = make({ failOpen: true });
  assert.strictEqual(await bad.apps.open('x'), "I couldn't open that app.");
});
