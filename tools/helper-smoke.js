'use strict';

/**
 * A first check of the native helper on a new computer, before Buddy itself: starts bin/buddy-helper (bin\buddy-helper.exe
 * on Windows), asks it ping, frontmost and permissions, and prints its answers and the apps it says are in front for
 * 10 seconds. Click between a few apps meanwhile: each one should be named. It sends no keys and leaves the
 * clipboard alone.
 *
 *   npm run build:native
 *   node tools/helper-smoke.js
 *
 * With --agent it also checks the agent's hands in TextEdit (it opens a small text file there, and closes what it
 * opened): the stale check after a window moves and after 8 more looks, insertText with its read-back, the setValue
 * read-back, the click hit test, settle (idle, after a change, and that other calls are not held up) and the region
 * screenshot. Needs Accessibility (and Screen Recording for the picture parts) for the terminal, and moving the window
 * uses System Events; a part that cannot run says SKIP. Exit code 1 when a part fails.
 *
 *   node tools/helper-smoke.js --agent
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Helper } = require('../src/main/helper');
const { helperFile } = require('../src/main/platform');

const WATCH_MS = 10_000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function textEditPid() {
  try {
    return Number(execFileSync('pgrep', ['-x', 'TextEdit']).toString().trim().split('\n')[0]) || 0;
  } catch {
    return 0;
  }
}

/** The process that owns the topmost window at a screen point (0 when none): a real click there lands on it. */
function topOwnerAt(x, y) {
  const script = `ObjC.import('CoreGraphics');
    const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
    const hit = list.find((w) => { const b = w.kCGWindowBounds; return ${x} >= b.X && ${x} < b.X + b.Width && ${y} >= b.Y && ${y} < b.Y + b.Height && w.kCGWindowAlpha > 0; });
    hit ? hit.kCGWindowOwnerPID : 0`;
  try {
    return Number(execFileSync('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 8000 }).toString().trim()) || 0;
  } catch {
    return 0;
  }
}

/** The agent's hands, in TextEdit. Returns the number of parts that failed. */
async function checkAgentHands(helper, permissions) {
  let failed = 0;
  const report = (name, ok, detail = '') => {
    if (ok === null) console.log(`[agent] SKIP ${name} ${detail}`);
    else if (ok) console.log(`[agent] PASS ${name} ${detail}`);
    else { failed += 1; console.log(`[agent] FAIL ${name} ${detail}`); }
  };
  const errorOf = async (promise) => promise.then(() => null, (err) => err);
  if (!permissions.accessibility) { report('all of it', null, 'needs Accessibility permission'); return 0; }

  const wasRunning = textEditPid() > 0;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-smoke-')), 'buddy-smoke.txt');
  fs.writeFileSync(file, 'start\n');
  execFileSync('open', ['-a', 'TextEdit', file]);
  let pid = 0;
  let tree;
  for (let i = 0; i < 30 && !(tree && tree.title === 'buddy-smoke.txt'); i += 1) {
    await sleep(250);
    pid = textEditPid();
    if (pid) tree = await helper.call('axTree', { pid });
  }
  if (!tree || tree.title !== 'buddy-smoke.txt') { report('TextEdit', false, 'did not open the file'); return failed; }
  const area = (t) => t.nodes.find((n) => n.role === 'AXTextArea');
  let look = tree;

  // insertText: into the focused field of an id, through Accessibility, read back.
  const inserted = await helper.call('insertText', { pid, gen: look.gen, id: area(look).id, text: 'hello world ' });
  look = await helper.call('axTree', { pid });
  report('insertText via ax, verified', inserted.via === 'ax' && inserted.verified === true && area(look).value.includes('hello world '), JSON.stringify(inserted));
  const again = await helper.call('insertText', { pid, text: 'hello world ', id: null }); // the same text a second time is a second text (a null id is no id)
  look = await helper.call('axTree', { pid });
  report('insertText the same text again lands again', again.verified === true && (area(look).value.match(/hello world /g) || []).length === 2, JSON.stringify(again));

  // setValue: replaced and read back.
  const set = await helper.call('axAct', { pid, gen: look.gen, id: area(look).id, op: 'setValue', value: 'replaced text' });
  look = await helper.call('axTree', { pid });
  report('setValue replaces and reads back', set.ok === true && set.verified === true && area(look).value === 'replaced text', JSON.stringify(set));

  // The click hit test: a left click on a button goes through Accessibility (when that app's window is on top there), a click on a text field and a right click are real.
  const f = area(look).frame;
  const inside = { x: f.x + 40, y: f.y + 40, pid };
  // Real clicks only where the TextEdit window really is on top: never into something else on the screen.
  if (topOwnerAt(inside.x, inside.y) === pid) {
    const left = await helper.call('click', inside);
    report('click on a text field is a real click (the cursor goes where it was clicked)', left.via === 'mouse', JSON.stringify(left));
    const right = await helper.call('click', { ...inside, right: true });
    await helper.call('keys', { pid, combo: 'escape' }); // closes the menu a right click opens
    report('right click is a real click', right.via === 'mouse', JSON.stringify(right));
    const bare = await helper.call('click', { x: inside.x, y: inside.y });
    report('click without a pid is a real click', bare.via === 'mouse', JSON.stringify(bare));
  } else {
    report('real clicks', null, 'the TextEdit window is not on top there');
  }
  // Settle: nothing happening, then something, and other calls are not held up.
  await sleep(700); // the menu of the right click is gone by now
  await helper.call('settle', { pid, timeoutMs: 600 });
  const idle = await helper.call('settle', { pid, timeoutMs: 400 });
  report('settle with nothing happening times out', idle.changed === false && idle.ms >= 380 && idle.ms < 1500, JSON.stringify(idle));
  await helper.call('keys', { pid, combo: 'cmd+n' }); // a new window
  const moved = await helper.call('settle', { pid, timeoutMs: 2000 });
  report('settle after a new window says changed', moved.changed === true && moved.ms < 2000, JSON.stringify(moved));
  const waiting = helper.call('settle', { pid, timeoutMs: 1000 });
  const started = Date.now();
  await helper.call('ping');
  const pingMs = Date.now() - started;
  await waiting;
  report('a call is not held up by settle', pingMs < 300, `ping took ${pingMs} ms`);
  const inNew = await helper.call('insertText', { pid, text: 'abc\ndef' });
  report('insertText with a new line, in the new window', inNew.verified === true, JSON.stringify(inNew));
  // The close button of the new window, by point: a button, so through Accessibility. The window has text, so it asks what to do.
  const fresh = await helper.call('axTree', { pid });
  const close = fresh.nodes.find((n) => n.subrole === 'AXCloseButton' && n.frame);
  if (close) {
    const cf = close.frame;
    const at = { x: cf.x + cf.width / 2, y: cf.y + cf.height / 2 };
    if (topOwnerAt(at.x, at.y) === pid) {
      const pressed = await helper.call('click', { ...at, pid });
      report('click on a button by point uses Accessibility', pressed.via === 'ax' && pressed.role === 'AXButton', JSON.stringify(pressed));
    } else {
      report('click on a button by point', null, 'the TextEdit window is not on top there');
      await helper.call('keys', { pid, combo: 'cmd+w' });
    }
  } else {
    report('click on a button by point', null, 'no close button in the window');
    await helper.call('keys', { pid, combo: 'cmd+w' });
  }
  await sleep(500);
  const sheet = await helper.call('axTree', { pid });
  const discard = sheet.nodes.find((n) => n.role === 'AXButton' && /^(Delete|Don.t Save)$/.test(n.name));
  if (discard) await helper.call('axAct', { pid, gen: sheet.gen, id: discard.id, op: 'press' });
  await sleep(400);

  // The region picture: the same answer as screenshotScreen, zoomed.
  if (permissions.screenRecording) {
    const shot = await helper.call('screenshotRegion', { x: 100, y: 100, w: 50, h: 30 });
    const mapped = shot.origin.x === 100 && shot.origin.y === 100 && Math.abs(shot.pointsPerPixel - 50 / shot.width) < 1e-9;
    report('screenshotRegion zooms and maps back', shot.width === 200 && shot.height === 120 && mapped && shot.image.length > 100, `${shot.width}x${shot.height}, ${shot.pointsPerPixel} points a pixel`);
    const bad = await errorOf(helper.call('screenshotRegion', { x: 100, y: 100, w: 0, h: 30 }));
    report('screenshotRegion refuses an empty region', bad && bad.code === 'bad_request', bad ? bad.code : 'no error');
  } else {
    report('screenshotRegion', null, 'needs Screen Recording permission');
  }

  // The stale check: after 8 more looks, and after the window moves.
  const first = await helper.call('axTree', { pid });
  const target = area(first);
  for (let i = 0; i < 8; i += 1) await helper.call('axTree', { pid });
  const old = await errorOf(helper.call('axAct', { pid, gen: first.gen, id: target.id, op: 'focus' }));
  report('an id from before the last 8 looks is stale', old && old.code === 'stale_id', old ? old.message : 'no error');
  const second = await helper.call('axTree', { pid });
  for (let i = 0; i < 3; i += 1) await helper.call('axTree', { pid });
  const kept = await errorOf(helper.call('axAct', { pid, gen: second.gen, id: area(second).id, op: 'focus' }));
  report('an id from an earlier look still works', kept === null, kept ? kept.message : '');
  try {
    execFileSync('osascript', ['-e', 'tell application "System Events" to tell process "TextEdit" to set position of window 1 to {330, 240}'], { timeout: 8000 });
    await sleep(300);
    const stale = await errorOf(helper.call('axAct', { pid, gen: second.gen, id: area(second).id, op: 'focus' }));
    report('an id is stale after its window moved', stale && stale.code === 'stale_id', stale ? stale.message : 'no error');
    const fresh = await helper.call('axTree', { pid });
    const works = await errorOf(helper.call('axAct', { pid, gen: fresh.gen, id: area(fresh).id, op: 'focus' }));
    report('a new look works after the move', works === null, works ? works.message : '');
  } catch {
    report('stale after a window moves', null, 'could not move the window (System Events)');
  }

  // Put it back: close the file, and quit TextEdit when it was not running before.
  await helper.call('keys', { pid, combo: 'cmd+w' });
  await sleep(400);
  if (!wasRunning) await helper.call('keys', { pid, combo: 'cmd+q' });
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  return failed;
}

async function main() {
  const binPath = path.join(__dirname, '..', 'bin', helperFile);
  console.log(`[smoke] starting ${binPath}`);
  const helper = new Helper({ binPath });
  helper.on('frontApp', (app) => console.log(`[smoke] in front: ${app.name || '(no name)'} (${app.bundleId}, pid ${app.pid})`));
  helper.start();
  let failed = false;
  for (const cmd of ['ping', 'frontmost', 'permissions']) {
    try {
      console.log(`[smoke] ${cmd}: ${JSON.stringify(await helper.call(cmd))}`);
    } catch (err) {
      console.log(`[smoke] ${cmd} failed: ${err.code}: ${err.message}`);
      failed = true;
    }
  }
  if (process.argv.includes('--agent')) {
    const permissions = await helper.call('permissions');
    try {
      const bad = await checkAgentHands(helper, permissions);
      if (bad > 0) failed = true;
    } catch (err) {
      console.log(`[agent] FAIL the checks stopped: ${err.code}: ${err.message}`);
      failed = true;
    }
  }
  if (!process.argv.includes('--agent')) {
    console.log(`[smoke] now click between a few apps for ${WATCH_MS / 1000} seconds; each one should be named above`);
    await sleep(WATCH_MS);
  }
  helper.stop();
  console.log(failed ? '[smoke] the helper did not answer everything: see above' : '[smoke] the helper answers');
  process.exitCode = failed ? 1 : 0;
}

main();
