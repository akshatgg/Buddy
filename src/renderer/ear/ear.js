'use strict';
/* global Vosk, VoiceTiming, VoiceEarly, EarCore, Wav, NaturalPlay */

/*
 * Buddy's ear page: hidden, it speaks (speechSynthesis), opens the microphone only while a command runs, and
 * recognises a short yes or no on the device with vosk-browser.
 *
 * What the spike (Task A8, Step 1) found: vosk-browser 0.0.8 runs in Electron 44.5.1 on macOS, in a hidden
 * BrowserWindow (show: false, backgroundThrottling: false, sandbox: true, contextIsolation: true) loaded with
 * loadFile. With the grammar ["yes","no","send","[unk]"] and the model vosk-model-small-en-in-0.4.tar.gz given as a
 * Blob URL it heard "yes" as "yes", "no" as "no" and "send it" as "send"; speechSynthesis.speak fires `end` with no
 * error (the sound itself was not checked); getUserMedia was not tried (the owner's check).
 *  - The CSP the plan expected FAILS: vosk's worker and wasm glue evals (EvalError: unsafe-eval not allowed). The
 *    smallest that works is: default-src 'self'; script-src 'self' 'unsafe-eval'; worker-src blob:; connect-src blob:;
 *    style-src 'self'. ('wasm-unsafe-eval' is not needed when 'unsafe-eval' is there.) That is why this page must stay
 *    local-only: no remote content, no remote script.
 *  - The API: `Vosk.createModel(blobUrl)` -> Promise<Model>; `new model.KaldiRecognizer(16000, jsonGrammar)`;
 *    `rec.setWords(true)`; `rec.acceptWaveformFloat(Float32Array, 16000)`; `rec.retrieveFinalResult()`;
 *    `rec.on('result', e => e.result.text)` (the final result from retrieveFinalResult arrives there too);
 *    `'partialresult'`; `rec.remove()`. The global is `Vosk`, with `Model` and `createModel`.
 *  - The model's ~37 MB reach the page through IPC (`ear:model`, an ArrayBuffer), then
 *    `URL.createObjectURL(new Blob([bytes]))`. No Electron flags are needed. Chunks of 4096 samples were fine.
 *  - The result needs a little trailing quiet (about 0.5 s) or a call to retrieveFinalResult() to arrive.
 * Whether the microphone opens in the hidden window is the owner's check.
 *
 * The rules this page keeps: the microphone is opened only inside a command and let go of at its end and on a stop;
 * listening for the answer starts 300 ms after the question has been spoken (the command `hear` is only sent after
 * `say` is done); 8 s without a decisive answer is a no; any error is an empty answer, which is a no; the recording
 * is only offered for the server when a voice was heard. This page never decides yes or no, main does.
 */

const RATE = 16000;
const SAY_MAX_MS = 20000;
const VOICES_WAIT_MS = 1000; // getVoices() can be empty until voiceschanged
const AFTER_SPEAKING_MS = 300; // quiet after the question, so its tail is never heard as an answer
const ANSWER_MS = 8000; // as voice-words.js ANSWER_MS: nothing decisive heard this long after the question: no
const FINAL_WAIT_MS = 600; // how long to wait for the recogniser's last word at the deadline
const ANSWER_KEEP_S = 10;
const MODEL_WAIT_MS = 3000; // a model not ready in 3 s is not waited for: the answer is recorded and the server hears it

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let modelPromise = null; // the recogniser's model, loaded once per window
let current = null; // the command running: { finish(result) }, so a stop can end it
let queue = Promise.resolve();
let stopped = 0; // counts stops: a command queued before one never opens the microphone

// Every caller (a command, the wake loop) opens its own microphone and closes only that one (EarCore.createMicPool).
const mics = EarCore.createMicPool(async (deliver, lost) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  // Unplugged, AirPods gone, the device taken away: no more sound will come from this stream.
  for (const track of stream.getAudioTracks()) {
    if (track.readyState === 'ended') lost();
    else track.addEventListener('ended', lost);
  }
  const ctx = new AudioContext({ sampleRate: RATE });
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(2048, 1, 1);
  processor.onaudioprocess = (e) => deliver(new Float32Array(e.inputBuffer.getChannelData(0)));
  source.connect(processor);
  processor.connect(ctx.destination); // silent: its output buffer is left empty; the node only runs when connected
  return {
    release() {
      try { processor.onaudioprocess = null; source.disconnect(); processor.disconnect(); } catch { /* already apart */ }
      try { stream.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
      try { ctx.close(); } catch { /* already closed */ }
    },
  };
});
const openMic = () => mics.acquire(); // a handle: set `onChunk` to hear it, `close()` to let go of it

function loadModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const r = await window.ear.model();
      if (!r || !r.bytes) return null;
      return Vosk.createModel(URL.createObjectURL(new Blob([r.bytes])));
    })().catch(() => null);
    modelPromise.then((m) => { if (!m) modelPromise = null; }); // try again next time
  }
  return modelPromise;
}

/** Runs `body(finish, over)` as the current command; it ends when finish(result) is first called, or by a stop. */
function command(body) {
  return new Promise((resolve) => {
    let over = false;
    const finish = (result) => {
      if (over) return;
      over = true;
      current = null;
      resolve(result);
    };
    current = { finish };
    Promise.resolve().then(() => body(finish, () => over)).catch(() => finish({}));
  });
}

// The voices macOS has, as [{ name, lang }]. They can be empty until `voiceschanged`: waited for, 1 s at most.
function listVoices() {
  const now = () => speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang }));
  const have = now();
  if (have.length) return Promise.resolve(have);
  return new Promise((resolve) => {
    const done = () => { speechSynthesis.removeEventListener('voiceschanged', done); clearTimeout(timer); resolve(now()); };
    const timer = setTimeout(done, VOICES_WAIT_MS);
    speechSynthesis.addEventListener('voiceschanged', done);
  });
}

const voices = async () => ({ voices: await listVoices() });

// Buddy's natural voice (natural-play.js): main sends the sound of a line as it is made (ear:pcm); `say` with `natural` plays it.
const naturalPlayer = NaturalPlay.createPlayer();
window.ear.onPcm((m) => naturalPlayer.push(m));
const naturalSay = (job) => command((finish) => { naturalPlayer.play(job).then(finish, () => finish({ natural: 'failed' })); });

function say({ text, voiceName, fallbackName, natural }) {
  loadModel(); // the ears load while the question is spoken
  if (natural && Number.isSafeInteger(natural.job)) return naturalSay(natural.job);
  return command((finish) => {
    const u = new SpeechSynthesisUtterance(String(text || ''));
    // The chosen voice, else the best automatic one (main's list may be a little old); neither there: the default voice.
    const have = speechSynthesis.getVoices();
    const voice = [voiceName, fallbackName].filter(Boolean).map((n) => have.find((v) => v.name === n)).find(Boolean);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    const timer = setTimeout(() => { speechSynthesis.cancel(); finish({}); }, SAY_MAX_MS);
    const end = () => { clearTimeout(timer); finish({}); };
    u.addEventListener('end', end);
    u.addEventListener('error', end);
    speechSynthesis.speak(u);
  });
}

