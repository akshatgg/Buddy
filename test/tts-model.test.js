'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createTtsModel, tarCommand } = require('../src/main/tts-model');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const FILES = { model: 'model.onnx', voices: 'voices.bin', tokens: 'tokens.txt', dataDir: 'espeak-ng-data', lexiconUs: 'lex-us.txt', lexiconZh: 'lex-zh.txt' };
const KEEP = ['model.onnx', 'voices.bin', 'tokens.txt', 'espeak-ng-data', 'lex-us.txt', 'lex-zh.txt', 'lex-gb.txt', 'dict', 'LICENSE'];

/** What the archive holds once unpacked, as { path: body } (a folder is a path with a trailing slash). */
const ARCHIVE = {
  'model.onnx': 'MODEL', 'voices.bin': 'VOICES', 'tokens.txt': 'T', 'lex-us.txt': 'US', 'lex-zh.txt': 'ZH', 'lex-gb.txt': 'GB', LICENSE: 'MIT',
  'espeak-ng-data/en_dict': 'dict', 'espeak-ng-data/voices/a': 'v', 'dict/jieba.dict.utf8': 'j',
  'date-zh.fst': 'F', 'README.md': 'r', 'generate_voices_bin.py': 'py', 'stray/deep/file.txt': 'x',
};

