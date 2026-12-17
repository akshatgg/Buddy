'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createHoldToTalk } = require('../src/main/hold-to-talk');

function setup({ on = true, buddyOn = true, key, visible = false, accepts = true } = {}) {
  const data = { holdToTalkOn: on, ...(key ? { holdKey: key } : {}) };
  const log = [];
  let hold = null;
  const keyWatch = {
    setHold(value) {
      if (value !== null && !accepts) return false;
      hold = value;
      log.push(['setHold', value && value.key]);
      return true;
    },
  };
  const state = { visible, buddyOn };
  let openGate = Promise.resolve();
  const actions = { open: async () => { log.push(['open:begin']); await openGate; state.visible = true; log.push(['open:end']); } };
  const panel = { isVisible: () => state.visible, send: (channel, phase) => log.push([channel, phase]) };
  const h = createHoldToTalk({ store: { get: (k) => data[k] }, keyWatch, power: { isOn: () => state.buddyOn }, actions, panel });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { h, log, data, state, hold: () => hold, tick, gate: (p) => { openGate = p; } };
}

test('off by default: nothing is listened for', () => {
  const s = setup({ on: false });
  assert.strictEqual(s.h.refresh(), false);
  assert.deepStrictEqual(s.log, [['setHold', null]]);
});

test('on: Right Option unless another key is chosen; a key that is not one of the offered is the default', () => {
  const a = setup();
  assert.strictEqual(a.h.refresh(), true);
  assert.deepStrictEqual(a.log, [['setHold', 'RightOption']]);
  const b = setup({ key: 'RightCommand' });
  b.h.refresh();
  assert.deepStrictEqual(b.log, [['setHold', 'RightCommand']]);
  const c = setup({ key: 'Space' });
  c.h.refresh();
  assert.deepStrictEqual(c.log, [['setHold', 'RightOption']]);
});

test('Buddy off: nothing is listened for; and a key the watch refuses leaves it off', () => {
  const off = setup({ buddyOn: false });
  assert.strictEqual(off.h.refresh(), false);
  assert.deepStrictEqual(off.log, [['setHold', null]]);
  const refused = setup({ accepts: false });
  assert.strictEqual(refused.h.refresh(), false);
  assert.deepStrictEqual(refused.log, [['setHold', null]]);
});

test('a hold opens the panel, then tells it to listen; the release tells it so, in order', async () => {
  const s = setup();
  s.h.refresh();
  s.hold().onStart();
  await s.tick();
  assert.deepStrictEqual(s.log.slice(1), [['open:begin'], ['open:end'], ['panel:hold', 'start']]);
  s.hold().onEnd('release');
  await s.tick();
  assert.deepStrictEqual(s.log.at(-1), ['panel:hold', 'end']);
});

test('a hold with the panel already open does not open it again', async () => {
  const s = setup({ visible: true });
  s.h.refresh();
  s.hold().onStart();
  await s.tick();
  assert.deepStrictEqual(s.log.slice(1), [['panel:hold', 'start']]);
});

test('let go while the panel is still opening: the page still hears start first, then end', async () => {
  const s = setup();
  let open;
  s.gate(new Promise((resolve) => { open = resolve; }));
  s.h.refresh();
  s.hold().onStart();
  s.hold().onEnd('release');
  await s.tick();
  assert.deepStrictEqual(s.log.filter(([k]) => k === 'panel:hold'), []);
  open();
  await s.tick();
  assert.deepStrictEqual(s.log.filter(([k]) => k === 'panel:hold'), [['panel:hold', 'start'], ['panel:hold', 'end']]);
});

test('a press that arrives as Buddy goes off starts nothing', async () => {
  const s = setup();
  s.h.refresh();
  s.state.buddyOn = false;
  s.hold().onStart();
  await s.tick();
  assert.deepStrictEqual(s.log.slice(1), []);
});

test('a panel that cannot be opened is logged, not thrown, and the next hold still works', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...a) => warnings.push(a));
  const log = [];
  let calls = 0;
  let hold = null;
  const h = createHoldToTalk({
    store: { get: (k) => ({ holdToTalkOn: true })[k] },
    keyWatch: { setHold: (v) => { hold = v; return true; } },
    power: { isOn: () => true },
    actions: { open: async () => { calls += 1; if (calls === 1) throw Object.assign(new Error('x'), { code: 'no_panel' }); } },
    panel: { isVisible: () => false, send: (c, p) => log.push([c, p]) },
  });
  h.refresh();
  hold.onStart();
  hold.onEnd('release');
  hold.onStart();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(warnings, [['[buddy] hold to talk:', 'no_panel']]);
  assert.deepStrictEqual(log, [['panel:hold', 'end'], ['panel:hold', 'start']], 'the first start failed; its end and the next start still go');
});