function hear({ grammar, needsServer, decisive }) {
  let rec = null;
  let h = null; // this command's own microphone
  let deadlineTimer = null;
  return command(async (finish, over) => {
    const keeper = new EarCore.PcmKeeper(ANSWER_KEEP_S * RATE);
    const timing = VoiceTiming.createVoiceTiming({ quietMs: 1500, nothingMs: ANSWER_MS, maxMs: 10000 });
    let samples = 0;
    let lastFinal = '';
    let resultWaiter = null;
    try {
      // The model first, while the microphone is still shut: it was started when the window loaded and again at `say`,
      // so it is usually there. Waiting for it with the microphone open would lose the start of the answer.
      const model = grammar ? await Promise.race([loadModel(), pause(MODEL_WAIT_MS).then(() => null)]) : null;
      if (over()) return;
      h = await openMic(); // opened only now
      if (over()) { h.close(); return; } // stopped while the microphone was being asked for: let go of at once
      await pause(AFTER_SPEAKING_MS); // nothing is listened to for 300 ms, so the question's tail is never an answer
      if (over()) return;
      // No recogniser (no model yet, or it would not load): the server must hear the answer, whatever main said.
      const turn = EarCore.createAnswerTurn({ decisive, needsServer: Boolean(needsServer) || !model, timing });
      const decided = (d) => {
        clearTimeout(deadlineTimer);
        finish(d.audio ? { audio: Wav.base64(keeper.all()) } : { text: d.text });
      };
      if (model) {
        rec = new model.KaldiRecognizer(RATE, JSON.stringify(grammar));
        rec.setWords(true);
        rec.on('result', (e) => {
          const text = (e && e.result && e.result.text) || '';
          if (text) lastFinal = text;
          if (resultWaiter) resultWaiter();
          const d = turn.result(text);
          if (d && !over()) decided(d);
        });
      }
      // The answer is over: the recogniser's last word is taken, then the words if decisive, else the recording when the
      // server must hear it and a voice was heard, else nothing. Once, whether it is the quiet or the deadline that comes first.
      let ending = false;
      const endAnswer = async () => {
        if (over() || ending) return;
        ending = true;
        if (rec) {
          const gotIt = new Promise((resolve) => { resultWaiter = resolve; setTimeout(resolve, FINAL_WAIT_MS); });
          try { rec.retrieveFinalResult(); } catch { /* the recogniser is gone */ }
          await gotIt;
        }
        if (!over()) decided(turn.timeUp(lastFinal));
      };
      deadlineTimer = setTimeout(endAnswer, ANSWER_MS);
      h.onChunk = (chunk) => {
        if (over() || ending) return;
        samples += chunk.length;
        const level = VoiceTiming.levelOf(chunk);
        keeper.add(EarCore.toPcm16(chunk));
        if (rec) {
          try { rec.acceptWaveformFloat(chunk, RATE); } catch { /* the recogniser is gone */ }
        }
        // Quiet after the voice ends an undecided answer; so does 8 s without any voice, which is a no with no server call.
        if (turn.feed(level, samples / 16) !== 'listen') endAnswer();
      };
    } catch {
      finish({ text: '' }); // any error is a no
    }
  }).then((result) => {
    // The microphone and the recogniser are let go of at the end of every command.
    clearTimeout(deadlineTimer);
    if (h) h.close();
    if (rec) { try { rec.remove(); } catch { /* gone */ } }
    return result;
  });
}

/**
 * Early writing down for a recording of 16 kHz samples in `keeper` (from `fromSample`): after a short pause what was said
 * so far goes to main (ear:early, through its checks) to be written down, and at the end its words are the answer when only
 * quiet came after them (voice-early.js). The recording is PCM here, wrapped as WAV, so what is written down early is
 * exactly the start of what would be sent at the end.
 */
function earlyOf(keeper, fromSample, phrase, options = {}) {
  return VoiceEarly.createEarly({
    ...options,
    snapshot: async () => ({ audio: Wav.base64(keeper.from(fromSample)), mime: 'audio/wav' }),
    transcribe: (audio) => window.ear.early(audio, typeof phrase === 'function' ? phrase() : phrase),
  });
}

function listen({ quietMs, nothingMs, maxMs, settleMs = 0, early = false, completeQuietMs = 0 }) {
  let h = null; // this command's own microphone
  let early1 = null;
  return command(async (finish, over) => {
    const timing = VoiceTiming.createVoiceTiming({ quietMs, nothingMs, maxMs });
    const keeper = new EarCore.PcmKeeper(Math.ceil((maxMs / 1000 + 1) * RATE));
    early1 = early ? earlyOf(keeper, 0, null) : null;
    const quietEnd = EarCore.createQuietEnd({ quietMs: completeQuietMs }); // a finished sentence ends it before the whole quiet
    let samples = 0;
    let ending = false;
    try {
      if (settleMs > 0) await pause(settleMs); // the tail of Buddy's own "Yes?" is never part of the request
      if (over()) return;
      h = await openMic();
      if (over()) { h.close(); return; }
      h.onChunk = (chunk) => {
        if (over() || ending) return;
        samples += chunk.length;
        keeper.add(EarCore.toPcm16(chunk));
        const level = VoiceTiming.levelOf(chunk);
        if (early1) early1.feed(level, samples / 16);
        quietEnd.level(level >= timing.level(), samples / 16);
        if (timing.feed(level, samples / 16) === 'listen' && !(early1 && quietEnd.ready(samples / 16, early1.peekText()))) return;
        if (!timing.heardVoice()) return finish({});
        // Quiet after what was written down early: its words are the request, and the recording is not sent at all.
        ending = true;
        (early1 ? early1.take() : Promise.resolve(null)).then((e) => {
          finish(e ? { text: e.text } : { audio: Wav.base64(keeper.all()) });
        });
      };
    } catch {
      finish({});
    }
  }).then((result) => {
    if (early1) early1.cancel(); // a stop or a failure: what was written down early is never used
    if (h) h.close();
    return result;
  });
}

