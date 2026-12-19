'use strict';

/**
 * Lowers the Mac's other sound while Buddy listens to a request, so that the music does not drown the person out, and puts
 * the exact volume back when the request has been recorded. Only while something is playing (any app but Buddy), never while
 * Buddy itself speaks (wake.js restores before it does), and never left low: the level is also kept in the settings file until
 * it is put back (a crash), a duck that is never restored ends by itself, and quitting puts it back at once.
 *
 * "Something is playing" is read from macOS's power assertions: coreaudiod holds one for each app that has the speakers open
 * (`pmset -g assertions`), made for that app's process; Buddy's own processes (its audio service too) are left out.
 */

const DUCK_SHARE = 0.25; // of the volume before
const MAX_DUCK_MS = 45_000; // a request is at most 30 s long; a duck is never longer than this

const GET_VOLUME = ['-e', 'set s to get volume settings', '-e', 'return ((output volume of s) as text) & "," & ((output muted of s) as text)'];
const setVolumeArgs = (level) => ['-e', `set volume output volume ${Math.max(0, Math.min(100, Math.round(level)))}`];

/** `pmset -g assertions`: whether an app that is not Buddy has an output device open (`own`: Buddy's process ids). */
function playingFromPmset(text, own) {
  const blocks = String(text || '').split(/\n(?=\s+pid \d+\()/);
  for (const block of blocks) {
    const device = /named: "com\.apple\.audio\.([^"]*?)\.context\.preventuseridlesleep"/.exec(block);
    if (!device || /microphone|input/i.test(device[1])) continue;
    const made = /Created for PID: (\d+)/.exec(block);
    if (made && !own.has(Number(made[1]))) return true;
  }
  return false;
}

/** The process ids under `root` (itself included) in `ps -A -o pid=,ppid=`'s answer. */
function descendantsOf(psText, root) {
  const children = new Map();
  for (const line of String(psText || '').split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (Number.isInteger(pid) && Number.isInteger(ppid)) children.set(ppid, [...(children.get(ppid) || []), pid]);
  }
  const found = new Set([root]);
  for (const pid of found) for (const child of children.get(pid) || []) found.add(child);
  return found;
}

/** Whether anything but Buddy is playing sound now. Never rejects: not knowing is "not playing". */
function systemAudioPlaying(execFile, ownPid = process.pid) {
  return async () => {
    try {
      const [{ stdout: pmset }, { stdout: ps }] = await Promise.all([
        execFile('/usr/bin/pmset', ['-g', 'assertions']),
        execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=']),
      ]);
      return playingFromPmset(pmset, descendantsOf(ps, ownPid));
    } catch {
      return false;
    }
  };
}

function createDuck({
  osascript, osascriptSync = null, playing, store, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let saved = null; // the volume before the duck
  let ducked = null; // the level it was lowered to
  let timer = null;
  let queue = Promise.resolve(); // one change of the volume at a time, in order: a restore waits for a lower still running

  const enabled = () => store.get('lowerSoundOn') !== false;
  const inOrder = (work) => {
    const run = queue.then(work, work);
    queue = run.catch(() => {});
    return run.catch(() => {}); // the volume is never worth an error to the caller
  };

  async function volume() {
    const [level, muted] = String((await osascript(GET_VOLUME)).stdout ?? '').trim().split(',');
    const n = Number(level);
    return Number.isFinite(n) && level !== '' ? { level: n, muted: muted === 'true' } : null; // "missing value": no volume control
  }

  async function putBack() {
    clearTimer(timer);
    timer = null;
    if (saved === null) return;
    const [target, mine] = [saved, ducked];
    saved = null;
    ducked = null;
    try {
      const now = await volume().catch(() => null);
      if (!now || now.level === mine) await osascript(setVolumeArgs(target)); // changed meanwhile by the person: theirs stays
    } finally {
      store.set({ duckRestore: null });
    }
  }

  return {
    /** Lower the volume to a quarter, if something plays; once. */
    lower: () => inOrder(async () => {
      if (saved !== null || !enabled() || !(await playing())) return;
      const now = await volume();
      if (!now || now.muted) return;
      saved = now.level;
      ducked = Math.round(now.level * DUCK_SHARE);
      store.set({ duckRestore: saved });
      await osascript(setVolumeArgs(ducked));
      timer = setTimer(() => { putBack().catch(() => {}); }, MAX_DUCK_MS);
      timer?.unref?.();
    }),
    /** Put the volume back, whatever happened (a request recorded, a stop, an error); nothing lowered is nothing to do. */
    restore: () => inOrder(putBack),
    /** Quitting: at once, without waiting for anything. */
    restoreSync() {
      if (saved === null || !osascriptSync) return;
      const [target, mine] = [saved, ducked];
      saved = null;
      ducked = null;
      try {
        const [level] = String(osascriptSync(GET_VOLUME) ?? '').trim().split(','); // osascriptSync: the answer as text
        if (!Number.isFinite(Number(level)) || level === '' || Number(level) === mine) osascriptSync(setVolumeArgs(target));
      } catch { /* the volume stays as it is */ }
      store.set({ duckRestore: null });
    },
    /** Starting up: a volume that a crash left lowered is put back. */
    recover: () => inOrder(async () => {
      const level = store.get('duckRestore');
      if (!Number.isFinite(level)) return;
      store.set({ duckRestore: null });
      await osascript(setVolumeArgs(level));
    }),
  };
}

module.exports = { createDuck, systemAudioPlaying, playingFromPmset, descendantsOf, DUCK_SHARE, MAX_DUCK_MS };
