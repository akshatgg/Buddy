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

function setup(t, { entries = ARCHIVE, status = 200, specPatch = {}, chunks = 1, extract, body: bodyIn, rangeSupport = true, rangeTotal = null, breakAfter = null } = {}) {
  const ranges = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-tts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const body = bodyIn || Buffer.from('pretend this is a 350 MB archive '.repeat(50));
  const spec = {
    name: 'kokoro-x', file: 'kokoro-x.tar.bz2', url: 'https://example.test/kokoro-x.tar.bz2', sha256: sha(body), bytes: body.length,
    keep: KEEP, keepSuffixes: ['.fst'], files: FILES, sampleRate: 24000, ...specPatch,
  };
  const calls = [];
  const extracted = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    const range = init && init.headers && init.headers.Range;
    ranges.push(range || null);
    let from = 0;
    const headers = {};
    let code = status;
    if (range && rangeSupport) {
      from = Number(/bytes=(\d+)-/.exec(range)[1]);
      code = 206;
      headers['Content-Range'] = `bytes ${from}-${body.length - 1}/${rangeTotal ?? body.length}`;
    }
    const part = body.subarray(from);
    const size = Math.max(1, Math.ceil(part.length / chunks));
    let sent = 0;
    let pieces = 0;
    const stream = new ReadableStream({
      pull(c) {
        if (breakAfter !== null && !range && pieces === breakAfter) { c.error(new Error('connection reset')); return; }
        if (sent >= part.length) { c.close(); return; }
        c.enqueue(new Uint8Array(part.subarray(sent, sent + size)));
        sent += size;
        pieces += 1;
      },
    });
    return new Response(code >= 400 ? null : stream, { status: code, headers });
  };
  const fakeExtract = extract || (async (archive, into, cwd) => {
    extracted.push({ archive, into, cwd, existed: fs.existsSync(path.join(cwd, archive)) });
    write(path.join(cwd, into), entries);
  });
  const make = (env = {}) => createTtsModel({ dir, env, fetchImpl, spec, extract: fakeExtract });
  return { dir, spec, calls, ranges, extracted, make, model: make(), body };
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
  assert.deepStrictEqual([extracted[0].archive, extracted[0].into, extracted[0].cwd], ['kokoro-x.tar.bz2.part', 'kokoro-x.unpacking', dir], 'relative names, run inside the folder: tar reads narrow arguments, which a user name with accents would break');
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
  const model = createTtsModel({ dir, fetchImpl, spec, extract: async (a, into, cwd) => write(path.join(cwd, into), ARCHIVE) });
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

test('a connection that breaks leaves the part, and the next try asks for the rest with a Range and only gets the rest', async (t) => {
  const first = setup(t, { chunks: 4, breakAfter: 1 });
  await assert.rejects(first.model.ensure(), (err) => err.code === 'model_failed' && err.kind === 'network');
  const partFile = path.join(first.dir, 'kokoro-x.tar.bz2.part');
  const kept = fs.statSync(partFile).size;
  assert.ok(kept > 0 && kept < first.body.length, `a part of ${kept} bytes is kept`);
  const again = first.make();
  const seen = [];
  await again.ensure({ onProgress: (p) => seen.push(p) });
  assert.strictEqual(first.ranges.at(-1), `bytes=${kept}-`);
  assert.strictEqual(again.ready(), true);
  assert.deepStrictEqual(fs.readdirSync(first.dir), ['kokoro-x'], 'the part is gone when done');
});

test('a server that sends the whole file again (200) or a different total restarts the download from the start', async (t) => {
  const noRange = setup(t, { rangeSupport: false });
  fs.writeFileSync(path.join(noRange.dir, 'kokoro-x.tar.bz2.part'), noRange.body.subarray(0, 100));
  await noRange.model.ensure();
  assert.strictEqual(noRange.model.ready(), true);
  const wrongTotal = setup(t, { rangeTotal: 999 });
  fs.writeFileSync(path.join(wrongTotal.dir, 'kokoro-x.tar.bz2.part'), wrongTotal.body.subarray(0, 100));
  await wrongTotal.model.ensure();
  assert.strictEqual(wrongTotal.model.ready(), true);
  assert.strictEqual(wrongTotal.calls.length, 2, 'asked again, without a Range');
  assert.strictEqual(wrongTotal.ranges.at(-1), null);
});

test('a part that is too big, or a resumed file with the wrong hash, is thrown away', async (t) => {
  const big = setup(t);
  fs.writeFileSync(path.join(big.dir, 'kokoro-x.tar.bz2.part'), Buffer.alloc(big.body.length + 10));
  await big.model.ensure();
  assert.strictEqual(big.ranges[0], null);
  const bad = setup(t);
  fs.writeFileSync(path.join(bad.dir, 'kokoro-x.tar.bz2.part'), Buffer.alloc(100, 7)); // not the start of the file
  await assert.rejects(bad.model.ensure(), (err) => err.kind === 'checksum');
  assert.deepStrictEqual(fs.readdirSync(bad.dir), [], 'a damaged part is not kept');
});

test('the failure says what kind it was: a bad checksum is different from the network', async (t) => {
  const sum = setup(t, { specPatch: { sha256: 'a'.repeat(64) } });
  await assert.rejects(sum.model.ensure(), (err) => err.kind === 'checksum');
  const http = setup(t, { status: 503 });
  await assert.rejects(http.model.ensure(), (err) => err.kind === 'network');
});

test('progress is told once for each whole percent, never for every piece of the body', async (t) => {
  const { model } = setup(t, { chunks: 50 });
  const seen = [];
  await model.ensure({ onProgress: (p) => seen.push(p) });
  assert.strictEqual(new Set(seen).size, seen.length);
});

test('a long download adds no listeners to the file stream (no MaxListeners warning)', async (t) => {
  const body = Buffer.alloc(3 * 1024 * 1024, 1);
  const { model } = setup(t, { body, chunks: 400 });
  const warnings = [];
  const on = (w) => warnings.push(w);
  process.on('warning', on);
  t.after(() => process.off('warning', on));
  await model.ensure();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(warnings.map((w) => w.name), []);
});