const COMMANDS = { say, hear, listen };

// ---- the wake loop ("Hey <name>") ----
// Runs beside the commands, not as one: main starts it (ear:wake { phrases, floor, testOnly }) and ends it (null). It owns the
// microphone only while no command runs: a command pauses it (the microphone is let go of), and it goes on a moment after the
// last one ends (and after a stop). The last 25 s of sound are kept; a recogniser with the grammar [...phrases, "[unk]"] hears
// them. Only an exact final result that starts with one of the phrases, each word sure enough, is a wake (EarCore.createWakeTurn);
// then the request is cut from right after the phrase and carried on live (REQUEST timing, sent by main), and a fresh
// recogniser takes over. Nothing leaves this page before the wake, and only the request's recording goes after it.
const WAKE_KEEP_S = 25;
const WAKE_RESUME_MS = 1000; // after a command, so that the tail of Buddy's own voice is not heard
let wanted = null; // what main last asked for: { phrases, floor, testOnly, request } or null
let wakeRun = null; // the loop running now: { over, stop() }
let commands = 0; // commands queued or running
let resumeTimer = null;
let wakeFails = 0; // the wake loop's failures in a row (the microphone would not open or went away): the next try waits longer
const DEVICE_SETTLE_MS = 700; // after the Mac's microphones change, before the loop opens the (new) default one

// `finishRequest`: a command is starting while a request after the phrase is being listened to. It is not dropped: what was
// said so far goes to main as it is (main answers it, or says it is busy). Any other end of the loop cancels it, on purpose.
function stopWake({ finishRequest = false } = {}) {
  clearTimeout(resumeTimer);
  resumeTimer = null;
  if (!wakeRun) return;
  const run = wakeRun;
  wakeRun = null;
  const audio = finishRequest && run.request ? EarCore.finishRequest(run.request, () => Wav.base64(run.keeper.from(run.request.fromSample))) : null;
  if (run.request) run.request.early.cancel(); // the recording itself is sent, or dropped, as it always was
  run.stop();
  if (finishRequest && run.request && run.request.follow) { // a follow-up request cut off: sent as it is when a voice was heard, else dropped
    const ms = run.request.speechMs;
    if (audio && ms >= run.request.cfg.shortMinMs) window.ear.request(audio, requestPhrase(run.request, run.keeper), undefined, true, ms < run.request.cfg.minSpeechMs);
    return;
  }
  if (finishRequest && run.request) window.ear.request(audio, run.request.phrase); // null audio is "heard the name, nothing after"
}

function maybeResumeWake(delay) {
  clearTimeout(resumeTimer);
  resumeTimer = null;
  if (!wanted || commands > 0 || wakeRun) return;
  resumeTimer = setTimeout(() => { if (wanted && commands === 0 && !wakeRun) startWake(wanted); }, delay);
}

