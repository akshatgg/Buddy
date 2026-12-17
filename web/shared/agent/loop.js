'use strict';

/**
 * One agent job (spec §4.3): look, think, check the risk, act, and again, until the AI says done or stuck, or a limit,
 * a stop or an error ends it. Platform-free: the brain, the hands and the questions come from outside, so the Mac,
 * Windows and the tests use the same loop (Android ports it).
 *
 * Two ways to talk to the AI. Version 1 (the default): one step per reply. Version 2 (`format: 2`, the fast agent,
 * docs/superpowers/specs/2026-12-17-fast-agent-design.md): up to 5 steps per reply, acted in order on the screen the AI
 * saw, read while the reply is still coming when the brain streams (`onText`); the batch ends where the code says so
 * (§5.3), steps are checked for a visible change and "done" is checked (§7), and every result carries `timings` (§14).
 */

const { performance } = require('node:perf_hooks');
const { parseStep, parseSteps, createStepReader, describe, BATCH_ENDERS, NO_STEPS } = require('./actions');
const { riskOf, isPasswordApp } = require('./safety');
const { maxActionsOf } = require('./limits');
const { isGridAction, gridError, gridToPixels } = require('./grid');

const LOOP_LINES = {
  stopped: 'Stopped.',
  locked: 'The screen locked, so I stopped.',
  tookOver: 'You took over. Say "go on" when you want me to continue, or press Stop.',
  sameThing: 'I keep trying the same thing.',
  failing: 'Three steps in a row did not work.',
  badReplies: "My AI's answers didn't make sense.",
  passwordApp: "I don't touch password apps.",
};
// What the AI is told in the next turn (version 2). Buddy's own words, never screen text.
const FEEDBACK = {
  stale: 'stale: That element changed; here is the screen now.',
  noChange: (what) => `No change on the screen after ${what}. Check the target, or try another control.`,
  stillNoChange: (what) => `failed: still no change after ${what}`,
  doneNoChange: 'Your last step changed nothing; look again before done.',
  doneAfterActs: 'You said done after acting without seeing the result. Here is the screen now: reply done again if it is finished, or go on.',
};
// Why the steps after the one that ended a batch were not run ("(2 more steps not run: the screen changed)").
const WHY_DROPPED = {
  screen: 'the screen changed',
  failed: 'a step did not work',
  nochange: 'a step changed nothing',
  asked: 'a step needed a yes',
  output: 'read the output first',
  bad: 'your reply had a bad line',
  cap: 'too many steps in one reply',
  pause: 'the person took over',
  done: 'the screen needs a look first',
};
const KEEP_LOG = 12;
const MAX_FAILS = 3;
const MAX_REPEATS = 3;
const MAX_BAD = 2;
const MAX_ASKS = 2;
// After these the screen is read again and compared with what the AI saw (§5.3.4), and one that changed nothing is
// told so (§7.1). A key counts only when it submits.
const CHANGE_CHECKED = ['click', 'click_at', 'keys', 'pick', 'toggle', 'long_press', 'swipe'];
const SUBMIT_KEYS = ['enter', 'return', 'kp_enter', 'space'];
const NEEDS_PICTURE = ['click_at', 'drag', 'zoom', 'swipe'];

const goOnHeard = (text) => /\b(go on|continue|carry on|done|ho gaya|okay|ok|chalo|aage)\b/i.test(String(text || ''));
// Only a "stop" and nothing else (said or typed): "stop the music" is not one.
const stopHeard = (text) => /^(please |buddy |hey buddy )?(stop|cancel|ruko|rukiye|ruk jao|band karo|band kar do|bas|बंद करो|बंद कर दो|रुको|रुकिए|रुक जाओ)( it| please| now| karo| buddy| ji| kar do|\s)*$/i
  .test(String(text || '').trim().replace(/[.!?,।]+/g, ' ').replace(/\s+/g, ' ').trim());
const cut = (text, max) => String(text).slice(0, max);
const sig = (o) => [o.app?.id, o.window?.title, ...(o.elements || []).map((e) => `${e.role}|${e.name}|${e.value ?? ''}|${e.state ?? ''}`)].join('\n');
const appKey = (o) => o.app?.id || o.app?.name || '';
const joinNotes = (...parts) => parts.filter(Boolean).join(' ');

/** The picture's size when it has a usable one, else null. */
function pictureSize(screen) {
  const w = screen?.width;
  const h = screen?.height;
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: w, height: h } : null;
}

