'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createTts } = require('../src/main/tts');

const PATHS = { model: '/m/model.onnx', voices: '/m/v', tokens: '/m/t', dataDir: '/m/d', lexicon: '/m/a,/m/b' };

/** A forked worker the test drives: `says` what main sent it, `emit` what it answers. */
function setup({ ready = true, idleMs = 600000, giveUpMs = 60000, loadTimeoutMs = 40000 } = {}) {
  let clock = 1000;
  const kids = [];
  const timers = [];
  const fork = (file, args) => {
    const kid = new EventEmitter();
    kid.file = file;
    kid.args = args;
    kid.says = [];
    kid.killed = false;
    kid.postMessage = (m) => kid.says.push(m);
    kid.kill = () => { kid.killed = true; };
    kids.push(kid);
    return kid;
  };
  const model = { ready: () => ready, paths: () => (ready ? PATHS : null) };
  const setTimer = (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return t; };
  const clearTimer = (t) => { if (t) t.off = true; };
  const tts = createTts({ fork, model, now: () => clock, idleMs, giveUpMs, loadTimeoutMs, setTimer, clearTimer, cpus: 8 });
  const fire = (ms) => { for (const t of timers.filter((x) => !x.off && x.ms === ms)) { t.off = true; t.fn(); } };
  const kid = () => kids.at(-1);
  const send = (k, m) => k.emit('message', m);
  const crash = (k) => k.emit('exit', 1);
  return { tts, kids, kid, send, crash, advance: (ms) => { clock += ms; }, fire, timers, model };
}

const handlers = () => {
  const log = [];
  return { log, onPcm: (m) => log.push(['pcm', m.seq]), onDone: () => log.push(['done']), onError: (w) => log.push(['error', w]) };
};

test('nothing starts until it is wanted; warm() starts the worker with the model\'s paths and the cores', () => {
  const s = setup();
  assert.strictEqual(s.kids.length, 0);
  assert.strictEqual(s.tts.running(), false);
  s.tts.warm();
  s.tts.warm();
  assert.strictEqual(s.kids.length, 1);
  assert.ok(s.kid().file.endsWith('tts-worker.js'));
  assert.deepStrictEqual(JSON.parse(s.kid().args.at(-1)), { paths: PATHS, cpus: 8 });
  assert.strictEqual(s.tts.running(), true);
  assert.strictEqual(s.tts.loaded(), false);
  s.send(s.kid(), { type: 'ready', ms: 1900, sampleRate: 24000 });
  assert.strictEqual(s.tts.loaded(), true);
  assert.strictEqual(s.tts.loadMs(), 1900);
});

test('without the model there is no worker and no voice', () => {
  const s = setup({ ready: false });
  s.tts.warm();
  assert.strictEqual(s.kids.length, 0);
  assert.strictEqual(s.tts.available(), false);
  assert.strictEqual(s.tts.speak({ chunks: ['hi'], sid: 3 }, handlers()), null);
});

test('speak() sends the line to the worker, hands each sound to its handler in order, then done', () => {
  const s = setup();
  const h = handlers();
  const job = s.tts.speak({ chunks: ['a', 'b'], sid: 16, speed: 1 }, h);
  assert.ok(job && typeof job.id === 'number');
  assert.deepStrictEqual(s.kid().says, [{ type: 'speak', job: job.id, chunks: ['a', 'b'], sid: 16, speed: 1 }]);
  s.send(s.kid(), { type: 'pcm', job: job.id, seq: 0, samples: new ArrayBuffer(8), rate: 24000, ms: 5 });
  s.send(s.kid(), { type: 'pcm', job: job.id, seq: 1, samples: new ArrayBuffer(8), rate: 24000, ms: 5 });
  s.send(s.kid(), { type: 'done', job: job.id });
  assert.deepStrictEqual(h.log, [['pcm', 0], ['pcm', 1], ['done']]);
});

test('lines are told apart by their number: a sound of an old line is dropped', () => {
  const s = setup();
  const one = handlers();
  const two = handlers();
  const a = s.tts.speak({ chunks: ['a'], sid: 3 }, one);
  s.tts.speak({ chunks: ['b'], sid: 3 }, two);
  s.send(s.kid(), { type: 'pcm', job: a.id, seq: 0, samples: new ArrayBuffer(4), rate: 24000, ms: 1 });
  s.send(s.kid(), { type: 'pcm', job: 999, seq: 0, samples: new ArrayBuffer(4), rate: 24000, ms: 1 });
  assert.deepStrictEqual(one.log, [['pcm', 0]]);
  assert.deepStrictEqual(two.log, []);
});

