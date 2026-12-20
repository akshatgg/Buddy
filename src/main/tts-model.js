'use strict';

/**
 * Buddy's natural voice on the Mac and Windows: the .tar.bz2 of TTS_MODEL (shared/tts-model.js) downloaded once from
 * sherpa-onnx's release, checked against its size and SHA-256 while it downloads, unpacked with the system's `tar` into
 * a side folder, cut down to what is needed, and renamed into `dir`/<name>/ only when all of it is there, so that a half
 * model is never seen. The archive is deleted when done, whatever happened. paths() are what the voice worker loads.
 * A download that broke is kept as a .part and finished with a Range request when the server allows it (a 206 for the same total
 * size), else it starts again. A developer can point BUDDY_TTS_MODEL_DIR at an unpacked folder, which is then used as it is. One download at a time;
 * any failure is an error with code 'model_failed'.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { TTS_MODEL } = require('../../shared/tts-model');

// kind: 'network' (the download stopped or was refused: trying again may work), 'checksum' (what came is not the model: never
// tried again by itself), 'unpack' (it would not unpack or was missing a file).
function failed(message, cause, kind = 'network') {
  const err = new Error(message);
  err.code = 'model_failed';
  err.kind = kind;
  if (cause) err.cause = cause;
  return err;
}

/** Resolves when `out` has drained or failed, leaving no listener behind. */
function drained(out) {
  return new Promise((resolve) => {
    const done = () => {
      out.off('drain', done);
      out.off('error', done);
      resolve();
    };
    out.once('drain', done);
    out.once('error', done);
  });
}

/** The total size in a Content-Range header ("bytes 10-99/100"), and where it starts; null when it is not one. */
function rangeOf(header) {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(header || '').trim());
  return m ? { from: Number(m[1]), total: Number(m[3]) } : null;
}

/** The `tar` to run: Windows' own (by its full path: a tar from Git or MSYS would take "C:" for a host), else the system's. */
function tarCommand({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  if (platform === 'win32') {
    const own = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'tar.exe');
    return exists(own) ? own : 'tar';
  }
  return exists('/usr/bin/tar') ? '/usr/bin/tar' : 'tar';
}

/**
 * Unpacks the .tar.bz2 `archive` into the folder `into`, dropping the archive's one top folder. Both are plain names inside
 * `cwd` (tar runs there): tar reads its arguments in the system's narrow code page, so a full path through a Windows user name
 * with accents would not be found, while these names are always plain.
 */
function tarExtract(archive, into, cwd) {
  return new Promise((resolve, reject) => {
    execFile(tarCommand(), ['-xjf', archive, '-C', into, '--strip-components=1'], { cwd, windowsHide: true, maxBuffer: 1 << 20 }, (err, _out, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().slice(0, 300)));
      else resolve();
    });
  });
}