function startWake(args) {
  const run = { over: false, rec: null, stop: null, mic: null, request: null, keeper: null };
  run.stop = () => {
    run.over = true;
    if (run.rec) { try { run.rec.remove(); } catch { /* gone */ } run.rec = null; }
    if (run.cleanup) run.cleanup();
    if (run.mic) run.mic.close(); // only its own microphone
  };
  wakeRun = run;
  if (args.port) { // main gave the page a port to the hearing worker: the keyword spotter listens, not Vosk
    hearingWake(args, run).catch(() => failedToOpen(run));
    return;
  }
  (async () => {
    const model = await loadModel();
    if (run.over) return;
    if (!model) { stopWake(); return; } // no ears yet: main starts the loop again when the model is there
    const mic = await openMic();
    run.mic = mic;
    if (run.over) { mic.close(); return; } // stopped while the microphone was being asked for
    // The microphone went away: what was said after a wake is sent as it is, and the loop starts again on the default one.
    const onLost = () => {
      if (wakeRun !== run) return;
      stopWake({ finishRequest: true });
      maybeResumeWake(EarCore.retryDelay(wakeFails++));
    };
    if (mic.lost) { onLost(); return; }
    mic.onLost = onLost;
    const keeper = new EarCore.PcmKeeper(WAKE_KEEP_S * RATE);
    run.keeper = keeper;
    const turn = EarCore.createWakeTurn({ phrases: args.phrases, floor: args.floor });
    let keptFrom = 0;
    let request = null; // while the request after a wake is being listened to: { fromSample, timing } (also run.request)
    let sendRequest = null;
    const fresh = () => {
      if (run.rec) { try { run.rec.remove(); } catch { /* gone */ } }
      keptFrom = keeper.total;
      const rec = new model.KaldiRecognizer(RATE, JSON.stringify([...args.phrases, '[unk]']));
      rec.setWords(true);
      rec.on('result', (ev) => {
        if (run.over || request || run.rec !== rec) return;
        const woke = turn.result(ev && ev.result, startOf.get(rec), keeper.total);
        if (!woke) return;
        // The phrase's own audio, for "Only my voice" (main checks it; it is never written down).
        const phrase = woke.phrase ? EarCore.pcmBase64(keeper.from(woke.phrase.from).subarray(0, woke.phrase.to - woke.phrase.from)) : null;
        // Nothing said right after the phrase: main answers "Yes?" and then asks for the request (a listen command), so no
        // request is cut here, and Buddy's own "Yes?" can never be in it. A test never takes a request.
        const asks = !args.testOnly && !woke.follows;
        window.ear.woke({ phrase, asks, engine: 'vosk' });
        if (args.testOnly || asks) { fresh(); return; }
        const timing = VoiceTiming.createVoiceTiming(args.request);
        request = { fromSample: woke.fromSample, timing, phrase, early: earlyOf(keeper, woke.fromSample, phrase) };
        run.request = request;
        if (woke.follows) {
          // Only up to the last word Vosk heard counts as voice; the kept sound after that gets its real loudness.
          const spokenMs = (woke.spokenToSample - woke.fromSample) / 16;
          for (let t = 0; t <= spokenMs; t += 100) {
            request.early.feed(1, t);
            if (timing.feed(1, t) !== 'listen') { sendRequest(); return; }
          }
          if (woke.spokenToSample < keeper.total) {
            const tail = keeper.from(woke.spokenToSample);
            const levels = EarCore.levelsOf(tail);
            for (let i = 0; i < levels.length; i++) {
              const endSample = woke.spokenToSample + Math.min((i + 1) * 1600, tail.length);
              request.early.feed(levels[i], (endSample - woke.fromSample) / 16);
              if (timing.feed(levels[i], (endSample - woke.fromSample) / 16) !== 'listen') { sendRequest(); return; }
            }
          }
        }
      });
      startOf.set(rec, keptFrom);
      run.rec = rec;
    };
    const startOf = new WeakMap();
    sendRequest = () => {
      const req = request;
      const heard = req.timing.heardVoice();
      request = null;
      run.request = null;
      fresh();
      // What was written down early is the request when only quiet came after it: then no recording is sent at all. A late
      // or failed early run, or one dropped because they went on talking, sends the whole recording as always.
      (heard ? req.early.take() : Promise.resolve(null)).then((e) => {
        // The loop was stopped while the early words were waited for (Buddy off, the screen locked, a command began): the
        // request is dropped, as a stop of the loop always dropped one. (A command that began sent it itself, in stopWake.)
        if (run.over || wakeRun !== run) return;
        if (e) return window.ear.request(null, req.phrase, e.text);
        window.ear.request(heard ? Wav.base64(keeper.from(req.fromSample)) : null, req.phrase);
      });
    };
    fresh();
    mic.onChunk = (chunk) => {
      if (run.over) return;
      wakeFails = 0; // sound comes in: the microphone works
      keeper.add(EarCore.toPcm16(chunk));
      if (!request) {
        try { run.rec.acceptWaveformFloat(chunk, RATE); } catch { /* the recogniser is gone */ }
        return;
      }
      const ms = (keeper.total - request.fromSample) / 16;
      const level = VoiceTiming.levelOf(chunk);
      request.early.feed(level, ms);
      if (request.timing.feed(level, ms) === 'listen') return;
      sendRequest();
    };
  })().catch(() => failedToOpen(run));
}

