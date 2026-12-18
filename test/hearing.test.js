'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createHearing } = require('../src/main/hearing');
const { WAKE_KWS } = require('../shared/hearing-rules');

const PATHS = { encoder: '/m/e', decoder: '/m/d', joiner: '/m/j', tokens: '/m/t', vad: '/m/v' };

function setup(t, { ready = true } = {}) {
  const children = [];
  const forks = [];
  const fork = (file, args) => {
    const child = new EventEmitter();
    child.sent = [];
    child.killed = false;
    child.postMessage = (message, transfer) => child.sent.push([message, transfer]);
    child.kill = () => { child.killed = true; };
    children.push(child);
    forks.push([file, args]);
    return child;
  };
  class MessageChannelMain {
    constructor() { this.port1 = { name: 'worker end' }; this.port2 = { name: 'page end' }; MessageChannelMain.made.push(this); }
  }
  MessageChannelMain.made = [];
  let clock = 1000000;
  const state = { ready };
  const model = { ready: () => state.ready, paths: () => (state.ready ? PATHS : null) };
  const hearing = createHearing({ fork, MessageChannelMain, model, now: () => clock });
  t.after(() => hearing.stop());
  return { hearing, children, forks, MessageChannelMain, state, tick: (ms) => { clock += ms; } };
}

test('available() follows the model; start() does nothing without it', (t) => {
  const { hearing, forks, state } = setup(t, { ready: false });
  assert.strictEqual(hearing.available(), false);
  assert.strictEqual(hearing.start('k'), false);
  assert.strictEqual(forks.length, 0);
  state.ready = true;
  assert.strictEqual(hearing.available(), true);
});

test('start() forks the worker with the model files, and tells it the keywords and the numbers', (t) => {
  const { hearing, children, forks } = setup(t);
  assert.strictEqual(hearing.start('▁HE Y ▁BU D D Y @hey_buddy\n'), true);
  assert.strictEqual(forks.length, 1);
  assert.ok(forks[0][0].endsWith('hearing-worker.js'));
  assert.deepStrictEqual(JSON.parse(forks[0][1].at(-1)), PATHS);
  assert.deepStrictEqual(children[0].sent, [[{ type: 'start', keywords: '▁HE Y ▁BU D D Y @hey_buddy\n', kws: WAKE_KWS, names: [] }, undefined]]);
  assert.strictEqual(hearing.running(), true);
});

test('the same keywords again change nothing; other keywords go to the same worker', (t) => {
  const { hearing, children, forks } = setup(t);
  hearing.start('a');
  hearing.start('a');
  assert.strictEqual(children[0].sent.length, 1);
  hearing.start('b');
  assert.strictEqual(forks.length, 1);
  assert.strictEqual(children[0].sent.length, 2);
  assert.strictEqual(children[0].sent[1][0].keywords, 'b');
});

test('the one-word names go to the worker with the keywords, and a change of names alone is told too', (t) => {
  const { hearing, children } = setup(t);
  hearing.start('a', ['max', 'buddy']);
  assert.deepStrictEqual(children[0].sent[0][0].names, ['max', 'buddy']);
  hearing.start('a', ['max', 'buddy']);
  assert.strictEqual(children[0].sent.length, 1);
  hearing.start('a', ['buddy']);
  assert.strictEqual(children[0].sent.length, 2);
  assert.deepStrictEqual(children[0].sent[1][0].names, ['buddy']);
});

test('portForPage() gives the page one end of a new channel and the worker the other', (t) => {
  const { hearing, children, MessageChannelMain } = setup(t);
  assert.strictEqual(hearing.portForPage(), null, 'no worker, no port');
  hearing.start('a');
  const port = hearing.portForPage();
  assert.strictEqual(port.name, 'page end');
  const [message, transfer] = children[0].sent.at(-1);
  assert.deepStrictEqual(message, { type: 'port' });
  assert.strictEqual(transfer[0].name, 'worker end');
  assert.notStrictEqual(hearing.portForPage(), port);
  assert.strictEqual(MessageChannelMain.made.length, 2);
});