/** Why a step's point or box cannot be used on the picture, or null (a step with no picture is refused by tryAct). */
function pointProblem(action, size) {
  if (!NEEDS_PICTURE.includes(action.type)) return null;
  if (!size) return 'failed: needs a screenshot first; use look';
  const inside = (x, y) => x >= 0 && y >= 0 && x <= size.width && y <= size.height;
  let ok;
  if (action.type === 'click_at') ok = inside(action.x, action.y);
  else if (action.type === 'drag' || action.type === 'swipe') ok = inside(action.from.x, action.from.y) && inside(action.to.x, action.to.y);
  else ok = inside(action.x, action.y) && inside(action.x + action.w, action.y + action.h);
  return ok ? null : 'failed: that is outside the picture';
}

/** Did the screen change a lot: another app or window, a dialog that came or went, or over a third of the elements? */
function bigChange(seen, fresh) {
  if (appKey(seen) !== appKey(fresh)) return true;
  if ((seen.window?.title || '') !== (fresh.window?.title || '')) return true;
  if (Boolean(seen.dialog) !== Boolean(fresh.dialog)) return true;
  const count = (o) => {
    const m = new Map();
    for (const e of o.elements || []) m.set(`${e.role}|${e.name}`, (m.get(`${e.role}|${e.name}`) || 0) + 1);
    return m;
  };
  const a = count(seen);
  const b = count(fresh);
  let common = 0;
  for (const [key, n] of a) common += Math.min(n, b.get(key) || 0);
  const total = Math.max((seen.elements || []).length, (fresh.elements || []).length);
  return total > 0 && (total - common) * 3 > total;
}