test('cancel() tells the worker and the handlers hear nothing more', () => {
  const s = setup();
  const h = handlers();
  const job = s.tts.speak({ chunks: ['a', 'b'], sid: 3 }, h);
  job.cancel();
  assert.deepStrictEqual(s.kid().says.at(-1), { type: 'cancel', job: job.id });
  s.send(s.kid(), { type: 'pcm', job: job.id, seq: 0, samples: new ArrayBuffer(4), rate: 24000, ms: 1 });
  s.send(s.kid(), { type: 'done', job: job.id });
  assert.deepStrictEqual(h.log, []);
  job.cancel();
  assert.strictEqual(s.kid().says.filter((m) => m.type === 'cancel').length, 1, 'a second cancel says nothing');
});

test('cancelAll() cancels every line', () => {
  const s = setup();
  const a = s.tts.speak({ chunks: ['a'], sid: 3 }, handlers());
  const b = s.tts.speak({ chunks: ['b'], sid: 3 }, handlers());
  s.tts.cancelAll();
  assert.deepStrictEqual(s.kid().says.filter((m) => m.type === 'cancel').map((m) => m.job), [a.id, b.id]);
});

test('an error from the worker for a line fails that line only; it is not a crash', () => {
  const s = setup();
  const h = handlers();
  const job = s.tts.speak({ chunks: ['a'], sid: 3 }, h);
  s.send(s.kid(), { type: 'error', what: 'generate', job: job.id });
  assert.deepStrictEqual(h.log, [['error', 'generate']]);
  assert.strictEqual(s.tts.available(), true);
  assert.strictEqual(s.kids.length, 1);
});

test('a crash fails the lines waiting, and a new worker is started for the next line', () => {
  const s = setup();
  const h = handlers();
  s.tts.speak({ chunks: ['a'], sid: 3 }, h);
  s.crash(s.kid());
  assert.deepStrictEqual(h.log, [['error', 'crashed']]);
  assert.strictEqual(s.tts.available(), true);
  assert.strictEqual(s.kids.length, 2, 'started again at once: the voice was in use');
  s.advance(120000);
  assert.ok(s.tts.speak({ chunks: ['a'], sid: 3 }, handlers()));
  assert.strictEqual(s.kids.length, 2);
});

test('a crash while it is wanted warm starts it again at once', () => {
  const s = setup();
  s.tts.warm();
  s.crash(s.kid());
  assert.strictEqual(s.kids.length, 2);
  assert.strictEqual(s.tts.running(), true);
});

test('a second crash within a minute gives up for good: no worker, speak() says null, listeners are told', () => {
  const s = setup();
  let told = 0;
  s.tts.onGiveUp(() => { told += 1; });
  s.tts.warm();
  s.crash(s.kid()); // first: started again
  assert.strictEqual(s.kids.length, 2);
  s.advance(30000);
  s.crash(s.kid()); // second, 30 s later
  assert.strictEqual(told, 1);
  assert.strictEqual(s.tts.available(), false);
  assert.strictEqual(s.kids.length, 2, 'no third worker');
  s.tts.warm();
  assert.strictEqual(s.kids.length, 2);
  assert.strictEqual(s.tts.speak({ chunks: ['a'], sid: 3 }, handlers()), null);
});

test('two crashes more than a minute apart are two separate crashes', () => {
  const s = setup();
  s.tts.warm();
  s.crash(s.kid());
  s.advance(61000);
  s.crash(s.kid());
  assert.strictEqual(s.tts.available(), true);
  assert.strictEqual(s.kids.length, 3);
});

test('a worker that says its model would not load is killed and counted as a crash', () => {
  const s = setup();
  const h = handlers();
  s.tts.speak({ chunks: ['a'], sid: 3 }, h);
  const first = s.kid();
  s.send(first, { type: 'error', what: 'load' });
  assert.strictEqual(first.killed, true);
  assert.deepStrictEqual(h.log, [['error', 'load']]);
  s.advance(1000);
  s.tts.warm();
  s.send(s.kid(), { type: 'error', what: 'load' });
  assert.strictEqual(s.tts.available(), false);
});

test('a worker that never gets loaded is killed after the load time, and counted', () => {
  const s = setup({ loadTimeoutMs: 40000 });
  const h = handlers();
  s.tts.speak({ chunks: ['a'], sid: 3 }, h);
  const first = s.kid();
  s.fire(40000);
  assert.strictEqual(first.killed, true);
  assert.deepStrictEqual(h.log, [['error', 'crashed']]);
});