function createTtsModel({ dir, env = process.env, fetchImpl = fetch, spec = TTS_MODEL, extract = tarExtract }) {
  const folder = path.join(dir, spec.name);
  let state = 'missing';
  let percent = 0;
  let running = null;

  const nonEmpty = (file) => {
    try {
      const st = fs.statSync(file);
      return st.isDirectory() ? fs.readdirSync(file).length > 0 : st.size > 0;
    } catch {
      return false;
    }
  };
  const pathsIn = (from) => {
    const f = spec.files;
    return {
      model: path.join(from, f.model),
      voices: path.join(from, f.voices),
      tokens: path.join(from, f.tokens),
      dataDir: path.join(from, f.dataDir),
      lexicon: [f.lexiconUs, f.lexiconZh].map((name) => path.join(from, name)).join(','),
    };
  };
  const complete = (from) => Object.values(spec.files).every((name) => nonEmpty(path.join(from, name)));
  const dev = () => (env.BUDDY_TTS_MODEL_DIR && complete(env.BUDDY_TTS_MODEL_DIR) ? env.BUDDY_TTS_MODEL_DIR : null);
  const where = () => dev() || (complete(folder) ? folder : null);
  const wanted = (name) => spec.keep.includes(name) || (spec.keepSuffixes || []).some((suffix) => name.endsWith(suffix));

  async function download(onProgress) {
    const part = path.join(dir, `${spec.file}.part`);
    const side = `${folder}.unpacking`;
    fs.mkdirSync(dir, { recursive: true });
    const report = (p) => {
      if (p === percent) return; // once for each whole percent
      percent = p;
      onProgress?.(p);
    };
    let keepPart = false; // a download that broke is resumed; anything else is thrown away
    try {
      let have = 0;
      try { have = fs.statSync(part).size; } catch { /* no part */ }
      if (have >= spec.bytes) { fs.rmSync(part, { force: true }); have = 0; }
      const get = async (init) => {
        try {
          return await fetchImpl(spec.url, init);
        } catch (err) {
          keepPart = true;
          throw failed(`could not reach the download: ${err.message}`, err);
        }
      };
      let res = have > 0 ? await get({ headers: { Range: `bytes=${have}-` } }) : await get(undefined);
      let resumed = false;
      if (have > 0) {
        const range = res.status === 206 ? rangeOf(res.headers?.get?.('content-range')) : null;
        if (range && range.from === have && range.total === spec.bytes) resumed = true;
        else {
          have = 0;
          fs.rmSync(part, { force: true });
          if (res.status !== 200) { // not a Range answer for this file, nor the whole file: asked again, from the start
            try { await res.body?.cancel(); } catch { /* nothing to cancel */ }
            res = await get(undefined);
          } // a 200 is the whole file: it is used as it is
        }
      }
      if (res.ok === false) { keepPart = have > 0; throw failed(`HTTP ${res.status}`); }
      if (!res.body) throw failed('no body');
      const hash = crypto.createHash('sha256');
      if (resumed) for await (const piece of fs.createReadStream(part)) hash.update(piece);
      const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
      let streamError = null;
      out.on('error', (err) => { streamError = err; });
      let got = have;
      try {
        for await (const chunk of res.body) {
          hash.update(chunk);
          if (streamError) throw failed(streamError.message, streamError);
          if (!out.write(chunk)) await drained(out);
          got += chunk.length;
          report(Math.min(94, Math.floor((got / spec.bytes) * 94)));
        }
      } catch (err) {
        keepPart = true;
        throw err.code === 'model_failed' ? err : failed(`the download stopped: ${err.message}`, err);
      } finally {
        await new Promise((resolve) => { out.once('error', resolve); out.end(resolve); });
      }
      if (streamError) throw failed(streamError.message, streamError);
      if (got < spec.bytes) { keepPart = true; throw failed('the download stopped early'); }
      if (got !== spec.bytes || hash.digest('hex') !== spec.sha256) throw failed('the model did not match its checksum', null, 'checksum');
      report(95);
      state = 'unpacking';
      fs.rmSync(side, { recursive: true, force: true });
      fs.mkdirSync(side, { recursive: true });
      try {
        await extract(path.basename(part), path.basename(side), dir);
        for (const name of fs.readdirSync(side)) if (!wanted(name)) fs.rmSync(path.join(side, name), { recursive: true, force: true });
      } catch (err) {
        throw failed(`the model would not unpack: ${err.message}`, err, 'unpack');
      }
      if (!complete(side)) throw failed('the model is missing a file', null, 'unpack');
      report(99);
      fs.rmSync(folder, { recursive: true, force: true });
      fs.renameSync(side, folder);
      report(100);
    } finally {
      if (!keepPart) fs.rmSync(part, { force: true, recursive: true });
      fs.rmSync(side, { force: true, recursive: true });
    }
  }

  return {
    ready: () => where() !== null,
    /** { model, voices, tokens, dataDir, lexicon } as full paths, or null when the model is not there. */
    paths: () => {
      const from = where();
      return from ? pathsIn(from) : null;
    },
    /** 'missing', 'getting', 'unpacking', 'ready' or 'failed'. */
    state: () => (where() ? 'ready' : state),
    percent: () => (where() ? 100 : percent),
    ensure({ onProgress } = {}) {
      if (where()) return Promise.resolve();
      if (!spec.sha256 || !spec.bytes) {
        const err = new Error('the natural voice is not published yet');
        err.code = 'not_published';
        return Promise.reject(err);
      }
      if (running) return running;
      state = 'getting';
      percent = 0;
      running = download(onProgress)
        .then(() => { state = 'ready'; })
        .catch((err) => {
          state = 'failed';
          throw err.code === 'model_failed' ? err : failed(err.message, err);
        })
        .finally(() => { running = null; });
      return running;
    },
    /** Deletes the model (never a developer folder). */
    remove() {
      fs.rmSync(folder, { recursive: true, force: true });
      state = 'missing';
      percent = 0;
    },
  };
}

module.exports = { createTtsModel, tarCommand };