function createAgentJob({
  goal, brain, hands, gate, show = () => {}, limits, vision = true, abilities, now = Date.now,
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  format = 1, coords = 'pixels', clock = () => performance.now(),
}) {
  const v2 = format === 2;
  const grid = coords === 'grid';
  const maxActions = maxActionsOf(limits);
  const controller = new AbortController();
  const { signal } = controller;
  const steps = []; // the steps of the job, and between them the lines only the log shows ({ aside })
  let stopped = null;
  let pauseAsked = false;

  // The job's state; run() is the only writer.
  let started = 0;
  let startedAt = 0;
  let calls = 0;
  let acts = 0;
  let shots = 0;
  let fails = 0;
  let bad = 0;
  let wantShot = false;
  let note = '';
  let lastOutput = '';
  let lastNoChange = null; // what the last act that changed nothing was on; null once an act did change something
  let doneRefused = false;
  const repeats = new Map();
  const timings = { dropped: 0, firstLineMs: [], replyMs: [], actMs: 0, settleMs: 0 };

  function stop(reason = 'person') {
    if (stopped) return;
    stopped = reason;
    controller.abort();
  }
  function pause() { pauseAsked = true; }

  function logLines() {
    let n = 0;
    const lines = steps.map((s) => (s.aside ? s.aside : `${n += 1}. ${s.line}`));
    if (lines.length <= KEEP_LOG) return lines;
    return [`(${lines.length - KEEP_LOG} earlier steps not shown)`, ...lines.slice(-KEEP_LOG)];
  }
  const taken = () => steps.filter((s) => !s.aside);
  function sofar() {
    const done = taken().filter((s) => s.result === 'ok' && s.say).slice(-3).map((s) => s.say.replace(/(…|\.\.\.)$/, ''));
    return done.length ? ` I got as far as: ${done.join(', ')}.` : '';
  }
  // Counts and times only: never the job, the screen or a reply (§14).
  function snapshot(kind) {
    return {
      turns: calls, acts, dropped: timings.dropped, totalMs: startedAt ? Math.round(clock() - startedAt) : 0,
      firstLineMs: timings.firstLineMs.slice(), replyMs: timings.replyMs.slice(),
      actMs: Math.round(timings.actMs), settleMs: Math.round(timings.settleMs), end: kind,
    };
  }
  function end(kind, text = '') {
    let line = text;
    if (kind === 'stuck') line = `I couldn't finish. ${text}${sofar()}`;
    if (kind === 'limit') line = `I couldn't finish in ${limits.maxSteps} steps.${sofar()}`;
    if (kind === 'stopped') line = stopped === 'locked' ? LOOP_LINES.locked : LOOP_LINES.stopped;
    return { end: kind, line, steps: taken().map(({ say, line: l, result }) => ({ say, line: l, result })), timings: snapshot(kind) };
  }

  /**
   * One acting step: checked against the screen and its risk, asked about when it must be, then done with the job's
   * signal (a stop aborts it). Risk is decided here before every act, from the hands' canonical view of the action and
   * their risk context; the hands decide it again and want the exact question approved ("needs_approval" otherwise).
   * Approval is for this one step only. Answers { result: 'ok'|'failed'|'stale'|'refused'|'declined'|'stopped', text,
   * output?, changed?, asked }; `changed` is the hands' word on a visible change (absent: unknown).
   */
  async function tryAct(action, seen, risky) {
    let observation = seen;
    let asks = 0;
    // A key, a click at a point or typing with no target does what is under it NOW: the screen may have changed since the AI looked, so
    // read it again and judge the risk (and act) on what is really there. Steps by id go to the hands with the look
    // the AI saw; the hands check the element is still the same one.
    const readsNow = action.type === 'keys' || action.type === 'click_at' || (v2 && (action.type === 'type' || action.type === 'set_value') && !action.id);
    if (readsNow && hands.observe) {
      const fresh = await hands.observe({ screenshot: false });
      if (stopped) return { result: 'stopped' };
      if (sig(fresh) !== sig(seen) || fresh.focused !== seen.focused) {
        observation = { ...fresh, ...(seen.screen ? { screen: seen.screen } : {}) };
        if (isPasswordApp(observation.app)) return { result: 'refused', text: `not allowed: ${LOOP_LINES.passwordApp}`, asked: false };
      }
    }
    const elements = observation.elements || [];
    if (action.id && !elements.some((e) => e.id === action.id)) {
      return { result: 'failed', text: `failed: ${action.id} is not on the screen now; look again`, asked: false };
    }
    if (NEEDS_PICTURE.includes(action.type) && !observation.screen) {
      return { result: 'failed', text: 'failed: needs a screenshot first; use look', asked: false };
    }
    const risk = riskOf(await hands.canonical(action), await hands.riskContext(action, observation, { risky }));
    if (risk.risk === 'never') return { result: 'refused', text: `not allowed: ${risk.reason}`, asked: false };
    let approved = null;
    const askPerson = async (question) => {
      asks += 1;
      show({ kind: 'ask', text: question });
      const answer = await gate.ask(question, { signal });
      if (stopped) return 'stopped';
      return answer === 'yes' ? 'yes' : 'no';
    };
    if (risk.risk === 'ask') {
      const answer = await askPerson(risk.question);
      if (answer === 'stopped') return { result: 'stopped' };
      if (answer !== 'yes') return { result: 'declined', text: 'the person said no', asked: true };
      approved = risk.question;
    }
    for (;;) {
      if (stopped) return { result: 'stopped' };
      const options = { signal, risky };
      if (approved) options.approved = approved;
      const t0 = clock();
      const done = await hands.act(action, observation, options);
      const settle = Number.isFinite(done.ms) && done.ms > 0 ? done.ms : 0;
      timings.settleMs += settle;
      timings.actMs += Math.max(0, clock() - t0 - settle);
      if (stopped) return { result: 'stopped' };
      if (done.ok) {
        return {
          result: 'ok', text: done.note ? `ok: ${cut(done.note, 200)}` : 'ok', output: done.output, asked: asks > 0,
          ...(typeof done.changed === 'boolean' ? { changed: done.changed } : {}),
        };
      }
      if (done.code === 'needs_approval' && done.question && asks < MAX_ASKS) {
        const answer = await askPerson(done.question);
        if (answer === 'stopped') return { result: 'stopped' };
        if (answer !== 'yes') return { result: 'declined', text: 'the person said no', asked: true };
        approved = done.question;
        continue;
      }
      const why = cut(done.note || done.code || 'it did not work', 200);
      const asked = asks > 0;
      if (done.code === 'needs_approval') return { result: 'refused', text: `not allowed: ${why}`, asked };
      if (done.code === 'refused') return { result: 'refused', text: `not allowed: ${why}`, asked };
      if (done.code === 'stopped') return { result: 'stopped' };
      if (v2 && done.code === 'stale_id') return { result: 'stale', text: FEEDBACK.stale, asked };
      return { result: 'failed', text: `failed: ${why}`, asked };
    }
  }

  /** The screen read again after a click, key, pick or toggle: did it change a lot against what the AI saw? */
  async function screenChanged(seen) {
    let fresh;
    try { fresh = await hands.observe({ screenshot: false }); } catch { return true; }
    if (stopped) return false;
    return isPasswordApp(fresh.app) || bigChange(seen, fresh);
  }

  /**
   * One step of a reply, in order (§4.3, §5.3, §7): the limits, the show, then look, wait, ask, hand over or act, and
   * what the result means for the rest of the batch. `turn` is this reply's state: { observation (what the AI saw),
   * acted, stop(why) (the batch ends here) }. Answers a result that ends the job, or null to go on.
   */
  async function execStep(step, turn) {
    const { action } = step;
    const isEnd = action.type === 'done' || action.type === 'stuck';
    if (!isEnd && now() - started > limits.maxMs) return end('limit');
    if (!isEnd && acts >= maxActions) return end('limit');
    const record = (result, text) => steps.push({ say: step.say, action, result, line: `${describe(action)} → ${text || result}` });
    if (step.say && !isEnd) show({ kind: 'step', text: step.say });
    if (action.type === 'done') {
      if (!v2) return end('done', action.summary);
      if (turn.acted > 0) { // after acts in the same reply: the screen is looked at before it is believed (§7.2)
        note = joinNotes(note, FEEDBACK.doneAfterActs);
        turn.stop('done');
        return null;
      }
      if (lastNoChange !== null && !doneRefused) {
        doneRefused = true;
        note = joinNotes(note, FEEDBACK.doneNoChange);
        turn.stop('done');
        return null;
      }
      return end('done', action.summary);
    }
    if (action.type === 'stuck') return end('stuck', action.reason);

    const pos = turn.acted; // where in the reply this step is: the same key twice in one reply is not a repeat
    turn.acted += 1;
    acts += 1;
    if (v2 && BATCH_ENDERS.includes(action.type)) turn.stop('screen');
    else if (v2 && step.risky === true) turn.stop('asked');
    if (['look', 'wait', 'ask_user', 'handover'].includes(action.type)) lastNoChange = null; // the person or the AI looked again
    if (action.type === 'look') { wantShot = true; record('ok'); return null; }
    if (action.type === 'wait') {
      await Promise.race([sleep(action.ms), new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); })]);
      if (stopped) return end('stopped');
      record('ok');
      return null;
    }
    if (action.type === 'ask_user') {
      const answer = await gate.askUser(action.question, { signal });
      if (stopped) return end('stopped');
      record('ok', answer ? `they said: ${cut(answer, 200)}` : 'no answer');
      return null;
    }
    if (action.type === 'handover') {
      const go = await gate.handover(action.why, { signal });
      if (stopped) return end('stopped');
      if (!go) { stop('person'); return end('stopped'); }
      record('ok', 'the person did it');
      return null;
    }

    // A grid AI wrote points on 0-1000: the risk check, the stale check and the hands read the picture's pixels.
    const size = pictureSize(turn.observation.screen);
    const toAct = grid && size && isGridAction(action) ? gridToPixels(action, size) : action;
    const refusal = pointProblem(toAct, size);
    if (action.type === 'zoom' && shots >= limits.maxShots) { // its picture would be one more than the job may take
      record('failed', 'failed: no screenshots left for this job');
      fails += 1;
      return fails >= MAX_FAILS ? end('stuck', LOOP_LINES.failing) : null;
    }
    const tried = refusal ? { result: 'failed', text: refusal, asked: false } : await tryAct(toAct, turn.observation, step.risky);
    if (stopped || tried.result === 'stopped') return end('stopped');
    let { result, text } = tried;
    let noChangeLine = '';
    if (v2 && result === 'ok') {
      const key = action.id || describe(action);
      const submits = action.type !== 'keys' || SUBMIT_KEYS.includes(String(action.combo).toLowerCase().split('+').pop().trim());
      if (tried.changed !== false || !CHANGE_CHECKED.includes(action.type) || !submits) {
        lastNoChange = null;
      } else if (lastNoChange === key) { // twice in a row on the same element: it does not work
        result = 'failed';
        text = FEEDBACK.stillNoChange(describe(action));
      } else {
        text = `${text}, no change`;
        noChangeLine = FEEDBACK.noChange(describe(action));
        lastNoChange = key;
        doneRefused = false;
      }
    }
    record(result, text);
    if (noChangeLine) steps.push({ aside: noChangeLine });
    if (result === 'ok') lastOutput = tried.output ? cut(tried.output, 2000) : (v2 ? lastOutput : '');
    if (NEEDS_PICTURE.includes(action.type) || result === 'failed' || result === 'stale') wantShot = true;
    // Three failures in a row (a refusal is one too), or the same step on the same screen three times (a "no" too).
    if (result === 'ok') fails = 0;
    else if (result !== 'declined') fails += 1;
    const key = `${sig(turn.observation)}\n${pos}\n${JSON.stringify(action)}`;
    const seen = (repeats.get(key) || 0) + 1;
    repeats.set(key, seen);
    if (now() - started > limits.maxMs) return end('limit');
    if (fails >= MAX_FAILS) return end('stuck', LOOP_LINES.failing);
    if (seen >= MAX_REPEATS) return end('stuck', LOOP_LINES.sameThing);

    if (v2) { // what this step means for the steps after it (§5.3)
      if (tried.asked || step.risky === true) turn.stop('asked');
      else if (result !== 'ok') turn.stop(result === 'stale' ? 'screen' : 'failed');
      else if (noChangeLine) turn.stop('nochange');
      else if (tried.output) turn.stop('output');
      else if (CHANGE_CHECKED.includes(action.type) && tried.changed !== false && await screenChanged(turn.observation)) turn.stop('screen');
      if (stopped) return end('stopped');
      if (pauseAsked) turn.stop('pause');
    }
    return null;
  }

  /**
   * One version 2 reply, from the brain to its last step. Lines are read as they arrive (when the brain calls `onText`),
   * each valid one is queued, and one chain acts them strictly in order, the first while the reply is still coming. A
   * batch ender aborts the rest of the stream (this reply's own controller, which a stop aborts too). Answers the turn:
   * { final } is a result that ends the job; else { valid, bad, dropped, over } for the loop to go on from.
   */
  async function runBatch(input, observation) {
    const turn = { observation, acted: 0, over: null, final: null, fatal: null, valid: 0, bad: null, dropped: 0 };
    const own = new AbortController();
    turn.stop = (why) => { turn.over = turn.over || why; own.abort(); };
    const onStop = () => own.abort();
    if (signal.aborted) own.abort();
    else signal.addEventListener('abort', onStop, { once: true });

    const t0 = clock();
    let firstLine = null;
    let streamed = false;
    let closed = false; // the reply ended: a late piece of text is not part of it
    let events = 0;
    let chain = Promise.resolve();
    // Never rejects; anything that fails inside is kept in turn.fatal.
    const enqueue = (work) => { chain = chain.then(() => (turn.final || turn.fatal || stopped ? null : work())); };
    const reader = createStepReader({ abilities, grid });
    const take = (found) => {
      for (const e of found) {
        events += 1;
        if (firstLine === null && (e.step || e.bad)) firstLine = clock() - t0;
        if (e.step) {
          turn.valid += 1;
          enqueue(async () => {
            if (pauseAsked) turn.stop('pause'); // the person took over: no step starts after that
            if (turn.over) { turn.dropped += 1; return; }
            try { turn.final = await execStep(e.step, turn); } catch (err) { turn.fatal = err; }
            if (turn.final || turn.fatal) turn.stop('final');
          });
        } else if (e.bad) {
          enqueue(async () => {
            if (turn.over) { turn.dropped += 1; return; }
            turn.bad = e.bad;
            turn.stop('bad');
          });
        } else if (e.dropped) {
          enqueue(async () => { turn.dropped += 1; turn.stop('cap'); });
        }
      }
    };

    let raw;
    let brainErr = null;
    try {
      raw = await brain.step(input, {
        signal: own.signal,
        onText: (chunk) => {
          if (closed || typeof chunk !== 'string' || chunk === '') return;
          streamed = true;
          take(reader.push(chunk));
        },
      });
    } catch (err) {
      brainErr = err;
    }
    closed = true;
    const replyMs = clock() - t0;
    if (!brainErr) {
      if (streamed) take(reader.end());
      if (!streamed || (events === 0 && typeof raw === 'string' && raw.trim())) { // a brain that does not stream, or nothing came as steps: the whole reply is read at once
        const parsed = parseSteps(raw, { abilities, grid });
        take(parsed.steps.map((step) => ({ step })));
        if (parsed.error) take([{ bad: parsed.error }]);
        take(Array.from({ length: parsed.dropped }, () => ({ dropped: 1 })));
      }
    } else if (!own.signal.aborted) {
      turn.stop('final'); // a real AI error: only the step in progress is finished
    }
    await chain;
    signal.removeEventListener('abort', onStop);
    timings.replyMs.push(Math.round(replyMs));
    timings.firstLineMs.push(Math.round(firstLine ?? replyMs));
    timings.dropped += turn.dropped;
    if (stopped) return { final: end('stopped') };
    if (turn.fatal) throw turn.fatal;
    if (turn.final) { // it was made while the reply was still coming: its timings miss this reply
      turn.final.timings = snapshot(turn.final.timings.end);
      return { final: turn.final };
    }
    if (brainErr && turn.over === 'final') throw brainErr;
    return turn;
  }

  async function run() {
    started = now();
    startedAt = clock();
    try {
      for (;;) {
        if (stopped) return end('stopped');
        if (pauseAsked) {
          pauseAsked = false;
          const go = await gate.handover(LOOP_LINES.tookOver, { signal, tookOver: true });
          if (stopped) return end('stopped');
          if (!go) { stop('person'); return end('stopped'); }
        }
        if (calls >= limits.maxSteps || now() - started > limits.maxMs) return end('limit');
        // Look without a screenshot first: a password app is found before any picture of it is taken.
        let observation = await hands.observe({ screenshot: false });
        // A password app (spec §7.4): the job stops here, and the AI never sees what is in it.
        if (isPasswordApp(observation.app)) return { ...end('stuck'), line: LOOP_LINES.passwordApp };
        const canShot = vision && shots < limits.maxShots && !observation.secureFocused;
        if (canShot && (wantShot || observation.treeQuality !== 'good')) {
          observation = await hands.observe({ screenshot: true });
          if (isPasswordApp(observation.app)) return { ...end('stuck'), line: LOOP_LINES.passwordApp };
        }
        if (observation.screen) { shots += 1; lastNoChange = null; } // a fresh picture: the AI sees the result itself
        wantShot = false;
        if (stopped) return end('stopped');
        calls += 1;
        const input = {
          goal, log: logLines(), lastOutput, note, observation, step: calls, maxSteps: limits.maxSteps,
          ...(v2 ? { format: 2 } : {}), ...(grid ? { coords: 'grid' } : {}),
        };
        note = '';
        lastOutput = '';

        if (v2) {
          const turn = await runBatch(input, observation);
          if (turn.final) return turn.final;
          if (turn.valid === 0) { // nothing in the reply could be used
            bad += 1;
            if (bad >= MAX_BAD) return end('stuck', LOOP_LINES.badReplies);
            note = turn.bad || NO_STEPS;
            continue;
          }
          bad = 0;
          if (turn.bad) note = joinNotes(note, turn.bad);
          if (turn.dropped > 0) {
            const n = turn.dropped;
            steps.push({ aside: `(${n} more step${n === 1 ? '' : 's'} not run: ${WHY_DROPPED[turn.over] || WHY_DROPPED.screen})` });
          }
          continue;
        }

        const t0 = clock();
        const raw = await brain.step(input, { signal });
        const replyMs = Math.round(clock() - t0);
        timings.replyMs.push(replyMs);
        timings.firstLineMs.push(replyMs);
        if (stopped) return end('stopped');
        const step = parseStep(raw, abilities ? { abilities } : undefined);
        if (step.ok && grid) {
          const why = gridError(step.action);
          if (why) { step.ok = false; step.error = why; }
        }
        if (!step.ok) {
          bad += 1;
          if (bad >= MAX_BAD) return end('stuck', LOOP_LINES.badReplies);
          note = step.error;
          continue;
        }
        bad = 0;
        const result = await execStep(step, { observation, acted: 0, stop() {} });
        if (result) return result;
      }
    } catch (err) {
      if (stopped) return end('stopped');
      // A fixed plain line and the error code; the error's own message is never shown.
      const code = typeof err?.code === 'string' && /^[a-z_]{2,30}$/i.test(err.code) ? err.code : '';
      return { ...end('error', code ? `Something went wrong (${code}).` : 'Something went wrong.'), error: err };
    }
  }

  return { run, stop, pause, get steps() { return taken().slice(); } };
}

// The numbers and words a port needs (the Android loop reads them from shared.json).
const LOOP_NUMBERS = Object.freeze({ keepLog: KEEP_LOG, maxFails: MAX_FAILS, maxRepeats: MAX_REPEATS, maxBad: MAX_BAD, maxAsks: MAX_ASKS, submitKeys: SUBMIT_KEYS });

module.exports = { createAgentJob, goOnHeard, stopHeard, LOOP_LINES, FEEDBACK, WHY_DROPPED, LOOP_NUMBERS, CHANGE_CHECKED, NEEDS_PICTURE };
