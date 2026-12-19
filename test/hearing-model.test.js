'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHearingModel, unpackTarGz } = require('../src/main/hearing-model');
const { HEARING_MODEL } = require('../shared/hearing-model');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const FILES = { encoder: 'enc.onnx', decoder: 'dec.onnx', joiner: 'join.onnx', tokens: 'tokens.txt', vad: 'vad.onnx' };

/** A .tar.gz of { name: body } (ustar headers, no tools needed). */
function tarGz(entries) {
  const blocks = [];
  for (const [name, body] of Object.entries(entries)) {
    const data = Buffer.from(body);
    const head = Buffer.alloc(512);
    head.write(name, 0, 100);
    head.write('0000644\0', 100);
    head.write('0000000\0', 108);
    head.write('0000000\0', 116);
    head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    head.write('00000000000\0', 136);
    head.write('        ', 148);
    head.write('0', 156);
    head.write('ustar\0', 257);
    head.write('00', 263);
    let sum = 0;
    for (const byte of head) sum += byte;
    head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

const GOOD = { 'enc.onnx': 'E', 'dec.onnx': 'D', 'join.onnx': 'J', 'tokens.txt': 'T', 'vad.onnx': 'V', 'LICENSE-NOTES.txt': 'n' };

function setup(t, { entries = GOOD, status = 200, specPatch = {}, chunks = 1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-hm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const body = tarGz(entries);
  const spec = { name: 'hm1', file: 'hm1.tar.gz', url: 'https://example.test/hm1.tar.gz', sha256: sha(body), bytes: body.length, files: FILES, ...specPatch };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const size = Math.max(1, Math.ceil(body.length / chunks));
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < body.length; i += size) c.enqueue(new Uint8Array(body.subarray(i, i + size)));
        c.close();
      },
    });
    return new Response(status === 200 ? stream : null, { status });
  };
  const make = (env = {}) => createHearingModel({ dir, env, fetchImpl, spec });
  return { dir, spec, calls, make, model: make() };
}

test('the spec is the published layout; the hash stays empty until the owner publishes', () => {
  assert.strictEqual(HEARING_MODEL.tag, 'hearing-model-1');
  assert.strictEqual(HEARING_MODEL.file, 'hearing-model-1.tar.gz');
  assert.deepStrictEqual(Object.keys(HEARING_MODEL.files), ['encoder', 'decoder', 'joiner', 'tokens', 'vad']);
  assert.ok(HEARING_MODEL.url.endsWith('/hearing-model-1/hearing-model-1.tar.gz'));
});

test('ensure() downloads, checks hash and size, unpacks the five files, and leaves nothing else behind', async (t) => {
  const { dir, model } = setup(t, { chunks: 3 });
  assert.strictEqual(model.ready(), false);
  assert.strictEqual(model.paths(), null);
  const seen = [];
  await model.ensure({ onProgress: (p) => seen.push(p) });
  assert.strictEqual(model.ready(), true);
  assert.strictEqual(model.state(), 'ready');
  assert.strictEqual(model.percent(), 100);
  assert.strictEqual(seen.at(-1), 100);
  const paths = model.paths();
  assert.strictEqual(paths.encoder, path.join(dir, 'hm1', 'enc.onnx'));
  assert.strictEqual(fs.readFileSync(paths.vad, 'utf8'), 'V');
  assert.deepStrictEqual(fs.readdirSync(dir), ['hm1']);
});

test('while the hash is not filled in, ensure() refuses with not_published and fetches nothing', async (t) => {
  const { calls, make } = setup(t, { specPatch: { sha256: null, bytes: null } });
  const model = make();
  await assert.rejects(model.ensure({}), (e) => e.code === 'not_published');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(model.ready(), false);
});

test('BUDDY_HEARING_MODEL_DIR with all five files is ready at once and is what paths() gives', (t) => {
  const { make } = setup(t, { specPatch: { sha256: null, bytes: null } });
  const dev = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-hm-dev-'));
  t.after(() => fs.rmSync(dev, { recursive: true, force: true }));
  for (const f of Object.values(FILES)) fs.writeFileSync(path.join(dev, f), 'x');
  const model = make({ BUDDY_HEARING_MODEL_DIR: dev });
  assert.strictEqual(model.ready(), true);
  assert.strictEqual(model.paths().tokens, path.join(dev, 'tokens.txt'));
  return model.ensure({}); // nothing to fetch, nothing to refuse
});

test('a dev folder that lacks a file is not used', (t) => {
  const { make } = setup(t);
  const dev = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-hm-dev-'));
  t.after(() => fs.rmSync(dev, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dev, 'tokens.txt'), 'x');
  const model = make({ BUDDY_HEARING_MODEL_DIR: dev });
  assert.strictEqual(model.ready(), false);
  assert.strictEqual(model.paths(), null);
});

test('another hash: model_failed, nothing ready, nothing left', async (t) => {
  const { dir, model } = setup(t, { specPatch: { sha256: 'a'.repeat(64) } });
  await assert.rejects(model.ensure({}), (e) => e.code === 'model_failed');
  assert.strictEqual(model.ready(), false);
  assert.strictEqual(model.state(), 'failed');
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('another size: model_failed', async (t) => {
  const { dir, spec, model } = setup(t);
  spec.bytes += 1;
  await assert.rejects(model.ensure({}), (e) => e.code === 'model_failed');
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('an archive that lacks one of the five files is model_failed and leaves nothing', async (t) => {
  const { 'vad.onnx': _gone, ...partial } = GOOD; // eslint-disable-line no-unused-vars
  const { dir, model } = setup(t, { entries: partial });
  await assert.rejects(model.ensure({}), (e) => e.code === 'model_failed');
  assert.strictEqual(model.ready(), false);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('HTTP 404 and a dead network are model_failed', async (t) => {
  const { model } = setup(t, { status: 404 });
  await assert.rejects(model.ensure({}), (e) => e.code === 'model_failed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-hm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const offline = createHearingModel({ dir, env: {}, spec: { ...HEARING_MODEL, sha256: 'a', bytes: 1 }, fetchImpl: async () => { throw new Error('offline'); } });
  await assert.rejects(offline.ensure({}), (e) => e.code === 'model_failed');
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('two ensure() at once fetch once; ready fetches nothing', async (t) => {
  const { model, calls } = setup(t);
  await Promise.all([model.ensure({}), model.ensure({})]);
  assert.strictEqual(calls.length, 1);
  await model.ensure({});
  assert.strictEqual(calls.length, 1);
});

test('unpackTarGz keeps only plain files at the archive root: no folders, no ._ files, no way out of the folder', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-hm-out-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const names = unpackTarGz(tarGz({ './a.txt': 'A', 'sub/b.txt': 'B', '../evil.txt': 'X', '._a.txt': 'junk', 'c.txt': 'C' }), out);
  assert.deepStrictEqual(names.sort(), ['a.txt', 'c.txt']);
  assert.deepStrictEqual(fs.readdirSync(out).sort(), ['a.txt', 'c.txt']);
  assert.ok(!fs.existsSync(path.join(out, '..', 'evil.txt')));
});
