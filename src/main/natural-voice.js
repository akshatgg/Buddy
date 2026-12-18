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

function createNaturalVoice({ ear, tts, model, enabled, voice, now = Date.now, log = console.log }) {
  let logged = false; // the time to the first sound is logged once per run
  const listeners = [];
  const changed = () => { for (const fn of listeners) { try { fn(); } catch { /* a closed Settings */ } } };

  tts.onGiveUp?.(changed); // Settings says it stopped working

  const usable = () => enabled() === true && model.ready() && tts.available();

  async function say(text, chosen) {
    if (!usable()) return { used: false };
    const chunks = chunkText(text);
    if (!chunks.length) return { used: true };
    const asked = now();
    const cold = !tts.loaded();
    let first = null; // the first chunk's making time and length, for the one log line
    let job = null;
    const send = (m) => { ear.pcm({ job: job.id, ...m }).catch(() => {}); };
    job = tts.speak({ chunks, sid: ttsVoice(isTtsVoice(chosen) ? chosen : voice()).sid, speed: 1 }, {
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
    if (!logged && r && Number.isFinite(r.startedAt) && !r.stopped && !r.gone) {
      logged = true;
      log(`[buddy] natural voice: first sound ${Math.max(0, r.startedAt - asked)} ms after the line was asked for (${cold ? 'worker cold: started for this line' : 'worker warm'}, ${chunks.length} chunk${chunks.length === 1 ? '' : 's'}${first ? `, first chunk ${first.made} ms for ${first.audio} ms of speech` : ''})`);
    }
    return r && r.gone ? { used: true, gone: true } : { used: true };
  }

  function section() {
    const on = enabled() === true;
    if (!on) return { on: false, state: 'off', percent: null, line: '' };
    if (!tts.available() && model.ready()) {
      return { on: true, state: 'broken', percent: 100, line: 'The natural voice stopped working. Buddy uses your system voice until it restarts.' };
    }
    const state = model.state();
    const percent = model.percent();
    if (state === 'ready') return { on: true, state, percent: 100, line: '' };
    if (state === 'getting') return { on: true, state, percent, line: `Getting the natural voice… ${percent}%` };
    if (state === 'unpacking') return { on: true, state, percent, line: 'Getting the natural voice… almost done' };
    if (state === 'failed') return { on: true, state, percent, line: "Couldn't get the natural voice. Buddy uses your system voice. Switch it off and on to try again." };
    return { on: true, state: 'missing', percent: null, line: '' };
  }

  return {
    usable,
    say,
    /** Buddy stop: nothing more is made. (The ear page stops its own sound: ear.stop().) */
    stop: () => tts.cancelAll(),
    /** Loads the worker now, so that the next line starts at once. */
    warm() {
      if (enabled() === true && model.ready()) tts.warm();
    },
    /** Buddy is off or the voice is switched off: the worker (400 MB) goes. */
    sleep: () => tts.close(),
    /** Downloads the model in the background when the voice is on and it is not there; the worker is loaded when it is. */
    getModel() {
      if (enabled() !== true || model.ready()) return;
      const state = model.state();
      if (state === 'getting' || state === 'unpacking') return;
      model.ensure({ onProgress: changed }).then(() => {
        changed();
        if (enabled() === true) tts.warm();
      }).catch((err) => {
        log(`[buddy] natural voice: could not get it (${err.code || err.message})`);
        changed();
      });
      changed();
    },
    section,
    /** `fn()` when something Settings shows changed (the download's percent, its end or failure, the worker given up). */
    onChange: (fn) => { listeners.push(fn); },
  };
}

module.exports = { createNaturalVoice };
