// Made by tools/sync-web-app.js from src/renderer/panel/voice-timing.js. Do not edit: run `npm run sync:web-app`.
'use strict';
/* global module */
/* exported VoiceTiming */

/**
 * When the panel's listening ends, worked out from how loud the microphone is (panel.js measures it every 100 ms):
 * after 1.5 s of quiet that follows speech, after 8 s in which nothing was said, or at 60 s. And the small sums around
 * it: how loud some samples are, the recording's type as Buddy's server takes it, and whether the panel listens by
 * itself when it opens. The panel page loads this as a script; the unit tests require it. So it must stay free of the
 * DOM.
 */
const VoiceTiming = (() => {
  const SPEECH_LEVEL = 0.06; // a voice is at least this loud at the top (the RMS of the samples, 0 to 1)
  const MIN_LEVEL = 0.015; // the adaptive bar never goes below this
  const FLOOR_START = 0.01; // the room's level assumed before any is measured
  const FLOOR_TIMES = 3; // a voice is at least this many times the room's level
  const FLOOR_RISE_MS = 1000; // how fast a rising room level pulls the floor up
  const FLOOR_MIN = 0.001; // a silent microphone never pulls the floor below this
  const QUIET_MS = 1500; // quiet this long after speaking: they have said it
  const MIN_SPEECH_MS = 300; // less sound than this in all is noise (a click, a cough), not a voice
  const SOME_SPEECH_MS = 300; // the person tapped 🎤 or let go of the key: this much voice is needed to send (less is a click or a cough, and Whisper writes words for those)
  const NOTHING_MS = 8000; // nothing said by then: stop
  const MAX_MS = 60000; // the longest it listens
  // A level stands for the sound since the one before it, but for no more than this: a long gap with no levels (the
  // page was busy) is not taken for that much speech.
  const LEVEL_SPAN_MS = 250;

  // The kinds of recording Buddy's server takes (web/lib/transcribe.js), written exactly so.
  const TYPES = ['audio/webm', 'audio/webm;codecs=opus', 'audio/ogg', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/wav'];
  const CHROMIUM_TYPE = 'audio/webm';

  /**
   * One listening's timing. Feed it each level with the time it was measured (ms since listening began); each feed
   * answers 'listen' (go on), 'done' (they have said it), 'nothing' (nothing was said) or 'too-long' (60 s). Once it
   * has ended, it stays so. `heardVoice()` says whether a voice was heard at all: only then is the recording sent (when it ended by itself);
   * `heardAny()`, for a listening the person ended themselves, whether a voice of 300 ms was heard.
   * The three times are the defaults above unless given (the ear window's short answers wait less).
   */
  function createVoiceTiming({ quietMs = QUIET_MS, nothingMs = NOTHING_MS, maxMs = MAX_MS } = {}) {
    let last = 0; // when the level before came
    let speech = 0; // how long a voice was heard, all together
    let lastVoice = 0; // when it was last heard
    let floor = FLOOR_START; // the room's background level, learned only from quiet feeds
    let end = null;

    const heardVoice = () => speech >= MIN_SPEECH_MS;
    const heardAny = () => speech >= SOME_SPEECH_MS;
    const bar = () => Math.min(SPEECH_LEVEL, Math.max(MIN_LEVEL, floor * FLOOR_TIMES));

    function feed(level, ms) {
      if (end) return end;
      const finite = Number.isFinite(level);
      const loud = finite && level >= bar();
      const dt = Math.min(Math.max(0, ms - last), LEVEL_SPAN_MS);
      if (loud) {
        speech += dt;
        lastVoice = ms;
      } else if (finite) {
        floor = level < floor ? Math.max(FLOOR_MIN, level) : floor + (level - floor) * (1 - Math.exp(-dt / FLOOR_RISE_MS));
      }
      last = Math.max(last, ms);
      if (heardVoice() && !loud && ms - lastVoice >= quietMs) end = 'done';
      else if (ms >= maxMs) end = 'too-long';
      else if (!heardVoice() && !loud && ms >= nothingMs) end = 'nothing'; // a word begun just now is heard out first
      return end || 'listen';
    }

    return { feed, heardVoice, heardAny, level: bar };
  }

  /** How loud some samples (-1 to 1) are: their RMS, 0 to 1. */
  function levelOf(samples) {
    if (!samples || !samples.length) return 0;
    let sum = 0;
    for (const s of samples) sum += s * s;
    return Math.min(1, Math.sqrt(sum / samples.length));
  }

  /**
   * The recording's type as the server takes it: what the recorder says, in small letters and with no spaces
   * ('audio/webm; codecs=opus' → 'audio/webm;codecs=opus'). A kind it takes with codecs it does not list goes as the
   * kind alone; nothing, or anything else, as WebM, which is what Chromium records.
   */
  function recordingMime(type) {
    const clean = String(type ?? '').toLowerCase().replace(/[\s"']/g, '');
    if (TYPES.includes(clean)) return clean;
    const kind = clean.split(';')[0];
    return TYPES.includes(kind) ? kind : CHROMIUM_TYPE;
  }

  /**
   * Whether the panel listens by itself as it opens (the state's `voice`): voice is on, "Listen when the panel opens"
   * is on, and the microphone is allowed (the Mac), or the system does not ask per app (Windows: 'unknown'). Never
   * while the buddy is still answering (`busy`): what was said could not be sent until it has.
   */
  function listensOnOpen(voice, { busy = false } = {}) {
    if (busy) return false;
    return voice?.on === true && voice.auto === true && (voice.mic === 'granted' || voice.mic === 'unknown');
  }

  return {
    createVoiceTiming, levelOf, recordingMime, listensOnOpen,
    SPEECH_LEVEL, MIN_LEVEL, FLOOR_START, FLOOR_TIMES, FLOOR_RISE_MS, QUIET_MS, MIN_SPEECH_MS, SOME_SPEECH_MS, NOTHING_MS, MAX_MS,
  };
})();

if (typeof module !== 'undefined') module.exports = VoiceTiming;
export default VoiceTiming;
