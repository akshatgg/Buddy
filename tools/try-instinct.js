'use strict';

/**
 * By hand, on a Mac: sends ONE real message to Instinct with Buddy's own code (src/main/instinct.js) and prints each
 * answer with how long after the send it came and how long after Messages saved it Buddy saw it. Needs Full Disk Access
 * and the okay to control Messages for the app it runs in (Terminal, iTerm).
 *   node tools/try-instinct.js "What's the time in Tokyo right now?" [watch ms, default 120000]
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { createInstinct } = require('../src/main/instinct');

const run = promisify(execFile);
const folder = path.join(os.homedir(), 'Library', 'Messages');
const start = Date.now();
const since = () => `${String(Date.now() - start).padStart(6)} ms`;
const instinct = createInstinct({
  openDb: () => new DatabaseSync(path.join(folder, 'chat.db'), { readOnly: true }),
  osascript: (args) => run('osascript', args, { timeout: 60_000 }),
  watchFolder: (dir, fn) => {
    const w = fs.watch(dir, (_event, name) => fn(name));
    w.on('error', () => {}); // a folder that cannot be watched is only a slower check
    return () => w.close();
  },
  folder,
  store: { get: () => undefined, set: () => {} },
  openUrl: () => {},
});
const text = process.argv[2] || "What's the time in Tokyo right now?";
instinct.ask(text, {
  onReply: (said, { at }) => console.log(`[${since()}] seen ${Date.now() - at} ms after Messages saved it: ${said}`),
  onFail: (code) => console.log(`[${since()}] Messages could not deliver it: ${code}`),
}).then((r) => {
  console.log(`[${since()}] send: ${JSON.stringify(r)}`);
  if (!r.ok || !r.reading) process.exit(r.ok ? 0 : 1);
  setTimeout(() => {
    instinct.stop();
    process.exit(0);
  }, Number(process.argv[3] || 120_000));
});
