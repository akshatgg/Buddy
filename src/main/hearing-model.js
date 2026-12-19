'use strict';

/**
 * Buddy's sharper ears on the Mac and Windows: the .tar.gz of HEARING_MODEL (shared/hearing-model.js) downloaded once,
 * checked against its SHA-256 and size, and unpacked into `dir`/<name>/ (the keyword model, its tokens and the Silero
 * voice detector). The archive is hashed while it downloads and unpacked into a side folder that is renamed into place
 * only when all five files are there, so a half model is never seen. paths() are the files the hearing worker loads.
 * While the spec has no hash (not published yet) ensure() refuses with 'not_published'; a developer can instead point
 * BUDDY_HEARING_MODEL_DIR at an unpacked folder, which is used as it is. One download at a time; any other failure is
 * an error with code 'model_failed'.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { HEARING_MODEL } = require('../../shared/hearing-model');

function failed(message, cause) {
  const err = new Error(message);
  err.code = 'model_failed';
  if (cause) err.cause = cause;
  return err;
}

/**
 * Writes the plain files at the root of a .tar.gz into `out`; returns their names. Folders, links, "._" copies of file
 * attributes and any name with a slash left in it (so nothing can land outside `out`) are skipped.
 */
function unpackTarGz(buffer, out) {
  const tar = zlib.gunzipSync(buffer);
  const names = [];
  fs.mkdirSync(out, { recursive: true });
  const text = (from, length) => tar.toString('utf8', from, from + length).replace(/\0.*$/s, '');
  for (let at = 0; at + 512 <= tar.length;) {
    const name = text(at, 100);
    if (!name) break; // the zero blocks that end an archive
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    const type = tar.toString('utf8', at + 156, at + 157);
    const body = at + 512;
    const clean = name.replace(/^\.\//, '');
    if ((type === '0' || type === '\0') && clean && !clean.includes('/') && !clean.startsWith('._') && clean !== '..') {
      fs.writeFileSync(path.join(out, clean), tar.subarray(body, body + size));
      names.push(clean);
    }
    at = body + Math.ceil(size / 512) * 512;
  }
  return names;
}

function createHearingModel({ dir, env = process.env, fetchImpl = fetch, spec = HEARING_MODEL }) {
  const folder = path.join(dir, spec.name);
  let state = 'missing';
  let percent = 0;
  let running = null;

  const pathsIn = (from) => Object.fromEntries(Object.entries(spec.files).map(([key, file]) => [key, path.join(from, file)]));
  const complete = (from) => Object.values(pathsIn(from)).every((file) => {
    try {
      return fs.statSync(file).size > 0;
    } catch {
      return false;
    }
  });
  const dev = () => (env.BUDDY_HEARING_MODEL_DIR && complete(env.BUDDY_HEARING_MODEL_DIR) ? env.BUDDY_HEARING_MODEL_DIR : null);
  const where = () => dev() || (complete(folder) ? folder : null);

  async function download(onProgress) {
    const part = path.join(dir, `${spec.file}.part`);
    const side = `${folder}.unpacking`;
    fs.mkdirSync(dir, { recursive: true });
    try {
      const res = await fetchImpl(spec.url);
      if (res.ok === false) throw failed(`HTTP ${res.status}`);
      if (!res.body) throw failed('no body');
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(part);
      let streamError = null;
      out.on('error', (err) => { streamError = err; });
      let got = 0;
      try {
        for await (const chunk of res.body) {
          hash.update(chunk);
          if (streamError) throw failed(streamError.message, streamError);
          if (!out.write(chunk)) await new Promise((resolve) => { out.once('drain', resolve); out.once('error', resolve); });
          got += chunk.length;
          percent = Math.min(99, Math.floor((got / spec.bytes) * 100));
          onProgress?.(percent);
        }
      } finally {
        await new Promise((resolve) => { out.once('error', resolve); out.end(resolve); });
      }
      if (streamError) throw failed(streamError.message, streamError);
      if (got !== spec.bytes || hash.digest('hex') !== spec.sha256) throw failed('the model did not match its checksum');
      fs.rmSync(side, { recursive: true, force: true });
      try {
        unpackTarGz(fs.readFileSync(part), side);
      } catch (err) {
        throw failed(`the model would not unpack: ${err.message}`, err);
      }
      if (!complete(side)) throw failed('the model is missing a file');
      fs.rmSync(folder, { recursive: true, force: true });
      fs.renameSync(side, folder);
      percent = 100;
      onProgress?.(100);
    } finally {
      fs.rmSync(part, { force: true, recursive: true });
      fs.rmSync(side, { force: true, recursive: true });
    }
  }

  return {
    ready: () => where() !== null,
    /** { encoder, decoder, joiner, tokens, vad } as full paths, or null when the model is not there. */
    paths: () => {
      const from = where();
      return from ? pathsIn(from) : null;
    },
    state: () => (where() ? 'ready' : state),
    percent: () => (where() ? 100 : percent),
    ensure({ onProgress } = {}) {
      if (where()) return Promise.resolve();
      if (!spec.sha256 || !spec.bytes) {
        const err = new Error('the hearing model is not published yet');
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
  };
}

module.exports = { createHearingModel, unpackTarGz };
