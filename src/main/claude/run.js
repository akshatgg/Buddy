'use strict';

/**
 * Runs Claude Code once for one answer: the brain of "Claude Code on this computer" (spec
 * 2026-10-08-buddy-claude-code-brain-design.md, §4). One `claude -p` process a request, in safe mode with no tools
 * (Read alone, for a screenshot), so it answers like a plain model and never runs anything: the user text goes in on
 * stdin and one JSON object comes back on stdout. The system prompt goes in a file (arguments stay on one line, so an
 * npm claude.cmd on Windows can be started through cmd). Buddy's data folder is its working directory, every run is
 * started through find.js spawnClaude (marked BUDDY_CLAUDE_CODE=1, so the watch piece's hooks ignore it, and with no
 * window), and the process is killed when the request runs out of time or is abandoned.
 *
 * A request can ask for its answer as it is written (`onText`): Claude Code is then started with
 * `--include-partial-messages`, which adds `stream_event` lines to the stream-json it prints, and the text deltas in
 * them go to `onText` as they arrive. The answer itself still comes from the `result` line alone, so it is read once.
 */

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { BuddyError } = require('../../../shared/errors');
const { spawnClaude } = require('./find');

const TIMEOUT_MS = 60_000; // ai.js passes its AI_TIMEOUT_MS; this is the same, for a caller that passes none
const SPARE_MS = 4 * 60_000; // an unused spare is kept ready for 4 minutes, then killed and its file deleted
// Under the data folder: the system prompt and a screenshot wait here, as files, while Claude Code reads them.
const TMP_DIR = 'claude-tmp';
const RETRY_COLD = Symbol('retry_cold');

// What Buddy says for each way a run can fail (spec §5). The first three are fixed in Settings → AI (actions.js
// AI_ERRORS); the chat offers Try again for the others.
const WORDS = {
  no_claude: "Claude Code isn't installed on this computer. Install it, or pick another AI in Settings.",
  claude_signed_out: "Claude Code isn't signed in. Open a terminal, run claude, and sign in.",
  claude_limit: 'Your Claude Code usage limit is reached for now. Wait, or pick another AI in Settings.',
  claude_failed: "Claude Code couldn't answer. Try again.",
  timeout: 'Claude Code took too long to answer. Try again.',
};
// How a failing run says what went wrong, in its result or on stderr: the plan's usage limit, or not being signed in.
const LIMIT_WORDS = /rate[ _-]?limit|usage limit|limit reached/i;
const AUTH_WORDS = /not logged in|not signed in|not authenticated|authentication|unauthori[sz]ed|invalid api key|\/login/i;

// The flag that makes stream-json lines carry the answer's text in pieces (`stream_event`); only for a streamed request.
const PARTIAL_FLAG = '--include-partial-messages';

/** The text a stream-json line adds to the answer, or '': a text delta of the answer itself (not of a thought or a sub-agent). */
function textDelta(j) {
  if (j?.type !== 'stream_event' || j.parent_tool_use_id) return '';
  const e = j.event;
  if (e?.type !== 'content_block_delta' || e.delta?.type !== 'text_delta') return '';
  return typeof e.delta.text === 'string' ? e.delta.text : '';
}

// Lines worth reading as JSON: no other line of the stream is parsed (assistant, user and system lines carry whole
// messages, and a run prints them all). The key can be anywhere in the line: the real CLI prints its result line with
// other keys first ({"duration_api_ms":…,"type":"result",…}). A match only picks the line; after parsing, the line's
// own top-level type decides (an assistant line that quotes these words is parsed and then left).
const STREAM_EVENT_LINE = /"type"\s*:\s*"stream_event"/;
const RESULT_LINE = /"type"\s*:\s*"result"/;
const EVENT_OR_RESULT_LINE = /"type"\s*:\s*"(stream_event|result)"/;