test('a loaded worker is not killed by the load timer', () => {
  const s = setup({ loadTimeoutMs: 40000 });
  s.tts.warm();
  s.send(s.kid(), { type: 'ready', ms: 100, sampleRate: 24000 });
  s.fire(40000);
  assert.strictEqual(s.kid().killed, false);
});

test('idle for ten minutes ends the worker; a later speak() starts one again; a line in progress keeps it', () => {
  const s = setup({ idleMs: 600000 });
  s.tts.warm();
  const kid = s.kid();
  s.fire(600000);
  assert.strictEqual(kid.killed, true);
  assert.strictEqual(s.tts.running(), false);
  assert.strictEqual(s.kids.length, 1, 'not started again by itself');
  kid.emit('exit', 0);
  assert.strictEqual(s.kids.length, 1, 'our own kill is no crash');
  assert.strictEqual(s.tts.available(), true);

  const job = s.tts.speak({ chunks: ['a'], sid: 3 }, handlers());
  assert.strictEqual(s.kids.length, 2);
  s.fire(600000); // idle fires while a line runs
  assert.strictEqual(s.kid().killed, false);
  s.send(s.kid(), { type: 'done', job: job.id });
  s.fire(600000);
  assert.strictEqual(s.kid().killed, true);
});

test('close() ends the worker and fails the waiting lines', () => {
  const s = setup();
  const h = handlers();
  s.tts.speak({ chunks: ['a'], sid: 3 }, h);
  const kid = s.kid();
  s.tts.close();
  assert.strictEqual(kid.killed, true);
  assert.deepStrictEqual(h.log, [['error', 'closed']]);
});

test('a worker that cannot be forked is a failure of that line, and counts', () => {
  const kids = [];
  const tts = createTts({
    fork: () => { kids.push(1); throw new Error('no process'); },
    model: { ready: () => true, paths: () => PATHS },
    now: () => 5,
    cpus: 4,
  });
  assert.strictEqual(tts.speak({ chunks: ['a'], sid: 3 }, handlers()), null);
  assert.strictEqual(tts.speak({ chunks: ['a'], sid: 3 }, handlers()), null);
  assert.strictEqual(tts.available(), false, 'twice in a minute');
});

test('the give-up says why: "load" when a worker could not load the model, else "crash"', () => {
  const a = setup();
  const why = [];
  a.tts.onGiveUp((reason) => why.push(reason));
  a.tts.warm();
  a.send(a.kid(), { type: 'error', what: 'load' });
  a.advance(1000);
  a.send(a.kid(), { type: 'error', what: 'load' });
  const b = setup();
  b.tts.onGiveUp((reason) => why.push(reason));
  b.tts.warm();
  b.crash(b.kid());
  b.advance(1000);
  b.crash(b.kid());
  assert.deepStrictEqual(why, ['load', 'crash']);
});

test('reset() takes back a give-up (a model that was fetched again)', () => {
  const s = setup();
  s.tts.warm();
  s.crash(s.kid());
  s.advance(1000);
  s.crash(s.kid());
  assert.strictEqual(s.tts.available(), false);
  s.tts.reset();
  assert.strictEqual(s.tts.available(), true);
  s.tts.warm();
  assert.strictEqual(s.kids.length, 3);
});

test('newId() gives line numbers that never clash with the worker\'s lines', () => {
  const s = setup();
  const a = s.tts.newId();
  const job = s.tts.speak({ chunks: ['a'], sid: 3 }, handlers());
  assert.ok(job.id > a);
  assert.ok(s.tts.newId() > job.id);
});

test('busy() is true while a line of the person\'s waits; low-priority lines (filling the cache) are not busy, and Buddy stop does not cancel them', () => {
  const s = setup();
  assert.strictEqual(s.tts.busy(), false);
  const low = s.tts.speak({ chunks: ['Yes?'], sid: 3, low: true }, handlers());
  assert.strictEqual(s.tts.busy(), false);
  assert.strictEqual(s.kid().says[0].low, true);
  const real = s.tts.speak({ chunks: ['hello'], sid: 3 }, handlers());
  assert.strictEqual(s.tts.busy(), true);
  s.tts.cancelAll();
  assert.deepStrictEqual(s.kid().says.filter((m) => m.type === 'cancel').map((m) => m.job), [real.id]);
  s.send(s.kid(), { type: 'done', job: low.id });
});

test('onReady() tells when a worker has loaded its model', () => {
  const s = setup();
  let told = 0;
  s.tts.onReady(() => { told += 1; });
  s.tts.warm();
  assert.strictEqual(told, 0);
  s.send(s.kid(), { type: 'ready', ms: 10, sampleRate: 24000 });
  assert.strictEqual(told, 1);
});