// The microphone would not open (busy just after the Mac wakes, a device going away): try again, later each time.
function failedToOpen(run) {
  if (wakeRun !== run) return;
  stopWake();
  maybeResumeWake(EarCore.retryDelay(wakeFails++));
}

// ---- the wake loop with the keyword spotter ----
// When main gives the page a port to the hearing worker (hearing.js; args.port), the microphone's sound goes to the worker
// instead of Vosk: it answers with where a voice was (`vad`) and with the phrase when it heard it (`spot`). A spot waits
// for the voice history to say whether the request follows in the same breath (EarCore.createSpotTurn); the request, and
// everything after the wake, is then as with Vosk, except that the voice history (1 where a voice was, 0 where not) is
// what VoiceTiming and the early writing down are fed. A port that takes sound but never answers is dead: see the watchdog.
const DECIDE_MAX_MS = 1500; // a spot that waits this long for the voice history is decided without it
const WORKER_FIRST_MS = 4000; // sound has gone to the worker this long with no answer at all (it may still be loading): it is dead
const WORKER_SILENT_MS = 2000; // ...or this long since its last answer

/** The request's phrase clip: for a wake the phrase itself; for a follow-up (no phrase) the start of the request, cut once, when first needed. */
function requestPhrase(request, keeper) {
  if (!request.follow) return request.phrase;
  if (request.clip === null) {
    const cfg = request.cfg;
    request.clip = EarCore.pcmBase64(keeper.from(request.fromSample).subarray(0, Math.round(((cfg && cfg.voiceClipMs) || 1500) * 16)));
  }
  return request.clip;
}