test('stop() ends the worker; a later exit is not a crash; start() makes a new one', (t) => {
  const { hearing, children, forks } = setup(t);
  hearing.start('a');
  hearing.stop();
  assert.strictEqual(children[0].killed, true);
  assert.strictEqual(hearing.running(), false);
  children[0].emit('exit', 0);
  assert.strictEqual(forks.length, 1);
  assert.strictEqual(hearing.available(), true);
  hearing.start('a');
  assert.strictEqual(forks.length, 2);
});

test('a crash starts the worker again with the same keywords and says so, so the page can get a new port', (t) => {
  const { hearing, children, forks } = setup(t);
  let restarts = 0;
  hearing.onRestart(() => { restarts += 1; });
  hearing.start('keys');
  children[0].emit('exit', 1);
  assert.strictEqual(forks.length, 2);
  assert.strictEqual(children[1].sent[0][0].keywords, 'keys');
  assert.strictEqual(restarts, 1);
  assert.strictEqual(hearing.available(), true);
});

test('two crashes within 60 s: it gives up, Vosk takes over, and it stays down', (t) => {
  const { hearing, children, forks, tick } = setup(t);
  const failed = [];
  hearing.onFail(() => failed.push(1));
  hearing.start('keys');
  children[0].emit('exit', 1);
  tick(20000);
  children[1].emit('exit', 1);
  assert.strictEqual(forks.length, 2, 'no third worker');
  assert.strictEqual(hearing.available(), false);
  assert.strictEqual(hearing.running(), false);
  assert.deepStrictEqual(failed, [1]);
  assert.strictEqual(hearing.start('keys'), false);
  assert.strictEqual(forks.length, 2);
});

test('crashes more than 60 s apart each get a new worker', (t) => {
  const { hearing, children, forks, tick } = setup(t);
  hearing.start('keys');
  children[0].emit('exit', 1);
  tick(61000);
  children[1].emit('exit', 1);
  assert.strictEqual(forks.length, 3);
  assert.strictEqual(hearing.available(), true);
});

test('an error answer (the model would not load) counts as a crash: the worker is ended and started again, then given up', (t) => {
  const { hearing, children, forks, tick } = setup(t);
  hearing.start('keys');
  children[0].emit('message', { type: 'error', what: 'load' });
  assert.strictEqual(children[0].killed, true);
  assert.strictEqual(forks.length, 2);
  tick(1000);
  children[1].emit('message', { type: 'error', what: 'load' });
  assert.strictEqual(hearing.available(), false);
  assert.strictEqual(forks.length, 2);
});

test('a fork that throws is a failure too: nothing runs, it is given up, and onFail says so', () => {
  const throwing = createHearing({
    fork: () => { throw new Error('no process'); },
    MessageChannelMain: class {},
    model: { ready: () => true, paths: () => PATHS },
  });
  const failed = [];
  throwing.onFail(() => failed.push(1));
  assert.strictEqual(throwing.start('k'), false);
  assert.strictEqual(throwing.running(), false);
  assert.strictEqual(throwing.available(), false);
  assert.deepStrictEqual(failed, [1]);
});

test('broken(): the page says the port is dead; the worker is ended and started again, and a second time within a minute gives up', (t) => {
  const { hearing, children, forks, tick } = setup(t);
  let restarts = 0;
  hearing.onRestart(() => { restarts += 1; });
  hearing.broken();
  assert.strictEqual(forks.length, 0, 'nothing wanted, nothing to break');
  hearing.start('keys');
  hearing.broken();
  assert.strictEqual(children[0].killed, true);
  assert.strictEqual(forks.length, 2);
  assert.strictEqual(children[1].sent[0][0].keywords, 'keys');
  assert.strictEqual(restarts, 1);
  tick(5000);
  hearing.broken();
  assert.strictEqual(hearing.available(), false);
  assert.strictEqual(forks.length, 2);
});

test('messages from an old worker are ignored', (t) => {
  const { hearing, children, forks } = setup(t);
  hearing.start('a');
  hearing.stop();
  hearing.start('a');
  children[0].emit('exit', 1);
  children[0].emit('message', { type: 'error', what: 'load' });
  assert.strictEqual(forks.length, 2);
  assert.strictEqual(hearing.available(), true);
});
