'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { GRID, gridError, gridToPixels, pixelsToGrid, isGridAction } = require('../shared/agent/grid');

const SIZE = { width: 1280, height: 800 };

test('points on the 0-1000 grid become picture pixels', () => {
  assert.deepStrictEqual(gridToPixels({ type: 'click_at', x: 500, y: 500 }, SIZE), { type: 'click_at', x: 640, y: 400 });
  assert.deepStrictEqual(gridToPixels({ type: 'click_at', x: 0, y: 0, double: true }, SIZE), { type: 'click_at', x: 0, y: 0, double: true });
  assert.deepStrictEqual(gridToPixels({ type: 'click_at', x: 1000, y: 1000 }, SIZE), { type: 'click_at', x: 1279, y: 799 }, 'the far edge stays on the picture');
  assert.deepStrictEqual(
    gridToPixels({ type: 'drag', from: { x: 100, y: 200 }, to: { x: 900, y: 800 } }, SIZE),
    { type: 'drag', from: { x: 128, y: 160 }, to: { x: 1152, y: 640 } },
  );
  assert.deepStrictEqual(gridToPixels({ type: 'zoom', x: 250, y: 250, w: 500, h: 500 }, SIZE), { type: 'zoom', x: 320, y: 200, w: 640, h: 400 });
});

test('other actions pass through untouched; the input is never changed', () => {
  const click = { type: 'click', id: 'e1' };
  assert.strictEqual(gridToPixels(click, SIZE), click);
  const at = { type: 'click_at', x: 500, y: 500 };
  gridToPixels(at, SIZE);
  assert.deepStrictEqual(at, { type: 'click_at', x: 500, y: 500 });
});

test('which actions use the grid', () => {
  for (const type of ['click_at', 'drag', 'zoom']) assert.strictEqual(isGridAction({ type }), true, type);
  for (const type of ['click', 'type', 'look']) assert.strictEqual(isGridAction({ type }), false, type);
});

test('values outside 0-1000 are refused with a reason', () => {
  assert.strictEqual(gridError({ type: 'click_at', x: 0, y: 1000 }), null);
  assert.match(gridError({ type: 'click_at', x: 1001, y: 5 }), /0-1000/);
  assert.match(gridError({ type: 'click_at', x: 5, y: -1 }), /0-1000/);
  assert.match(gridError({ type: 'drag', from: { x: 1, y: 2 }, to: { x: 3, y: 2000 } }), /0-1000/);
  assert.strictEqual(gridError({ type: 'zoom', x: 100, y: 100, w: 900, h: 900 }), null);
  assert.match(gridError({ type: 'zoom', x: 600, y: 100, w: 500, h: 100 }), /0-1000/, 'a zoom box that runs off the grid');
  assert.strictEqual(gridError({ type: 'click', id: 'e1' }), null);
});

test('pixels go back to the grid for the screen list, within 0-1000', () => {
  assert.deepStrictEqual(pixelsToGrid(640, 400, SIZE), { x: 500, y: 500 });
  assert.deepStrictEqual(pixelsToGrid(0, 0, SIZE), { x: 0, y: 0 });
  assert.deepStrictEqual(pixelsToGrid(1279, 799, SIZE), { x: 999, y: 999 });
  assert.strictEqual(GRID, 1000);
});
