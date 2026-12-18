'use strict';

/**
 * Buddy's natural voice as the rest of main uses it: say(text) makes the line chunk by chunk in the voice worker (tts.js) and
 * has the ear page play each chunk as it arrives (natural-play.js), so the first sound comes before the line is made. It
 * answers { used: false } when the line was not spoken at all (the voice is off, its model is not there, the worker is given
 * up or failed before any sound): the caller then speaks it with the system voice, exactly as before. { used: true } is a line
 * that was spoken, or stopped on purpose; { used: true, gone: true } the ear page went. It also gets the model in the
 * background and words where that stands for Settings.
 */

const { chunkText } = require('../../shared/tts-chunks');
const { ttsVoice, isTtsVoice } = require('../../shared/tts-model');

const AUDIO_MS = (samples, rate) => Math.round((samples.byteLength / 4 / rate) * 1000);
const RETRY_MS = 24 * 60 * 60 * 1000; // a download that failed is not tried again by itself for a day
const CACHE_LINE_MS = 30000; // a fixed line that takes longer than this to make is given up
const CACHE_WAIT_MS = 2000; // while the person's own line is being made, the cache waits this long and looks again
const RATE = 24000;

function createNaturalVoice({
  ear, tts, model, enabled, voice, now = Date.now, log = console.log,
  // The sound of Buddy's fixed lines (line-cache.js) and which lines they are: played at once, never made while the person waits.
  cache = null, fixedLines = [],
  // Where a failed download is kept ({ at, kind } or null), so that a restart does not start 350 MB over: { get, set }.
  failures = null,
  wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); }),
}) {
  let logged = false; // the time to the first sound is logged once per run
  let filling = false;
  const listeners = [];
  const fixed = new Set(fixedLines);
  const changed = () => { for (const fn of listeners) { try { fn(); } catch { /* a closed Settings */ } } };

  tts.onGiveUp?.((reason) => {
    // A worker that cannot load the model: the files are damaged, and nothing will ever repair them but a new download (which waits
    // out the backoff, or is asked for by switching the voice off and on in Settings).
    if (reason === 'load') {
      model.remove?.();
      failures?.set({ at: now(), kind: 'other' });
      tts.reset?.();
    }
    changed(); // Settings says it stopped working
  });
  tts.onReady?.(() => { fill(); });

  const usable = () => enabled() === true && model.ready() && tts.available();
  const voiceId = (chosen) => ttsVoice(isTtsVoice(chosen) ? chosen : voice()).id;

  function logFirst(startedAt, asked, detail) {
    if (logged || !Number.isFinite(startedAt)) return;
    logged = true;
    log(`[buddy] natural voice: first sound ${Math.max(0, startedAt - asked)} ms after the line was asked for (${detail})`);
  }

  /** A fixed line that is in the cache: its sound goes to the ear page as one chunk, with no worker at all. */
  async function playCached(pcm, asked) {
    const id = tts.newId();
    const played = ear.call('say', { natural: { job: id } });
    ear.pcm({ job: id, seq: 0, samples: pcm, rate: RATE }).catch(() => {});
    ear.pcm({ job: id, end: true }).catch(() => {});
    const r = await played;
    if (r && r.natural === 'failed') return { used: false };
    if (r && !r.stopped && !r.gone) logFirst(r.startedAt, asked, 'from the cache');
    return r && r.gone ? { used: true, gone: true } : { used: true };
  }

  async function say(text, chosen) {
    if (!usable()) return { used: false };
    const chunks = chunkText(text);
    if (!chunks.length) return { used: true };
    const asked = now();
    if (fixed.has(String(text).trim())) {
      // A line that is always the same is played from the cache. Until it is there the system voice says it, so that it is never
      // late (making it would take longer than the quarter of a second it may); the worker is told to make it for next time.
      const pcm = cache ? await cache.get(voiceId(chosen), String(text).trim()) : null;
      if (pcm) return playCached(pcm, asked);
      if (tts.loaded()) fill();
      else tts.warm();
      return { used: false };
    }
    const cold = !tts.loaded();
    let first = null; // the first chunk's making time and length, for the one log line
    let job = null;
    const send = (m) => { ear.pcm({ job: job.id, ...m }).catch(() => {}); };
    job = tts.speak({ chunks, sid: ttsVoice(voiceId(chosen)).sid, speed: 1 }, {
      onPcm: (m) => {
        if (!first) first = { made: m.ms, audio: AUDIO_MS(m.samples, m.rate) };
        send({ seq: m.seq, samples: m.samples, rate: m.rate });
      },
      onDone: () => send({ end: true }),
      onError: () => send({ fail: true }),
    });
    if (!job) return { used: false };
    let r;
    try {
      r = await ear.call('say', { natural: { job: job.id } });
    } finally {
      job.cancel(); // a line that ended (done, stopped, gone) makes nothing more; one that finished is already gone
    }
    if (r && r.natural === 'failed') return { used: false };
    if (r && !r.stopped && !r.gone) {
      logFirst(r.startedAt, asked, `${cold ? 'worker cold: started for this line' : 'worker warm'}, ${chunks.length} chunk${chunks.length === 1 ? '' : 's'}${first ? `, first chunk ${first.made} ms for ${first.audio} ms of speech` : ''}`);
    }
    return r && r.gone ? { used: true, gone: true } : { used: true };
  }

  /** The sound of one fixed line, made by the worker at low priority; null when it fails. */
  function makeLine(text, sid) {
    return new Promise((resolve) => {
      const parts = [];
      const timer = setTimeout(() => resolve(null), CACHE_LINE_MS);
      timer.unref?.();
      const end = (value) => { clearTimeout(timer); resolve(value); };
      const job = tts.speak({ chunks: chunkText(text), sid, speed: 1, low: true }, {
        onPcm: (m) => { parts[m.seq] = new Float32Array(m.samples); },
        onDone: () => {
          const got = parts.filter(Boolean);
          const all = new Float32Array(got.reduce((n, p) => n + p.length, 0));
          let at = 0;
          for (const p of got) { all.set(p, at); at += p.length; }
          end(all.length ? all.buffer : null);
        },
        onError: () => end(null),
      });
      if (!job) end(null);
    });
  }

  /** Makes the sound of every fixed line in the current voice that is not cached yet, one at a time, never while the person's own line is being made. */
  async function fill() {
    if (filling || !cache || !fixed.size || !usable() || !tts.loaded()) return;
    filling = true;
    try {
      const id = voiceId(null);
      const { sid } = ttsVoice(id);
      for (const line of fixed) {
        if (!(await cache.get(id, line))) {
          while (tts.busy()) await wait(CACHE_WAIT_MS);
          if (!usable() || !tts.loaded()) return;
          const pcm = await makeLine(line, sid);
          if (pcm) await cache.put(id, line, pcm);
        }
      }
    } catch { /* made again next time */ } finally {
      filling = false;
    }
  }

  function section() {
    const on = enabled() === true;
    if (!on) return { on: false, state: 'off', percent: null, line: '' };
    if (!tts.available() && model.ready()) {
      return { on: true, state: 'broken', percent: 100, line: 'The natural voice stopped working. Buddy uses your system voice until it restarts.' };
    }
    let state = model.state();
    const percent = model.percent();
    if (state === 'missing' && failures?.get()) state = 'failed'; // failed on an earlier run
    if (state === 'ready') return { on: true, state, percent: 100, line: '' };
    if (state === 'getting') return { on: true, state, percent, line: `Getting the natural voice… ${percent}%` };
    if (state === 'unpacking') return { on: true, state, percent, line: 'Getting the natural voice… almost done' };
    if (state === 'failed') return { on: true, state, percent, line: "Couldn't get the natural voice. Buddy uses your system voice. Switch it off and on to try again." };
    return { on: true, state: 'missing', percent: null, line: '' };
  }

  return {
    usable,
    say,
    fill,
    /** Buddy stop: nothing more is made. (The ear page stops its own sound: ear.stop().) */
    stop: () => tts.cancelAll(),
    /** Loads the worker now, so that the next line starts at once. */
    warm() {
      if (enabled() === true && model.ready()) tts.warm();
    },
    /** Buddy is off or the voice is switched off: the worker (400 MB) goes. */
    sleep: () => tts.close(),
    /**
     * Downloads the model in the background when the voice is on and it is not there. A download that failed is not started again by
     * itself for a day, and one that did not match its checksum never is (forgetFailure() lets it).
     */
    getModel() {
      if (enabled() !== true || model.ready()) return;
      const state = model.state();
      if (state === 'getting' || state === 'unpacking') return;
      const failure = failures?.get();
      if (failure && (failure.kind === 'checksum' || now() - failure.at < RETRY_MS)) return;
      let told = -1;
      model.ensure({ onProgress: (p) => { if (p !== told) { told = p; changed(); } } }).then(() => {
        failures?.set(null);
        tts.reset?.();
        changed();
      }).catch((err) => {
        log(`[buddy] natural voice: could not get it (${err.code || err.message})`);
        failures?.set({ at: now(), kind: err.kind === 'checksum' ? 'checksum' : 'other' });
        changed();
      });
      changed();
    },
    /** The person asked for it again (the switch off and on): the next getModel() starts at once. */
    forgetFailure() {
      failures?.set(null);
      changed();
    },
    section,
    /** `fn()` when something Settings shows changed (the download's percent, its end or failure, the worker given up). */
    onChange: (fn) => { listeners.push(fn); },
  };
}

module.exports = { createNaturalVoice };