async function hearingWake(args, run) {
  const port = args.port;
  const mic = await openMic();
  run.mic = mic;
  if (run.over) { mic.close(); return; } // stopped while the microphone was being asked for
  const onLost = () => {
    if (wakeRun !== run) return;
    stopWake({ finishRequest: true });
    maybeResumeWake(EarCore.retryDelay(wakeFails++));
  };
  if (mic.lost) { onLost(); return; }
  mic.onLost = onLost;
  const keeper = new EarCore.PcmKeeper(WAKE_KEEP_S * RATE);
  run.keeper = keeper;
  const spots = EarCore.createSpotTurn({ phrases: args.phrases, keepSamples: WAKE_KEEP_S * RATE });
  let request = null; // while the request after a wake is listened to: { fromSample, timing, phrase, early, fedTo, follow } (also run.request)
  let decideTimer = null;
  const startedAt = Date.now();
  let lastAnswerAt = 0; // when the worker last said anything
  // Conversation mode: a voice with no wake phrase is a request (main turns it on only in the quiet after an answer). Voice from
  // before it was turned on is not one: it was Buddy's own answer, or talk nobody meant for it.
  const cfg = args.followCfg || null;
  let followFrom = 0;
  run.follow = Boolean(args.follow && cfg);
  run.cleanup = () => { clearTimeout(decideTimer); port.onmessage = null; };

  const dropFollowRequest = () => {
    if (!request || !request.follow) return;
    request.early.cancel();
    request = null;
    run.request = null;
  };
  run.setFollow = (on) => {
    if (!cfg) return;
    if (on && !run.follow) followFrom = keeper.total;
    run.follow = Boolean(on);
    if (!on) dropFollowRequest(); // the quiet is over (a turn began): what was heard so far was not for Buddy
  };

  const sendRequest = () => {
    const req = request;
    const heard = req.timing.heardVoice();
    let short = false;
    request = null;
    run.request = null;
    if (req.follow) {
      // Voice that never reached 300 ms is a click, a cough or a word to someone else: nothing is sent, and it listens on.
      // After a request the loop waits for main to say the quiet has come again (the answer comes first).
      // Under shortMinMs it is dropped; from there to minSpeechMs it is "short": sent, and main acts on it only if it is a goodbye or an instant command.
      if (!heard || req.speechMs < req.cfg.shortMinMs) { req.early.cancel(); return; }
      short = req.speechMs < req.cfg.minSpeechMs;
      run.follow = false;
    }
    (heard ? req.early.take() : Promise.resolve(null)).then((e) => {
      if (run.over || wakeRun !== run) return; // as with Vosk: a stop of the loop drops the request (a command that began sent it itself)
      if (e) return window.ear.request(null, requestPhrase(req, keeper), e.text, req.follow, short);
      window.ear.request(heard ? Wav.base64(keeper.from(req.fromSample)) : null, requestPhrase(req, keeper), undefined, req.follow, short);
    });
  };

  // Feeds the request's timing from the voice history: 1 where a voice was, 0 where not.
  const feedRequest = () => {
    if (!request) return;
    const feed = (level, to) => {
      const ms = (to - request.fromSample) / 16;
      request.early.feed(level, ms);
      return request.timing.feed(level, ms) === 'listen';
    };
    const fed = EarCore.vadFeeds(spots.history, request.fedTo);
    for (const item of fed.items) {
      if (item.level > 0) request.speechMs += (item.to - request.seenTo) / 16; // how much voice there was: a follow-up needs more than a cough
      request.seenTo = item.to;
      request.end.level(item.level > 0, (item.to - request.fromSample) / 16);
      if (!feed(item.level, item.to)) { sendRequest(); return; }
    }
    request.fedTo = fed.fedTo;
    // A finished sentence, written down early and followed by a second of quiet, ends it before the whole quiet time is up.
    if (request.end.ready((request.fedTo - request.fromSample) / 16, request.early.peekText())) sendRequest();
  };

  // A voice after the quiet that main announced starts a request at once (its recording begins a little before the voice).
  const maybeFollow = () => {
    if (!run.follow || request || spots.waiting() || args.testOnly) return;
    const onset = spots.history.speechOnsetSince(followFrom);
    if (onset === null) return;
    const fromSample = Math.max(followFrom, onset - cfg.preRollMs * 16);
    request = {
      fromSample, timing: VoiceTiming.createVoiceTiming({ quietMs: cfg.quietMs, nothingMs: cfg.nothingMs, maxMs: cfg.maxMs }),
      follow: true, cfg, phrase: null, clip: null, fedTo: fromSample, seenTo: fromSample, speechMs: 0, early: null, end: EarCore.createQuietEnd({ quietMs: cfg.completeQuietMs }),
    };
    const mine = request;
    mine.early = earlyOf(keeper, fromSample, () => requestPhrase(mine, keeper), { minSpeechMs: cfg.minSpeechMs });
    run.request = request;
    window.ear.started(); // main lowers other sound while the request is listened to
    feedRequest();
  };

  const decide = (force = false) => {
    const d = spots.decide(force);
    if (!d || d === 'wait') return;
    clearTimeout(decideTimer);
    // The phrase's own audio, for "Only my voice" (main checks it; it is never written down).
    const phrase = d.span ? EarCore.pcmBase64(keeper.from(d.span.from).subarray(0, d.span.to - d.span.from)) : null;
    // As with Vosk: nothing after the phrase means main says "Yes?" and then asks for the request, and a test never takes one.
    const asks = !args.testOnly && !d.follows;
    window.ear.woke({ phrase, asks, engine: 'kws' });
    if (args.testOnly || asks) return;
    // The recording begins a little before the phrase: the recognizer's end of the name is a guess, and a request cut inside the name
    // ("X, volume down") cannot be told from a request. The name is taken off the words afterwards (hearing-rules stripWake).
    const from = Math.max(0, d.phraseFrom - ((args.followCfg && args.followCfg.startPadMs) || 150) * 16);
    request = { fromSample: from, timing: VoiceTiming.createVoiceTiming(args.request), phrase, early: earlyOf(keeper, from, phrase), fedTo: from, seenTo: from, speechMs: 0, end: EarCore.createQuietEnd({ quietMs: args.request.completeQuietMs || 0 }) };
    run.request = request;
    feedRequest();
  };

  port.onmessage = (event) => {
    const m = event.data;
    if (run.over || !m) return;
    lastAnswerAt = Date.now();
    if (m.type === 'vad') {
      spots.vad(m);
      if (request) feedRequest();
      else decide();
      if (!request) maybeFollow();
    } else if (m.type === 'spot') {
      // A wake phrase in the first moments of a follow-up request is a wake: the request is dropped and starts again after the phrase.
      if (request && request.follow && (m.endSample - request.fromSample) / 16 <= cfg.wakeWithinMs
        && EarCore.wakeFromSpot(m, args.phrases)) dropFollowRequest();
      if (!request && spots.spot(m)) {
        decide();
        if (spots.waiting()) { clearTimeout(decideTimer); decideTimer = setTimeout(() => { if (!run.over) decide(true); }, DECIDE_MAX_MS); }
      }
    }
  };

  mic.onChunk = (chunk) => {
    if (run.over) return;
    wakeFails = 0; // sound comes in: the microphone works
    const from = keeper.total;
    const pcm = EarCore.toPcm16(chunk);
    keeper.add(pcm);
    // Copied, not transferred: main's end of the channel got null for a message with a transferred buffer.
    try { port.postMessage({ type: 'pcm', from, samples: pcm }); } catch { /* the worker's end is gone: main sends a new port */ }
    if (request) feedRequest();
    // The watchdog: sound goes in and nothing comes back, so the port is dead (the worker is stuck, or was replaced). Main treats
    // the worker as crashed (restart, or give up for this run); meanwhile Vosk listens, and what was said so far is sent.
    const quiet = Date.now() - (lastAnswerAt || startedAt);
    if (quiet > (lastAnswerAt ? WORKER_SILENT_MS : WORKER_FIRST_MS)) workerDead(run);
  };
}

