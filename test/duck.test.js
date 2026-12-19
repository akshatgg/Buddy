'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDuck, playingFromPmset, descendantsOf, DUCK_SHARE, MAX_DUCK_MS } = require('../src/main/duck');

/** A duck over a fake Mac: its volume (and mute), what it is told, whether something plays, and a manual timer. */
function setup({ volume = 80, muted = false, playing = true, lowerSoundOn, saved = null } = {}) {
  const mac = { volume, muted, calls: [], playing };
  const settings = { ...(lowerSoundOn === undefined ? {} : { lowerSoundOn }), duckRestore: saved };
  const store = { get: (k) => settings[k], set: (patch) => Object.assign(settings, patch) };
  const timers = [];
  const osascript = async (args) => {
    const text = args.join(' ');
    const set = /set volume output volume (\d+)/.exec(text);
    if (set) { mac.volume = Number(set[1]); mac.calls.push(['set', mac.volume]); return { stdout: '' }; }
    mac.calls.push(['get']);
    return { stdout: `${mac.volume},${mac.muted}\n` };
  };
  const sync = [];
  const duck = createDuck({
    osascript, osascriptSync: (args) => { sync.push(args.join(' ')); const m = /output volume (\d+)/.exec(args.join(' ')); if (m) { mac.volume = Number(m[1]); return ''; } return `${mac.volume},${mac.muted}`; },
    playing: async () => mac.playing, store, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
  });
  return { duck, mac, settings, timers, sync };
}

test('while something plays, listening lowers the volume to a quarter, and the exact old level comes back', async () => {
  const s = setup({ volume: 80 });
  await s.duck.lower();
  assert.strictEqual(s.mac.volume, 20);
  assert.strictEqual(DUCK_SHARE, 0.25);
  assert.strictEqual(s.settings.duckRestore, 80, 'kept on disk, so that a crash cannot leave it low');
  await s.duck.restore();
  assert.strictEqual(s.mac.volume, 80);
  assert.strictEqual(s.settings.duckRestore, null);
  const odd = setup({ volume: 37 });
  await odd.duck.lower();
  await odd.duck.restore();
  assert.strictEqual(odd.mac.volume, 37);
});

test('nothing playing, muted, or the setting off: the volume is left alone', async () => {
  for (const options of [{ playing: false }, { muted: true }, { lowerSoundOn: false }]) {
    const s = setup(options);
    await s.duck.lower();
    await s.duck.restore();
    assert.deepStrictEqual(s.mac.calls.filter((c) => c[0] === 'set'), [], JSON.stringify(options));
    assert.strictEqual(s.mac.volume, 80);
  }
});

test('lowering twice is one duck, and restoring with nothing lowered does nothing', async () => {
  const s = setup({ volume: 60 });
  await s.duck.restore();
  await s.duck.lower();
  await s.duck.lower();
  assert.strictEqual(s.mac.volume, 15, 'not a quarter of a quarter');
  await s.duck.restore();
  await s.duck.restore();
  assert.strictEqual(s.mac.volume, 60);
  assert.deepStrictEqual(s.mac.calls.filter((c) => c[0] === 'set'), [['set', 15], ['set', 60]]);
});

test('a volume the person changed during the duck is theirs: it is not put back over it', async () => {
  const s = setup({ volume: 80 });
  await s.duck.lower();
  s.mac.volume = 50; // they turned it up themselves
  await s.duck.restore();
  assert.strictEqual(s.mac.volume, 50);
  assert.strictEqual(s.settings.duckRestore, null);
});

test('a restore that comes right after a lower waits for it, so the volume is never left low', async () => {
  const s = setup({ volume: 70 });
  const lowering = s.duck.lower();
  const restoring = s.duck.restore();
  await Promise.all([lowering, restoring]);
  assert.strictEqual(s.mac.volume, 70);
});

test('a duck that is never restored ends by itself after the longest listening', async () => {
  const s = setup({ volume: 70 });
  await s.duck.lower();
  assert.strictEqual(s.timers[0].ms, MAX_DUCK_MS);
  await s.timers[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(s.mac.volume, 70);
});

test('quitting puts it back at once, without waiting; starting up puts back what a crash left low', async () => {
  const s = setup({ volume: 80 });
  await s.duck.lower();
  s.duck.restoreSync();
  assert.strictEqual(s.mac.volume, 80);
  assert.strictEqual(s.settings.duckRestore, null);
  const crashed = setup({ volume: 20, saved: 80 });
  await crashed.duck.recover();
  assert.strictEqual(crashed.mac.volume, 80);
  assert.strictEqual(crashed.settings.duckRestore, null);
  const fine = setup({ volume: 20 });
  await fine.duck.recover();
  assert.deepStrictEqual(fine.mac.calls, []);
});

test('a Mac that cannot be asked or told (no volume control) is left alone without an error', async () => {
  const store = { get: () => undefined, set: () => {} };
  const duck = createDuck({ osascript: async () => { throw new Error('no'); }, playing: async () => true, store });
  await duck.lower();
  await duck.restore();
  const odd = createDuck({ osascript: async () => ({ stdout: 'missing value,missing value' }), playing: async () => true, store });
  await odd.lower();
  await odd.restore();
});

const PMSET = (blocks) => `Assertion status system-wide:\n   UserIsActive 1\nListed by owning process:\n${blocks.join('\n')}\n`;
const block = (pid, device, madeFor, resources) => `   pid 584(coreaudiod): [0x0003] 00:02:42 PreventUserIdleSystemSleep named: "com.apple.audio.${device}.context.preventuseridlesleep"  \n\tCreated for PID: ${madeFor}. \n\tResources: ${resources}`;

test('playing: an app that is not Buddy holds the speakers; a microphone alone, or only Buddy itself, is not playing', () => {
  const own = new Set([100, 101]);
  assert.strictEqual(playingFromPmset(PMSET([block(584, 'BuiltInSpeakerDevice', 1504, 'BuiltInSpeakerDevice')]), own), true);
  assert.strictEqual(playingFromPmset(PMSET([block(584, 'BuiltInSpeakerDevice', 101, 'audio-out BuiltInSpeakerDevice')]), own), false);
  assert.strictEqual(playingFromPmset(PMSET([block(584, 'BuiltInMicrophoneDevice', 1504, 'audio-in BuiltInMicrophoneDevice')]), own), false);
  assert.strictEqual(playingFromPmset(PMSET([block(584, 'BuiltInSpeakerDevice', 101, 'audio-out'), block(584, 'AirPodsDevice', 1504, 'audio-out')]), own), true);
  assert.strictEqual(playingFromPmset('Assertion status system-wide:\n   UserIsActive 1\n', own), false);
  assert.strictEqual(playingFromPmset('', own), false);
});

test("Buddy's own processes are the main one and what it started, however deep", () => {
  const ps = '  1 0\n 100 1\n 101 100\n 102 101\n 200 1\n 201 200\n';
  assert.deepStrictEqual([...descendantsOf(ps, 100)].sort(), [100, 101, 102]);
  assert.deepStrictEqual([...descendantsOf('', 100)], [100]);
});
