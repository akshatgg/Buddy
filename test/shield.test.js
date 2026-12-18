'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createShield } = require('../src/main/shield');

function make(platform = 'win32') {
  const app = new EventEmitter();
  const windows = [];
  const win = (destroyed = false) => {
    const w = { protection: null, isDestroyed: () => destroyed, setContentProtection(v) { this.protection = v; } };
    windows.push(w);
    return w;
  };
  const BrowserWindow = { getAllWindows: () => windows };
  return { app, win, shield: createShield({ app, BrowserWindow, platform }) };
}

test('on Windows every window is protected while a job runs, and let go after', () => {
  const { shield, win } = make();
  const a = win();
  const b = win();
  const gone = win(true);
  shield.set(true);
  assert.deepStrictEqual([a.protection, b.protection, gone.protection], [true, true, null]);
  assert.strictEqual(shield.active(), true);
  shield.set(false);
  assert.deepStrictEqual([a.protection, b.protection], [false, false]);
  assert.strictEqual(shield.active(), false);
});

test('a window made during the job is protected at once; one made outside a job is not', () => {
  const { shield, app, win } = make();
  const early = win();
  app.emit('browser-window-created', {}, early);
  assert.strictEqual(early.protection, null);
  shield.set(true);
  const late = win();
  app.emit('browser-window-created', {}, late);
  assert.strictEqual(late.protection, true);
});

test('off Windows it does nothing', () => {
  const { shield, win, app } = make('darwin');
  const a = win();
  shield.set(true);
  app.emit('browser-window-created', {}, a);
  assert.strictEqual(a.protection, null);
  assert.strictEqual(shield.active(), false);
});