function workerDead(run) {
  if (run.over || wakeRun !== run) return;
  stopWake({ finishRequest: true });
  if (hearingPort) { try { hearingPort.close(); } catch { /* gone */ } }
  hearingPort = null;
  if (wanted) wanted = { ...wanted, port: null };
  window.ear.hearingDead();
  maybeResumeWake(0);
}

// A microphone was plugged in or went away (AirPods): the loop moves to the default one, unless a request is being heard.
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    if (!wakeRun || wakeRun.request) return;
    stopWake();
    maybeResumeWake(DEVICE_SETTLE_MS);
  });
}

// The wake loop's message comes from the preload as one message of this window: { buddyEarWake, args }, with the port to the hearing
// worker as its port when main made one (hearing.js). The port is the page's only way to the worker, so it is kept here.
let hearingPort = null;

function onWake(args, port) {
  // A worker that began again while a request is being heard sends its port with the loop's new message: what was said so far is
  // sent, not dropped. Any other new wake (or its end) cancels a request, as it always did.
  stopWake({ finishRequest: Boolean(port && wakeRun && wakeRun.request) });
  wanted = null; // nothing may start a run on the old port (a resume timer) while this one is taken
  if (hearingPort && hearingPort !== port) { try { hearingPort.close(); } catch { /* gone */ } }
  hearingPort = port;
  wanted = args && args.phrases && args.phrases.length ? { ...args, port } : null;
  maybeResumeWake(0);
}

// Conversation mode is turned on and off while the loop runs (main: wake.js; no restart, so no sound is lost).
window.ear.onFollow((on) => {
  if (wanted) wanted = { ...wanted, follow: on };
  if (wakeRun && wakeRun.setFollow) wakeRun.setFollow(on);
});

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || event.data.buddyEarWake !== true) return;
  onWake(event.data.args, event.ports && event.ports[0] ? event.ports[0] : null);
});

window.ear.onDo(({ id, cmd, args }) => {
  // Listing the voices is no command: it needs no microphone, so it neither waits in the queue nor stops the wake loop.
  if (cmd === 'voices') {
    voices().then((r) => window.ear.done(id, r), () => window.ear.done(id, { voices: [] }));
    return;
  }
  // One command at a time, in the order sent.
  const stopsBefore = stopped;
  commands += 1;
  stopWake({ finishRequest: true }); // the microphone is the command's now; a request being listened to is sent as it is
  queue = queue.then(async () => {
    let result;
    try {
      result = stopsBefore !== stopped ? { gone: true } : COMMANDS[cmd] ? await COMMANDS[cmd](args || {}) : {};
    } catch {
      result = {};
    }
    window.ear.done(id, result);
    commands -= 1;
    maybeResumeWake(WAKE_RESUME_MS);
  });
});

if (!location.search.includes('quiet')) loadModel(); // and once when the window loads (not for a window made only to list the voices)

window.ear.onStop(() => {
  stopped += 1; // commands still queued behind the running one are flushed
  speechSynthesis.cancel();
  naturalPlayer.stop();
  if (current) current.finish({ stopped: true }); // the command lets go of its own microphone as it ends
  stopWake();
  maybeResumeWake(WAKE_RESUME_MS);
});