/**
 * Hands the answer's text to `onText` as `j` lines (stream-json) arrive. A run can have several turns of the AI (a
 * screenshot run reads the picture with a tool first, and may say so): the text of a turn that comes after another's
 * starts on a new line, so a step line is never glued to what was said before it.
 */
function textForwarder(onText) {
  let sent = false; // some text has been handed over
  let newTurn = false; // a turn began after that: its first text starts on a new line
  return (j) => {
    if (j?.type !== 'stream_event' || j.parent_tool_use_id) return;
    if (j.event?.type === 'message_start') {
      newTurn = sent;
      return;
    }
    const piece = textDelta(j);
    if (!piece) return;
    if (newTurn) {
      newTurn = false;
      onText('\n');
    }
    sent = true;
    onText(piece);
  };
}

const claudeError = (code) => new BuddyError(code, WORDS[code]);

/** The error a failed run means: its own words say the limit (first) or signing in; anything else is "couldn't answer". */
function errorFor(said) {
  if (LIMIT_WORDS.test(said)) return claudeError('claude_limit');
  if (AUTH_WORDS.test(said)) return claudeError('claude_signed_out');
  return claudeError('claude_failed');
}

/** What an abandoned request means: its deadline passed (a timeout), or it was cancelled (passed through as it is). */
const stopReason = (signal) => (signal.reason?.name === 'TimeoutError' ? claudeError('timeout') : signal.reason);

/**
 * `find` is find.js's finder, `dataDir` Buddy's data folder (app.getPath('userData')). The rest are for the tests:
 * `spawnImpl` in place of spawn, `env` in place of process.env, `fsImpl` in place of fs, `spareMs` for how long an
 * unused spare stays alive, `newName` for the names of the system prompt's and the screenshot's files.
 */
