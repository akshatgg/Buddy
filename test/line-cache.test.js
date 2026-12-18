'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLineCache } = require('../src/main/line-cache');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const floats = (...v) => Float32Array.from(v).buffer;

test('a line put in is got back at once from memory, and from the file after a restart', async (t) => {
  const dir = tmp(t);
  const cache = createLineCache({ dir, model: 'm1' });
  assert.strictEqual(await cache.get('af_heart', 'Yes?'), null);
  assert.strictEqual(cache.has('af_heart', 'Yes?'), false);
  await cache.put('af_heart', 'Yes?', floats(0.25, -0.5, 1));
  assert.strictEqual(cache.has('af_heart', 'Yes?'), true);
  assert.deepStrictEqual(Array.from(new Float32Array(await cache.get('af_heart', 'Yes?'))), [0.25, -0.5, 1]);
  const later = createLineCache({ dir, model: 'm1' });
  assert.strictEqual(later.has('af_heart', 'Yes?'), false, 'not in memory yet');
  assert.deepStrictEqual(Array.from(new Float32Array(await later.get('af_heart', 'Yes?'))), [0.25, -0.5, 1]);
  assert.strictEqual(later.has('af_heart', 'Yes?'), true, 'kept in memory once read');
});

test('a line is kept apart by voice, by text and by model', async (t) => {
  const dir = tmp(t);
  const a = createLineCache({ dir, model: 'm1' });
  await a.put('af_heart', 'Yes?', floats(1));
  assert.strictEqual(await a.get('am_michael', 'Yes?'), null);
  assert.strictEqual(await a.get('af_heart', 'Yes'), null);
  assert.strictEqual(await createLineCache({ dir, model: 'm2' }).get('af_heart', 'Yes?'), null);
});

test('a damaged or empty file is not used', async (t) => {
  const dir = tmp(t);
  const cache = createLineCache({ dir, model: 'm1' });
  await cache.put('af_heart', 'Yes?', floats(1, 2));
  const file = fs.readdirSync(dir).find((f) => f.endsWith('.f32'));
  fs.writeFileSync(path.join(dir, file), Buffer.from([1, 2, 3])); // not a whole number of floats
  assert.strictEqual(await createLineCache({ dir, model: 'm1' }).get('af_heart', 'Yes?'), null);
  fs.writeFileSync(path.join(dir, file), Buffer.alloc(0));
  assert.strictEqual(await createLineCache({ dir, model: 'm1' }).get('af_heart', 'Yes?'), null);
});

test('nothing empty is kept, and a folder that cannot be written is no failure', async (t) => {
  const dir = tmp(t);
  const cache = createLineCache({ dir, model: 'm1' });
  await cache.put('af_heart', 'Yes?', new ArrayBuffer(0));
  assert.strictEqual(cache.has('af_heart', 'Yes?'), false);
  const blocked = createLineCache({ dir: path.join(dir, 'file-not-folder', 'x'), model: 'm1' });
  fs.writeFileSync(path.join(dir, 'file-not-folder'), 'x');
  await blocked.put('af_heart', 'Yes?', floats(1));
  assert.strictEqual(blocked.has('af_heart', 'Yes?'), true, 'still in memory');
});

test('what get() returns is a copy: playing it can never change the cache', async (t) => {
  const cache = createLineCache({ dir: tmp(t), model: 'm1' });
  await cache.put('af_heart', 'Yes?', floats(1, 2));
  const one = await cache.get('af_heart', 'Yes?');
  new Float32Array(one)[0] = 9;
  assert.strictEqual(new Float32Array(await cache.get('af_heart', 'Yes?'))[0], 1);
});

test('the file names say nothing of the text', async (t) => {
  const dir = tmp(t);
  await createLineCache({ dir, model: 'm1' }).put('af_heart', 'Okay, not sent.', floats(1));
  assert.ok(fs.readdirSync(dir).every((f) => /^[0-9a-f]{40}\.f32$/.test(f)));
});
