#!/usr/bin/env node
'use strict';

/**
 * Makes Buddy's hearing-model release file (shared/hearing-model.js): the upstream keyword model (k2-fsa's gigaspeech
 * zipformer 3.3M, .tar.bz2, or --kws <file>) and Silero VAD (.onnx, or --vad <file>) go into one
 * release/hearing-model/hearing-model-1.tar.gz with the five files at its root and a LICENSE-NOTES.txt. Prints its
 * SHA-256 and size for shared/hearing-model.js, and the command that publishes it. It never publishes anything: the
 * owner does that.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { HEARING_MODEL } = require('../shared/hearing-model');

const OUT = path.join(__dirname, '..', 'release', 'hearing-model');
const NOTES = `Buddy's sharper ears (hearing-model-1)

encoder/decoder/joiner (int8) and tokens.txt: sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01 from k2-fsa,
trained on GigaSpeech. License: Apache-2.0. ${HEARING_MODEL.upstream.kws}

silero_vad.onnx: Silero VAD, as shipped by sherpa-onnx. License: MIT. ${HEARING_MODEL.upstream.vad}
`;

function flag(name) {
  const at = process.argv.indexOf(name);
  return at > -1 ? process.argv[at + 1] : null;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function fetchTo(url, file) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) fail(`download failed: ${res.status} ${url}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-hearing-model-'));
  try {
    const kws = flag('--kws') || path.join(temp, 'kws.tar.bz2');
    const vad = flag('--vad') || path.join(temp, 'silero_vad.onnx');
    if (!flag('--kws')) await fetchTo(HEARING_MODEL.upstream.kws, kws);
    if (!flag('--vad')) await fetchTo(HEARING_MODEL.upstream.vad, vad);

    const unpacked = path.join(temp, 'kws');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xjf', kws, '-C', unpacked]);
    const root = fs.readdirSync(unpacked).map((n) => path.join(unpacked, n)).find((p) => fs.statSync(p).isDirectory());
    if (!root) fail('the keyword model archive has no folder in it');

    const stage = path.join(temp, 'stage');
    fs.mkdirSync(stage);
    for (const [key, file] of Object.entries(HEARING_MODEL.files)) {
      const from = key === 'vad' ? vad : path.join(root, file);
      if (!fs.existsSync(from)) fail(`${file} is missing`);
      fs.copyFileSync(from, path.join(stage, file));
    }
    fs.writeFileSync(path.join(stage, 'LICENSE-NOTES.txt'), NOTES);

    fs.mkdirSync(OUT, { recursive: true });
    const tgz = path.join(OUT, HEARING_MODEL.file);
    const names = [...Object.values(HEARING_MODEL.files), 'LICENSE-NOTES.txt'];
    // COPYFILE_DISABLE keeps macOS from adding "._" files. Node's gzip writes no clock, so the same files give the same hash.
    const tarFile = path.join(temp, 'hearing-model.tar');
    execFileSync('tar', ['-cf', tarFile, '-C', stage, ...names], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    fs.writeFileSync(tgz, zlib.gzipSync(fs.readFileSync(tarFile), { level: 9 }));

    const sha = crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex');
    const bytes = fs.statSync(tgz).size;
    console.log(`${HEARING_MODEL.file}  ${sha}  ${bytes}`);
    console.log(`paste into HEARING_MODEL (shared/hearing-model.js):  sha256: '${sha}',  bytes: ${bytes},`);
    console.log(`publish (owner): gh release create ${HEARING_MODEL.tag} "${tgz}" --repo akshatgg/Buddy --title "Buddy's sharper ears (hearing model)" `
      + '--notes "Keyword spotting model (k2-fsa gigaspeech zipformer, Apache 2.0) and Silero VAD (MIT), from sherpa-onnx. Used by Hey Buddy." --latest=false');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((e) => fail(String(e && e.message || e)));
