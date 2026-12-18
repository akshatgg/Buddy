'use strict';

/**
 * The sound of Buddy's short fixed lines ("Yes?", "Okay, not sent."), kept per voice so that they play at once, with no wait for
 * the worker. In memory, and as small files in `dir` (24 kHz mono Float32) named by a hash of model, voice and text, so that a new
 * model or voice never plays an old file and the names say nothing of what was said. A file that cannot be read or written is
 * only a line that is made again.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function createLineCache({ dir, model }) {
  const memory = new Map(); // key -> ArrayBuffer
  const keyOf = (voice, text) => crypto.createHash('sha1').update(`${model}\n${voice}\n${text}`).digest('hex');
  const copy = (buffer) => buffer.slice(0);

  return {
    /** True when the line is already in memory (read from its file by get()). */
    has: (voice, text) => memory.has(keyOf(voice, text)),
    /** The line's sound as an ArrayBuffer of Float32 (a copy), or null. */
    async get(voice, text) {
      const key = keyOf(voice, text);
      if (memory.has(key)) return copy(memory.get(key));
      try {
        const bytes = await fs.promises.readFile(path.join(dir, `${key}.f32`));
        if (!bytes.length || bytes.length % 4) return null;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
        memory.set(key, buffer);
        return copy(buffer);
      } catch {
        return null;
      }
    },
    async put(voice, text, buffer) {
      if (!buffer || !buffer.byteLength) return;
      const key = keyOf(voice, text);
      memory.set(key, copy(buffer));
      try {
        await fs.promises.mkdir(dir, { recursive: true });
        const file = path.join(dir, `${key}.f32`);
        await fs.promises.writeFile(`${file}.tmp`, Buffer.from(buffer));
        await fs.promises.rename(`${file}.tmp`, file);
      } catch { /* kept in memory only */ }
    },
  };
}

module.exports = { createLineCache };