function write(dir, entries) {
  for (const [name, body] of Object.entries(entries)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
}

function setup(t, { entries = ARCHIVE, status = 200, specPatch = {}, chunks = 1, extract, body: bodyIn } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-tts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const body = bodyIn || Buffer.from('pretend this is a 350 MB archive '.repeat(50));
  const spec = {
    name: 'kokoro-x', file: 'kokoro-x.tar.bz2', url: 'https://example.test/kokoro-x.tar.bz2', sha256: sha(body), bytes: body.length,
    keep: KEEP, keepSuffixes: ['.fst'], files: FILES, sampleRate: 24000, ...specPatch,
  };
  const calls = [];
  const extracted = [];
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
  const fakeExtract = extract || (async (archive, into) => {
    extracted.push({ archive, existed: fs.existsSync(archive), into });
    write(into, entries);
  });
  const make = (env = {}) => createTtsModel({ dir, env, fetchImpl, spec, extract: fakeExtract });
  return { dir, spec, calls, extracted, make, model: make(), body };
}

test('ensure() downloads, checks size and hash, unpacks, keeps only what is needed, and deletes the archive', async (t) => {
  const { dir, model, extracted, calls } = setup(t, { chunks: 4 });
  assert.strictEqual(model.ready(), false);
  assert.strictEqual(model.paths(), null);
  assert.strictEqual(model.state(), 'missing');
  const seen = [];
  await model.ensure({ onProgress: (p) => seen.push(p) });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(extracted[0].existed, true, 'the archive was there while it was unpacked');
  assert.strictEqual(model.ready(), true);
  assert.strictEqual(model.state(), 'ready');
  assert.strictEqual(model.percent(), 100);
  assert.strictEqual(seen.at(-1), 100);
  assert.ok(seen.every((p, i) => i === 0 || p >= seen[i - 1]), 'progress only goes up');
  const folder = path.join(dir, 'kokoro-x');
  const left = fs.readdirSync(folder).sort();
  assert.deepStrictEqual(left, ['LICENSE', 'date-zh.fst', 'dict', 'espeak-ng-data', 'lex-gb.txt', 'lex-us.txt', 'lex-zh.txt', 'model.onnx', 'tokens.txt', 'voices.bin']);
  assert.deepStrictEqual(fs.readdirSync(dir), ['kokoro-x'], 'no archive, no part file, no side folder');
  assert.strictEqual(fs.readFileSync(path.join(folder, 'espeak-ng-data', 'voices', 'a'), 'utf8'), 'v');
});

test('paths() are the files the engine loads, and the lexicon list is the English one then the Chinese one', async (t) => {
  const { dir, model } = setup(t);
  await model.ensure();
  const folder = path.join(dir, 'kokoro-x');
  assert.deepStrictEqual(model.paths(), {
    model: path.join(folder, 'model.onnx'),
    voices: path.join(folder, 'voices.bin'),
    tokens: path.join(folder, 'tokens.txt'),
    dataDir: path.join(folder, 'espeak-ng-data'),
    lexicon: `${path.join(folder, 'lex-us.txt')},${path.join(folder, 'lex-zh.txt')}`,
  });
});

test('a second ensure() while one runs shares it; once ready it does not download again', async (t) => {
  const { model, calls } = setup(t, { chunks: 3 });
  const a = model.ensure();
  const b = model.ensure();
  assert.strictEqual(model.state(), 'getting');
  await Promise.all([a, b]);
  assert.strictEqual(calls.length, 1);
  await model.ensure();
  assert.strictEqual(calls.length, 1);
});

test('a model already on disk is ready on a new start, with no download', async (t) => {
  const { make, calls, model } = setup(t);
  await model.ensure();
  const again = make();
  assert.strictEqual(again.ready(), true);
  await again.ensure();
  assert.strictEqual(calls.length, 1);
});

test('the wrong size or the wrong hash is refused, and nothing is left behind', async (t) => {
  const wrongHash = setup(t, { specPatch: { sha256: 'a'.repeat(64) } });
  await assert.rejects(wrongHash.model.ensure(), (err) => err.code === 'model_failed' && /checksum/.test(err.message));
  assert.strictEqual(wrongHash.model.ready(), false);
  assert.strictEqual(wrongHash.model.state(), 'failed');
  assert.deepStrictEqual(fs.readdirSync(wrongHash.dir), []);
  assert.strictEqual(wrongHash.extracted.length, 0, 'a bad file is never unpacked');

  const wrongSize = setup(t, { specPatch: { bytes: 5 } });
  await assert.rejects(wrongSize.model.ensure(), (err) => err.code === 'model_failed');
  assert.deepStrictEqual(fs.readdirSync(wrongSize.dir), []);
});

test('a failed download can be tried again', async (t) => {
  const { dir, spec, body } = setup(t);
  let fail = true;
  const fetchImpl = async () => (fail ? new Response(null, { status: 503 }) : new Response(body, { status: 200 }));
  const model = createTtsModel({ dir, fetchImpl, spec, extract: async (a, into) => write(into, ARCHIVE) });
  await assert.rejects(model.ensure(), (err) => err.code === 'model_failed' && /503/.test(err.message));
  assert.strictEqual(model.state(), 'failed');
  fail = false;
  await model.ensure();
  assert.strictEqual(model.ready(), true);
});

test('a network error is a model_failed too', async (t) => {
  const { dir, spec } = setup(t);
  const model = createTtsModel({ dir, spec, fetchImpl: async () => { throw new TypeError('fetch failed'); }, extract: async () => {} });
  await assert.rejects(model.ensure(), (err) => err.code === 'model_failed');
  assert.strictEqual(model.state(), 'failed');
});

test('an archive with a file missing is refused and leaves no half model', async (t) => {
  const { entries } = { entries: { ...ARCHIVE } };
  delete entries['voices.bin'];
  const { dir, model } = setup(t, { entries });
  await assert.rejects(model.ensure(), (err) => err.code === 'model_failed' && /missing/.test(err.message));
  assert.strictEqual(model.ready(), false);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('an unpacking that fails is model_failed, and the archive is still deleted', async (t) => {
  const { dir, model } = setup(t, { extract: async () => { throw new Error('tar: broken'); } });
  await assert.rejects(model.ensure(), (err) => err.code === 'model_failed' && /unpack/.test(err.message));
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('the unpacked folder replaces an older half one only when whole', async (t) => {
  const { dir, model } = setup(t);
  fs.mkdirSync(path.join(dir, 'kokoro-x'));
  fs.writeFileSync(path.join(dir, 'kokoro-x', 'model.onnx'), 'half'); // the rest missing
  assert.strictEqual(model.ready(), false);
  await model.ensure();
  assert.strictEqual(fs.readFileSync(path.join(dir, 'kokoro-x', 'model.onnx'), 'utf8'), 'MODEL');
});

test('a developer folder named by BUDDY_TTS_MODEL_DIR is used as it is, with no download', async (t) => {
  const { make, calls } = setup(t);
  const dev = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-tts-dev-'));
  t.after(() => fs.rmSync(dev, { recursive: true, force: true }));
  write(dev, { 'model.onnx': 'm', 'voices.bin': 'v', 'tokens.txt': 't', 'lex-us.txt': 'u', 'lex-zh.txt': 'z', 'espeak-ng-data/x': 'e' });
  const model = make({ BUDDY_TTS_MODEL_DIR: dev });
  assert.strictEqual(model.ready(), true);
  assert.strictEqual(model.paths().model, path.join(dev, 'model.onnx'));
  await model.ensure();
  assert.strictEqual(calls.length, 0);
  const empty = make({ BUDDY_TTS_MODEL_DIR: path.join(dev, 'nowhere') });
  assert.strictEqual(empty.ready(), false);
});

test('a spec without a hash is "not published"', async (t) => {
  const { model } = setup(t, { specPatch: { sha256: null } });
  await assert.rejects(model.ensure(), (err) => err.code === 'not_published');
});

test('remove() deletes the model, so that it can be downloaded again', async (t) => {
  const { model, dir } = setup(t);
  await model.ensure();
  model.remove();
  assert.strictEqual(model.ready(), false);
  assert.strictEqual(model.state(), 'missing');
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('tar: the system one on the Mac, and Windows\' own tar.exe by its full path (a tar from Git would read C: as a host)', () => {
  assert.strictEqual(tarCommand({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: () => true }), 'C:\\Windows\\System32\\tar.exe');
  assert.strictEqual(tarCommand({ platform: 'win32', env: {}, exists: () => true }), 'C:\\Windows\\System32\\tar.exe');
  assert.strictEqual(tarCommand({ platform: 'win32', env: {}, exists: () => false }), 'tar');
  assert.strictEqual(tarCommand({ platform: 'darwin', env: {}, exists: (p) => p === '/usr/bin/tar' }), '/usr/bin/tar');
  assert.strictEqual(tarCommand({ platform: 'linux', env: {}, exists: () => false }), 'tar');
});

test('with the real system tar: a .tar.bz2 with one top folder is unpacked and pruned', { skip: process.platform === 'win32' }, async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-tts-real-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const top = path.join(work, 'src', 'kokoro-x');
  write(top, ARCHIVE);
  const archive = path.join(work, 'a.tar.bz2');
  try {
    execFileSync(tarCommand(), ['-cjf', archive, '-C', path.join(work, 'src'), 'kokoro-x']);
  } catch {
    t.skip('this computer cannot make a .tar.bz2');
    return;
  }
  const body = fs.readFileSync(archive);
  const dir = path.join(work, 'user');
  const spec = { name: 'kokoro-x', file: 'kokoro-x.tar.bz2', url: 'https://example.test/x', sha256: sha(body), bytes: body.length, keep: KEEP, keepSuffixes: ['.fst'], files: FILES, folder: 'kokoro-x' };
  const model = createTtsModel({ dir, spec, fetchImpl: async () => new Response(body, { status: 200 }) });
  await model.ensure();
  assert.strictEqual(model.ready(), true);
  const left = fs.readdirSync(path.join(dir, 'kokoro-x')).sort();
  assert.deepStrictEqual(left, ['LICENSE', 'date-zh.fst', 'dict', 'espeak-ng-data', 'lex-gb.txt', 'lex-us.txt', 'lex-zh.txt', 'model.onnx', 'tokens.txt', 'voices.bin']);
  assert.deepStrictEqual(fs.readdirSync(dir), ['kokoro-x']);
});