function createRun({
  find, dataDir, spawnImpl = spawn, env = process.env, fsImpl = fs, timeoutMs = TIMEOUT_MS, spareMs = SPARE_MS,
  newName = () => crypto.randomBytes(8).toString('hex'),
}) {
  const tmpDir = path.join(dataDir, TMP_DIR);
  // Emptied at launch: a file a run left behind (Buddy quit while Claude Code was reading it) is not kept.
  try {
    fsImpl.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // It cannot be removed right now: the next files are written beside what is there, and the next launch tries again.
  }

  let spare = null; // { system, model, partial, child, systemFile, timer, detach }
  let closed = false;

  /** A file only this user and Claude Code can see: 0600, in a folder of Buddy's own (0700). Its path is given. */
  function writeTemp(name, data) {
    fsImpl.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const file = path.join(tmpDir, name);
    fsImpl.writeFileSync(file, data, { mode: 0o600 });
    return file;
  }

  function removeFile(p) {
    try {
      fsImpl.rmSync(p, { force: true });
    } catch {
      // Left for the launch sweep.
    }
  }

  const streamArgs = (model, systemFile, partial = false) => [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence',
    '--permission-prompts', 'none', '--model', model, '--system-prompt-file', systemFile,
    ...(partial ? [PARTIAL_FLAG] : []),
  ];

  /**
   * Start claude with `user` on its stdin and wait for it: { code, stdout, stderr }, or why it was stopped. With `onLine`,
   * each whole line of stdout is also handed over as it arrives.
   */
  function start(file, args, user, signal, onLine = null) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(stopReason(signal));
        return;
      }
      let child;
      try {
        child = spawnClaude(spawnImpl, file, args, { cwd: dataDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch {
        reject(claudeError('claude_failed'));
        return;
      }
      const decoder = new StringDecoder('utf8');
      let stdout = '';
      let stderr = '';
      let pending = ''; // the line being read, for `onLine`
      let done = false;
      const finish = (settle, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        settle(value);
      };
      const lines = (text) => {
        if (!onLine) return;
        pending += text;
        let nl;
        while (!done && (nl = pending.indexOf('\n')) !== -1) {
          const l = pending.slice(0, nl).trim();
          pending = pending.slice(nl + 1);
          if (!l) continue;
          try {
            onLine(l);
          } catch (err) {
            stop(err); // whoever takes the text failed: the run is not worth finishing
          }
        }
      };
      const stop = (err) => {
        child.kill();
        finish(reject, err);
      };
      const timer = setTimeout(() => stop(claudeError('timeout')), timeoutMs);
      const onAbort = () => stop(stopReason(signal));
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk) => {
        if (done) return;
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        stdout += text;
        lines(text);
      });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', () => finish(reject, claudeError('claude_failed')));
      child.on('close', (code) => {
        if (!done) {
          const rest = decoder.end();
          stdout += rest;
          lines(`${rest}\n`);
        }
        finish(resolve, { code, stdout, stderr });
      });
      child.stdin.on('error', () => {}); // it exited before reading its input: the exit says what happened
      child.stdin.end(user);
    });
  }

  /** Extract { text, model, usage } from a result object, or throw the error a failing run means. */
  function readResult(j, model, code, stderr) {
    const result = typeof j?.result === 'string' ? j.result.trim() : '';
    if (j === null || (code !== null && code !== 0) || j.is_error === true || !result) {
      // The exit and the kind of failure go in the log; the words do not (they can hold the person's own text).
      console.warn(`[buddy] claude code exited ${code}${j?.is_error ? ' with an error' : ''}`);
      throw errorFor(`${result}\n${stderr}`);
    }
    return {
      text: result,
      model,
      usage: { inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 },
    };
  }

  /** The answer in claude's JSON, as a provider gives it, or the error a failing run means. */
  function read({ code, stdout, stderr }, model) {
    let j = null;
    try {
      j = JSON.parse(stdout);
    } catch {
      // No JSON: it failed before answering, and stderr says why, if anything does.
    }
    return readResult(j, model, code, stderr);
  }

  /** The answer in a stream-json run's output (`--output-format stream-json`): the `result` line, the last one printed. */
  function readStreamed({ code, stdout, stderr }, model) {
    // The last line that is a result of its own (from the end: usually the very last line is it).
    const lines = stdout.split('\n');
    let j = null;
    for (let i = lines.length - 1; i >= 0 && !j; i -= 1) {
      if (!RESULT_LINE.test(lines[i])) continue;
      try {
        const parsed = JSON.parse(lines[i]);
        if (parsed?.type === 'result') j = parsed;
      } catch {
        // Not JSON: not the answer.
      }
    }
    return readResult(j, model, code, stderr);
  }

  /** Write one stream-json user message line and settle as soon as the `result` line arrives, then kill the child. */
  function runStreamChild(child, user, model, signal, isSpare, onText = null) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        reject(stopReason(signal));
        return;
      }
      const line = `${JSON.stringify({ type: 'user', message: { role: 'user', content: user } })}\n`;
      const decoder = new StringDecoder('utf8');
      let stdoutBuf = '';
      let stderr = '';
      let heard = false;
      let done = false;

      const cleanupListeners = () => {
        child.stdout.off('data', onStdout);
        child.stderr.off('data', onStderr);
        child.stdin.off('error', onStdinError);
        child.off('error', onError);
        child.off('close', onClose);
      };
      const finish = (settle, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        cleanupListeners();
        settle(value);
      };
      const stop = (err) => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        finish(reject, err);
      };
      const forward = onText ? textForwarder(onText) : null;
      const wanted = forward ? EVENT_OR_RESULT_LINE : RESULT_LINE;
      const handleLine = (rawLine, exitCode = null) => {
        if (!wanted.test(rawLine)) return;
        let j;
        try {
          j = JSON.parse(rawLine);
        } catch {
          return;
        }
        if (forward) {
          try {
            forward(j);
          } catch (err) {
            stop(err); // whoever takes the text failed: the run is not worth finishing
            return;
          }
        }
        if (!j || j.type !== 'result') return;
        try {
          finish(resolve, readResult(j, model, exitCode, stderr));
        } catch (err) {
          finish(reject, err);
        }
        if (exitCode === null) {
          try {
            child.kill();
          } catch {
            // Already gone.
          }
        }
      };
      const onStdout = (chunk) => {
        if (done) return;
        if (chunk.length) heard = true;
        stdoutBuf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        let nl;
        while (!done && (nl = stdoutBuf.indexOf('\n')) !== -1) {
          const l = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (l) handleLine(l);
        }
      };
      const onStderr = (chunk) => {
        if (done) return;
        if (chunk.length) heard = true;
        stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      };
      const onStdinError = () => {}; // it exited before reading its input: close/error says what happened
      const onError = () => {
        if (done) return;
        finish(reject, isSpare && !heard ? RETRY_COLD : claudeError('claude_failed'));
      };
      const onClose = (code) => {
        if (done) return;
        stdoutBuf += decoder.end();
        const tail = stdoutBuf.trim();
        if (tail) {
          handleLine(tail, code);
          if (done) return;
        }
        if (isSpare && !heard) {
          finish(reject, RETRY_COLD);
          return;
        }
        console.warn(`[buddy] claude code exited ${code}`);
        finish(reject, errorFor(stderr));
      };

      const timer = setTimeout(() => stop(claudeError('timeout')), timeoutMs);
      const onAbort = () => stop(stopReason(signal));
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', onStdout);
      child.stderr.on('data', onStderr);
      child.stdin.on('error', onStdinError);
      child.on('error', onError);
      child.on('close', onClose);
      try {
        child.stdin.write(line);
      } catch {
        if (!done) finish(reject, isSpare && !heard ? RETRY_COLD : claudeError('claude_failed'));
      }
    });
  }

  function cleanupSpare(entry, { kill = true } = {}) {
    if (spare !== entry) return;
    spare = null;
    clearTimeout(entry.timer);
    entry.detach();
    if (kill) {
      try {
        entry.child.kill();
      } catch {
        // Already gone.
      }
    }
    removeFile(entry.systemFile);
  }

  function resetSpareTimer(entry) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => cleanupSpare(entry, { kill: true }), spareMs);
    entry.timer.unref?.();
  }

  function startSpare({ system, model, partial = false }) {
    if (closed || typeof system !== 'string' || typeof model !== 'string') return;
    if (spare && spare.system === system && spare.model === model && spare.partial === partial) {
      resetSpareTimer(spare);
      return;
    }
    if (spare) cleanupSpare(spare, { kill: true });
    let file;
    try {
      file = find.find();
    } catch {
      return;
    }
    if (!file) return;
    let systemFile;
    try {
      systemFile = writeTemp(`${newName()}.txt`, system);
    } catch {
      return;
    }
    let child;
    try {
      child = spawnClaude(spawnImpl, file, streamArgs(model, systemFile, partial), { cwd: dataDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      removeFile(systemFile);
      return;
    }
    const entry = { system, model, partial, child, systemFile, timer: null, detach: null };
    const drain = () => {};
    const onErr = () => cleanupSpare(entry, { kill: true });
    const onClose = () => cleanupSpare(entry, { kill: false });
    entry.detach = () => {
      child.stdout.off('data', drain);
      child.stderr.off('data', drain);
      child.stdin.off('error', drain);
      child.off('error', onErr);
      child.off('close', onClose);
    };
    child.stdout.on('data', drain);
    child.stderr.on('data', drain);
    child.stdin.on('error', drain);
    child.on('error', onErr);
    child.on('close', onClose);
    spare = entry;
    resetSpareTimer(entry);
  }

  function takeSpare(system, model, partial) {
    if (!spare) return null;
    if (spare.system !== system || spare.model !== model || spare.partial !== partial) {
      cleanupSpare(spare, { kill: true });
      return null;
    }
    const entry = spare;
    spare = null;
    clearTimeout(entry.timer);
    entry.detach();
    const exited = (entry.child.exitCode !== undefined && entry.child.exitCode !== null)
      || (entry.child.signalCode !== undefined && entry.child.signalCode !== null)
      || entry.child.killed === true;
    if (exited) {
      removeFile(entry.systemFile);
      return null;
    }
    return entry;
  }

  async function runImage({ file, system, user, image, model, signal, onText }) {
    const temp = [];
    try {
      const name = newName();
      let systemFile;
      let text;
      try {
        systemFile = writeTemp(`${name}.txt`, system);
        temp.push(systemFile);
        const imageFile = writeTemp(`${name}.jpg`, Buffer.from(image, 'base64'));
        temp.push(imageFile);
        text = `${user}\n\nThe screenshot is the image file at ${imageFile}. Read it first.`;
      } catch {
        throw claudeError('claude_failed'); // the data folder cannot be written to: no run can start
      }
      const streaming = typeof onText === 'function';
      const args = [
        '-p', '--output-format', ...(streaming ? ['stream-json', '--verbose'] : ['json']), '--safe-mode', '--tools', 'Read', '--strict-mcp-config',
        '--no-session-persistence', '--permission-prompts', 'none', '--model', model, '--system-prompt-file', systemFile,
        '--add-dir', tmpDir,
        ...(streaming ? [PARTIAL_FLAG] : []),
      ];
      if (!streaming) return read(await start(file, args, text, signal), model);
      const forward = textForwarder(onText);
      const out = await start(file, args, text, signal, (l) => {
        if (!STREAM_EVENT_LINE.test(l)) return;
        let j = null;
        try {
          j = JSON.parse(l);
        } catch {
          // Not JSON: not text of the answer.
        }
        if (j) forward(j);
      });
      return readStreamed(out, model);
    } finally {
      for (const p of temp) removeFile(p);
    }
  }

  async function runText({ file, system, user, model, signal, onText }) {
    const partial = typeof onText === 'function';
    const usedSpare = takeSpare(system, model, partial);
    try {
      if (usedSpare) {
        try {
          return await runStreamChild(usedSpare.child, user, model, signal, true, partial ? onText : null);
        } catch (err) {
          if (err !== RETRY_COLD) throw err;
          if (signal?.aborted) throw stopReason(signal);
        } finally {
          removeFile(usedSpare.systemFile);
        }
      }
      let systemFile;
      try {
        systemFile = writeTemp(`${newName()}.txt`, system);
      } catch {
        throw claudeError('claude_failed');
      }
      try {
        let child;
        try {
          child = spawnClaude(spawnImpl, file, streamArgs(model, systemFile, partial), { cwd: dataDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch {
          throw claudeError('claude_failed');
        }
        return await runStreamChild(child, user, model, signal, false, partial ? onText : null);
      } finally {
        removeFile(systemFile);
      }
    } finally {
      startSpare({ system, model, partial });
    }
  }

  /**
   * One answer: { text, model, usage } as a provider's complete() gives it. The system prompt goes along as a file, and
   * `image` (base64 JPEG) as another that the user text points at; both are deleted when the run ends, however it ends.
   * With `onText`, each piece of the answer's text is handed to it as it is written (in order, never after the run
   * ends or is abandoned); the answer is the same, with the whole text once.
   */
  async function runPrompt({ system, user, image = null, model, signal, onText }) {
    const file = find.find();
    if (!file) throw claudeError('no_claude');
    if (signal?.aborted) throw stopReason(signal); // abandoned already: nothing is written or started
    if (image) return runImage({ file, system, user, image, model, signal, onText });
    return runText({ file, system, user, model, signal, onText });
  }

  /** Pre-warm one spare Claude Code process for `system` + `model`; best-effort and never throws. */
  function warm({ system, model } = {}) {
    try {
      startSpare({ system, model });
    } catch {
      // Warming is best-effort: never throw.
    }
  }

  /** Stop any waiting spare process and delete its temp file (for app quit). */
  function close() {
    closed = true;
    if (spare) cleanupSpare(spare, { kill: true });
  }

  return { runPrompt, warm, close };
}

module.exports = { createRun, claudeError, WORDS };
