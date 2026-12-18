// Made by tools/sync-web-app.js from src/renderer/panel/voice-early.js. Do not edit: run `npm run sync:web-app`.
'use strict';
/* global module */
/* exported VoiceEarly */

/**
 * Early writing down, ported from Freefall (MIT, src/freefall/audio/early.py): people stop talking well before the
 * listening ends (Buddy waits 1.5 s of quiet; a held key is let go a moment after the last word), and only then did the
 * recording go to be written down. Here, once the voice has been quiet for a short pause (400 ms), what was recorded so
 * far is sent at once. When the listening then ends with nothing but quiet after that point, those words are the answer,
 * so the end no longer waits for a whole writing down. If the person talks again, the early words are thrown away and the
 * whole recording is written down as before.
 *
 * Talking again is judged more strictly than a voice is found (Freefall's after_margin_db): once the pause has started a
 * run, any sound above the room (twice its level) drops it, not only a sound over the voice bar. A quiet last word
 * ("... and close it", said lower than the rest) is under the voice bar but is still part of the request, so only quiet
 * as low as the room keeps the early words.
 *
 * The panel and the ear page load this as a script; the unit tests require it. So it must stay free of the DOM.
 */
const VoiceEarly = (() => {
  const PAUSE_MS = 400; // quiet this long after the voice: write down what was said so far
  const MIN_SPEECH_MS = 300; // less voice than this in all is a click or a cough, not a request
  const MAX_RUNS = 1; // at most this many early writings down for one listening (each is a call to the server, and what was sent
  // early left the Mac even if the listening is cancelled after): one, so a person who goes on talking costs one wasted call at most
  const WAIT_MS = 4000; // an early run still not back this long after the end is let go: the whole recording is sent
  // Levels as VoiceTiming reads them (RMS, 0 to 1): the voice bar is the same, so both agree on what a voice is.
  const VOICE_MAX = 0.06;
  const VOICE_MIN = 0.015;
  const VOICE_TIMES = 3; // a voice is this many times the room
  const SOUND_TIMES = 2; // any sound is this many times the room (Freefall: 6 dB) ...
  const SOUND_MIN = 0.004; // ... and at least this loud (Freefall: just over its silence level)
  const FLOOR_START = 0.01;
  const FLOOR_MIN = 0.001;
  const FLOOR_RISE_MS = 1000;
  const SPAN_MS = 250; // a level stands for the sound since the one before it, but for no more than this

  /**
   * Watches the levels of one listening (`feed(level, ms)`, ms since it began) and says when to write down early and
   * when to drop it: 'start' (quiet long enough after a voice: take the recording now), 'again' (a run was going and
   * something was heard after it), or null. `valid()` says whether a run is going and nothing but quiet came after it.
   */
  function createEarlyGate({ pauseMs = PAUSE_MS, minSpeechMs = MIN_SPEECH_MS, maxRuns = MAX_RUNS } = {}) {
    let floor = FLOOR_START; // the room's level; falls at once, rises slowly
    let last = 0;
    let speech = 0; // how long a voice was heard, all together
    let lastActive = 0; // when the voice (or, once a voice was heard, any sound) was last there
    let valid = false;
    let runs = 0;

    const voiceBar = () => Math.min(VOICE_MAX, Math.max(VOICE_MIN, floor * VOICE_TIMES));
    const soundBar = () => Math.min(voiceBar(), Math.max(SOUND_MIN, floor * SOUND_TIMES));
    const heard = () => speech >= minSpeechMs;

    function feed(level, ms) {
      if (!Number.isFinite(level) || !Number.isFinite(ms)) return null;
      const dt = Math.min(Math.max(0, ms - last), SPAN_MS);
      last = Math.max(last, ms);
      const kind = level >= voiceBar() ? 'voice' : level >= soundBar() ? 'sound' : 'quiet';
      // Before a voice the room is followed freely (a fan that was on already); after it only quiet moves it, so a soft
      // last word cannot lift the room's level over itself.
      if (kind === 'quiet' || (kind === 'sound' && !heard())) {
        floor = level < floor ? Math.max(FLOOR_MIN, level) : floor + (level - floor) * (1 - Math.exp(-dt / FLOOR_RISE_MS));
      }
      if (kind === 'voice') speech += dt;
      if (kind === 'voice' || (kind === 'sound' && heard())) {
        lastActive = ms;
        if (valid) { // they went on talking, maybe softly: the early words are incomplete
          valid = false;
          return 'again';
        }
        return null;
      }
      if (heard() && !valid && runs < maxRuns && ms - lastActive >= pauseMs) {
        valid = true;
        runs += 1;
        return 'start';
      }
      return null;
    }

    return { feed, valid: () => valid };
  }

  /**
   * One listening's early writing down. `snapshot()` answers (maybe later) the recording so far as { audio, mime }, or
   * null; `transcribe(audio, mime)` answers { ok, text } as the panel's does (a failure is { ok: false }, or a rejection).
   * `feed(level, ms)` after each level; `take()` once, when listening ends: the early words as { text } when they cover
   * everything that was said, else null (the caller then writes the whole recording down, and reports any error as it
   * always did); `cancel()` when the recording is dropped.
   */
  function createEarly({ snapshot, transcribe, waitMs = WAIT_MS, pauseMs, minSpeechMs, maxRuns }) {
    const gate = createEarlyGate({ pauseMs, minSpeechMs, maxRuns });
    let run = null; // { valid, promise, done, text } of the newest early writing down
    let over = false; // taken or cancelled: nothing starts any more
    let dead = false; // cancelled: what is still on its way is dropped

    function start() {
      const mine = { valid: true, promise: null, done: false, text: null };
      run = mine;
      mine.promise = (async () => {
        const got = await snapshot();
        if (!got || !got.audio || !mine.valid || dead) return null; // dropped while the recording was being taken
        const r = await transcribe(got.audio, got.mime);
        const text = r && r.ok && typeof r.text === 'string' ? r.text.trim() : '';
        return text || null;
      })().catch(() => null).then((text) => { // no unhandled rejection: a failed early run is no answer
        mine.done = true;
        mine.text = text;
        return text;
      });
    }

    return {
      feed(level, ms) {
        if (over) return;
        const event = gate.feed(level, ms);
        if (event === 'start') start();
        else if (event === 'again' && run) run.valid = false;
      },
      /**
       * Where the early words stand, without taking them: 'ready' (back, and only quiet came after them), 'pending' (still on
       * their way, and still good if they come back), or 'none' (no run, dropped, over, or failed).
       */
      peek() {
        if (over || !run || !run.valid || !gate.valid()) return 'none';
        if (!run.done) return 'pending';
        return run.text ? 'ready' : 'none';
      },
      /** The early words when they are back and still good (nothing was said after them), without taking them; else null. */
      peekText() {
        if (over || !run || !run.valid || !gate.valid() || !run.done || !run.text) return null;
        return run.text;
      },
      async take() {
        const mine = run;
        run = null;
        const wasOver = over;
        over = true;
        if (!mine || wasOver || !mine.valid || !gate.valid()) return null;
        let timer;
        const text = await Promise.race([mine.promise, new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); })]);
        clearTimeout(timer);
        return text && mine.valid && !dead ? { text } : null;
      },
      cancel() {
        over = true;
        dead = true;
        if (run) run.valid = false;
        run = null;
      },
    };
  }

  /**
   * What a listening that ends does with what was said. `why`: how it ended: by itself ('done', 'too-long', 'nothing'),
   * 🎤 tapped while it listened ('tap'), the held key let go ('release'), the panel hidden or opened again meanwhile
   * ('hidden': only a plain click away; main tells the page when it closed the panel on purpose), or the person's own cancel
   * (Esc, ✕, typing, ↩, Settings, the shortcut, Buddy turned off, the panel opened again, Claude mode). Only those throw words
   * away, and only because the person asked. Answers { send, say }: whether to write it down and send it, and when
   * nothing is sent after a tap or a release, 'nothing' (after the microphone went away, 'mic'): say so, never end in silence. `heardAny` is for a tap or
   * release: some voice, if less than a whole word's worth.
   */
  function endOf(why, { heardVoice = false, heardAny = false } = {}) {
    if (['cancel', 'typing', 'close', 'settings', 'reopened', 'claude'].includes(why)) return { send: false, say: null };
    if (heardVoice) return { send: true, say: null };
    // The microphone went away (unplugged, a headset changing profile) before anything was heard: that is said too.
    if (why === 'mic-lost') return { send: false, say: 'mic' };
    if (why === 'tap' || why === 'release') return heardAny ? { send: true, say: null } : { send: false, say: 'nothing' };
    return { send: false, say: null };
  }

  /**
   * The words of a listening that has ended: the early ones when they are back (nothing else is written down), else the whole
   * recording. While the early run is still on its way the whole recording is written down at the same time, and whichever
   * gives words first is used: the early ones only if they are good (nothing was said after them), the whole recording always
   * is. `full()` answers { ok, text } and never rejects. Each answer is the panel's { ok, text } or { ok: false, error }.
   */
  async function resolveWords(early, full) {
    const seen = early.peek();
    if (seen === 'none') return full();
    if (seen === 'ready') {
      const got = await early.take();
      return got ? { ok: true, text: got.text } : full();
    }
    const whole = full(); // started now: it does not wait for the early run
    const quick = early.take().then((got) => (got ? { ok: true, text: got.text } : null));
    return new Promise((resolve) => {
      let earlyEnded = false;
      let wholeAnswer = null;
      quick.then((got) => {
        if (got) resolve(got);
        else {
          earlyEnded = true;
          if (wholeAnswer) resolve(wholeAnswer);
        }
      });
      whole.then((answer) => {
        wholeAnswer = answer;
        if (answer && answer.ok) resolve(answer);
        else if (earlyEnded) resolve(answer);
      });
    });
  }

  return { createEarlyGate, createEarly, endOf, resolveWords, PAUSE_MS, MIN_SPEECH_MS, MAX_RUNS, WAIT_MS };
})();

if (typeof module !== 'undefined') module.exports = VoiceEarly;
export default VoiceEarly;
