'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createRun, claudeError, WORDS } = require('../src/main/claude/run');
const { ENV_MARK } = require('../src/main/claude/find');

const DATA = '/Users/someone/Library/Application Support/Buddy';
const TMP = path.join(DATA, 'claude-tmp');
const SYSTEM_FILE = path.join(TMP, 'abc123.txt');
const IMAGE_FILE = path.join(TMP, 'abc123.jpg');
const CLAUDE = '/opt/homebrew/bin/claude';
const found = { find: () => CLAUDE };
const missing = { find: () => null };
const PROMPT = { system: 'You are Buddy.\nAnswer in JSON.', user: 'boss ko mail', model: 'sonnet' };
const userLine = (text) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;
/** What claude prints for `result`, as one JSON object; `extra` overrides fields (is_error, subtype). */
const reply = (result, extra = {}) => JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, result, session_id: 's1', stop_reason: 'end_turn',
  usage: { input_tokens: 500, output_tokens: 40 }, ...extra,
});
const REPLY_OK = reply('Dear Sir, I need leave tomorrow.');
const REPLY_LINE = `${REPLY_OK}\n`;

/**
 * A fake `spawn`: one child per call. `spec` can be 'hang', `{ out, err, code, chunks, close }`, or a function
 * `(call, child, index) => answer`. Stream-json runs trigger on a `\n` line written to stdin; image runs trigger on
 * `stdin.end`. `calls` gets `{ file, args, options, input, killed, child }` for each.
 */
function fakeSpawn(spec, calls = []) {
  return (file, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const call = { file, args, options, input: '', killed: false, child };
    const index = calls.length;
    calls.push(call);
    const isStream = args.includes('--input-format') || file.includes('"--input-format"');
    const answer = typeof spec === 'function' ? spec(call, child, index) : spec;

    child.kill = () => {
      if (call.killed) return true;
      call.killed = true;
      setImmediate(() => child.emit('close', null));
      return true;
    };

    const respond = () => {
      if (answer === 'hang' || call.killed) return;
      setImmediate(() => {
        if (call.killed) return;
        const emitChunks = (list, i, done) => {
          if (call.killed) return;
          if (i >= list.length) {
            done();
            return;
          }
          child.stdout.write(list[i]);
          setImmediate(() => emitChunks(list, i + 1, done));
        };
        const finish = () => {
          if (call.killed) return;
          if (answer.err) child.stderr.write(answer.err);
          // For stream-json lines with no explicit close/code/err, keep the child open until killed.
          const shouldClose = !isStream || answer.close === true || answer.code !== undefined || answer.err || !(answer.out && answer.out.includes('\n'));
          if (shouldClose) {
            child.stdout.end();
            child.stderr.end();
            child.emit('close', answer.code ?? 0);
          }
        };
        if (Array.isArray(answer.chunks)) {
          emitChunks(answer.chunks, 0, finish);
        } else {
          if (answer.out) child.stdout.write(answer.out);
          finish();
        }
      });
    };

    let replied = false;
    child.stdin.on('data', (chunk) => {
      call.input += chunk;
      if (isStream && !replied && call.input.includes('\n')) {
        replied = true;
        respond();
      }
    });
    if (!isStream) child.stdin.on('end', respond);
    return child;
  };
}

/** A fake file system that remembers what was written (path -> { data, mode }) and every call. */
function fakeFs() {
  const files = new Map();
  const log = [];
  return {
    files,
    log,
    rmSync(p, options) {
      log.push(['rm', p, options]);
      for (const name of [...files.keys()]) if (name === p || name.startsWith(`${p}${path.sep}`)) files.delete(name);
    },
    mkdirSync: (p, options) => log.push(['mkdir', p, options]),
    writeFileSync(p, data, options) {
      files.set(p, { data, mode: options?.mode });
      log.push(['write', p, String(data), options?.mode]);
    },
  };
}

function setup({ find = found, answer = { out: REPLY_LINE }, fs = fakeFs(), timeoutMs = 60_000, spareMs = 4 * 60_000 } = {}) {
  const calls = [];
  let n = 0;
  const run = createRun({
    find, dataDir: DATA, spawnImpl: fakeSpawn(answer, calls), env: { PATH: '/usr/bin', HOME: '/Users/someone' }, fsImpl: fs,
    timeoutMs, spareMs, newName: () => (++n === 1 ? 'abc123' : `abc123-${n}`),
  });
  return { run, calls, fs };
}

test('the words of each failure, in plain English', () => {
  assert.deepStrictEqual(Object.keys(WORDS), ['no_claude', 'claude_signed_out', 'claude_limit', 'claude_failed', 'timeout']);
  const err = claudeError('claude_limit');
  assert.strictEqual(err.code, 'claude_limit');
  assert.strictEqual(err.message, 'Your Claude Code usage limit is reached for now. Wait, or pick another AI in Settings.');
});

test('runPrompt: text runs use stream-json flags, safety flags, one JSON user line on stdin, and kill the child on result', async () => {
  const { run, calls } = setup();
  const out = await run.runPrompt(PROMPT);
  assert.deepStrictEqual(out, { text: 'Dear Sir, I need leave tomorrow.', model: 'sonnet', usage: { inputTokens: 500, outputTokens: 40 } });
  assert.strictEqual(calls.length, 2, 'run + post-run spare');
  assert.strictEqual(calls[0].file, CLAUDE);
  assert.deepStrictEqual(calls[0].args, [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence',
    '--permission-prompts', 'none', '--model', 'sonnet', '--system-prompt-file', SYSTEM_FILE,
  ]);
  assert.ok(calls[0].args.every((a) => !a.includes('\n')), 'every argument stays on one line');
  assert.strictEqual(calls[0].input, userLine('boss ko mail'));
  assert.strictEqual(calls[0].killed, true);
  assert.strictEqual(calls[0].options.cwd, DATA);
  assert.strictEqual(calls[0].options.env[ENV_MARK], '1');
  assert.strictEqual(calls[0].options.env.PATH, '/usr/bin', 'the rest of the environment comes along');
  assert.strictEqual(calls[0].options.windowsHide, true);
  assert.strictEqual(calls[1].input, '', 'the spare waits on stdin');
  run.close();
});

test('runPrompt: stream-json ignores non-JSON and non-result lines and reads a result split over two chunks', async () => {
  const part1 = REPLY_LINE.slice(0, 35);
  const part2 = REPLY_LINE.slice(35);
  const { run, calls } = setup({
    answer: {
      chunks: [
        'debug warning not json\n',
        `${JSON.stringify({ type: 'system', subtype: 'init' })}\n`,
        `${JSON.stringify({ type: 'assistant', message: { content: 'thinking' } })}\n${part1}`,
        part2,
      ],
    },
  });
  const out = await run.runPrompt(PROMPT);
  assert.deepStrictEqual(out, { text: 'Dear Sir, I need leave tomorrow.', model: 'sonnet', usage: { inputTokens: 500, outputTokens: 40 } });
  assert.strictEqual(calls[0].killed, true);
  run.close();
});

test('runPrompt: the system prompt goes in a file of its own (0600), deleted when the run ends', async () => {
  const fs = fakeFs();
  const { run } = setup({ fs });
  await run.runPrompt(PROMPT);
  assert.ok(fs.log.some(([op, p, options]) => op === 'mkdir' && p === TMP && options.recursive === true && options.mode === 0o700));
  assert.deepStrictEqual(fs.log.find(([op]) => op === 'write'), ['write', SYSTEM_FILE, PROMPT.system, 0o600]);
  assert.ok(fs.log.some(([op, p]) => op === 'rm' && p === SYSTEM_FILE), 'the file is deleted when the run ends');
  assert.ok(!fs.files.has(SYSTEM_FILE), 'the run file is gone immediately');
  run.close();
  assert.strictEqual(fs.files.size, 0);
});

test('runPrompt: the system prompt file is deleted when the run fails too', async () => {
  for (const answer of [{ out: 'nope', code: 1 }, 'hang']) {
    const fs = fakeFs();
    const { run } = setup({ fs, answer, timeoutMs: 10 });
    await assert.rejects(run.runPrompt(PROMPT));
    assert.ok(fs.log.some(([op, p, , mode]) => op === 'write' && p === SYSTEM_FILE && mode === 0o600));
    assert.ok(!fs.files.has(SYSTEM_FILE), 'the run file is deleted');
    run.close();
    assert.strictEqual(fs.files.size, 0, 'nothing is left behind');
  }
});

test('runPrompt: an npm claude.cmd on Windows is started through cmd, with every argument quoted (find.js spawnClaude)', async () => {
  const calls = [];
  const cmd = 'C:\\Users\\Some One\\AppData\\Roaming\\npm\\claude.cmd';
  const run = createRun({
    find: { find: () => cmd }, dataDir: DATA, spawnImpl: fakeSpawn({ out: REPLY_LINE }, calls), env: {}, fsImpl: fakeFs(),
    newName: () => 'abc123',
  });
  await run.runPrompt(PROMPT);
  assert.strictEqual(calls[0].options.shell, true);
  assert.deepStrictEqual(calls[0].args, []);
  assert.ok(calls[0].file.startsWith(`"${cmd}" "-p" "--input-format" "stream-json" `), calls[0].file);
  assert.ok(calls[0].file.includes('"--safe-mode" "--tools" "" "--strict-mcp-config" "--no-session-persistence" "--permission-prompts" "none"'));
  assert.ok(calls[0].file.endsWith(`"--system-prompt-file" "${SYSTEM_FILE}"`));
  assert.strictEqual(calls[0].options.env[ENV_MARK], '1');
  assert.strictEqual(calls[0].options.windowsHide, true);
  run.close();
});

test('runPrompt: the command not found is no_claude, and nothing is started', async () => {
  const { run, calls, fs } = setup({ find: missing });
  await assert.rejects(run.runPrompt(PROMPT), { code: 'no_claude', message: WORDS.no_claude });
  assert.strictEqual(calls.length, 0);
  assert.deepStrictEqual(fs.log.slice(1), [], 'no file is written either');
});

test('runPrompt: is_error, an empty result, no JSON, a non-zero exit and a start that fails are claude_failed', async () => {
  const cases = [
    ['is_error', { out: `${reply('boom', { is_error: true, subtype: 'error' })}\n` }],
    ['empty result', { out: `${reply('   ')}\n` }],
    ['no JSON', { out: 'Segmentation fault', code: 1 }],
    ['non-zero exit', { out: REPLY_OK, code: 2 }],
    ['nothing at all', { out: '', code: 1 }],
  ];
  for (const [what, said] of cases) {
    const { run } = setup({ answer: said });
    await assert.rejects(run.runPrompt(PROMPT), { code: 'claude_failed', message: WORDS.claude_failed }, what);
    run.close();
  }
  const fs = fakeFs();
  const cannotStart = createRun({ find: found, dataDir: DATA, fsImpl: fs, spawnImpl: () => { throw new Error('ENOENT'); } });
  await assert.rejects(cannotStart.runPrompt(PROMPT), { code: 'claude_failed' });
  assert.strictEqual(fs.files.size, 0, 'the system prompt file is deleted');
  cannotStart.close();
  const cannotWrite = createRun({ find: found, dataDir: DATA, fsImpl: { ...fakeFs(), writeFileSync() { throw new Error('ENOSPC'); } }, spawnImpl: fakeSpawn({ out: REPLY_LINE }) });
  await assert.rejects(cannotWrite.runPrompt(PROMPT), { code: 'claude_failed' });
  cannotWrite.close();
});

test('runPrompt: the limit words in the result or on stderr are claude_limit, before any other reading', async () => {
  for (const said of [
    { out: `${reply('Usage limit reached. Try again at 5pm.', { is_error: true })}\n`, code: 1 },
    { out: `${reply("You've hit your rate_limit for this session", { is_error: true })}\n` },
    { out: '', err: 'Error: usage limit reached\n', code: 1 },
    { out: `${reply('Not logged in, and your usage limit is reached', { is_error: true })}\n`, code: 1 },
  ]) {
    const { run } = setup({ answer: said });
    await assert.rejects(run.runPrompt(PROMPT), { code: 'claude_limit', message: WORDS.claude_limit });
    run.close();
  }
});

test('runPrompt: a run that fails for want of signing in is claude_signed_out', async () => {
  for (const said of [
    { out: `${reply('Not logged in · Please run /login', { is_error: true })}\n`, code: 1 },
    { out: '', err: 'Error: authentication_error: invalid API key\n', code: 1 },
    { out: '', err: 'Unauthorized\n', code: 1 },
  ]) {
    const { run } = setup({ answer: said });
    await assert.rejects(run.runPrompt(PROMPT), { code: 'claude_signed_out', message: WORDS.claude_signed_out });
    run.close();
  }
});

test('runPrompt: a run that takes too long is killed and is a timeout', async () => {
  const { run, calls } = setup({ answer: 'hang', timeoutMs: 10 });
  await assert.rejects(run.runPrompt(PROMPT), { code: 'timeout', message: WORDS.timeout });
  assert.strictEqual(calls[0].killed, true);
  run.close();
});

test('runPrompt: the signal kills the run: a deadline is a timeout, a cancel is passed through as it is', async () => {
  const timed = setup({ answer: 'hang' });
  await assert.rejects(timed.run.runPrompt({ ...PROMPT, signal: AbortSignal.timeout(10) }), { code: 'timeout' });
  assert.strictEqual(timed.calls[0].killed, true);
  timed.run.close();

  const cancelled = setup({ answer: 'hang' });
  const controller = new AbortController();
  const pending = cancelled.run.runPrompt({ ...PROMPT, signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, (err) => err.name === 'AbortError');
  assert.strictEqual(cancelled.calls[0].killed, true);
  assert.ok(!cancelled.fs.files.has(SYSTEM_FILE), 'the system prompt file is deleted');
  cancelled.run.close();
  assert.strictEqual(cancelled.fs.files.size, 0);

  const already = setup({ answer: 'hang' });
  const done = new AbortController();
  done.abort();
  await assert.rejects(already.run.runPrompt({ ...PROMPT, signal: done.signal }), (err) => err.name === 'AbortError');
  assert.strictEqual(already.calls.length, 0, 'nothing is started for a request already abandoned');
  assert.strictEqual(already.fs.files.size, 0);
});

test('runPrompt: a screenshot goes as a file of its own (0600), Read is the one tool, and the text says where it is', async () => {
  const fs = fakeFs();
  const { run, calls } = setup({ fs, answer: { out: REPLY_OK } });
  const image = Buffer.from('jpeg bytes').toString('base64');
  await run.runPrompt({ ...PROMPT, image });
  assert.strictEqual(calls.length, 1, 'image runs use the one-shot path and do not start a spare');
  const args = calls[0].args;
  assert.deepStrictEqual(args.slice(0, 5), ['-p', '--output-format', 'json', '--safe-mode', '--tools']);
  assert.deepStrictEqual(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2), ['--tools', 'Read']);
  assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
  assert.deepStrictEqual(args.slice(args.indexOf('--permission-prompts'), args.indexOf('--permission-prompts') + 2), ['--permission-prompts', 'none']);
  assert.deepStrictEqual(args.slice(-2), ['--add-dir', TMP]);
  assert.strictEqual(calls[0].input, `boss ko mail\n\nThe screenshot is the image file at ${IMAGE_FILE}. Read it first.`);
  assert.ok(fs.log.some(([op, p, options]) => op === 'mkdir' && p === TMP && options.recursive === true && options.mode === 0o700));
  assert.deepStrictEqual(fs.log.find(([op, p]) => op === 'write' && p === IMAGE_FILE), ['write', IMAGE_FILE, 'jpeg bytes', 0o600]);
  assert.ok(fs.log.some(([op, p]) => op === 'rm' && p === IMAGE_FILE), 'the file is deleted when the run ends');
  assert.strictEqual(fs.files.size, 0);
});

test('runPrompt: the screenshot file is written with mode 0600 and deleted when the run fails too', async () => {
  const fs = fakeFs();
  const { run } = setup({ fs, answer: { out: 'nope', code: 1 } });
  await assert.rejects(run.runPrompt({ ...PROMPT, image: 'aGk=' }), { code: 'claude_failed' });
  assert.ok(fs.log.some(([op, p, , mode]) => op === 'write' && p === IMAGE_FILE && mode === 0o600));
  assert.strictEqual(fs.files.size, 0, 'nothing is left behind');
});

test('createRun empties the screenshot folder at launch, and does not mind it not being there', () => {
  const fs = fakeFs();
  fs.files.set(path.join(TMP, 'old.jpg'), { data: 'x' });
  setup({ fs });
  assert.deepStrictEqual(fs.log[0], ['rm', TMP, { recursive: true, force: true }]);
  assert.strictEqual(fs.files.size, 0);
  const failing = { ...fakeFs(), rmSync() { throw new Error('EPERM'); } };
  assert.doesNotThrow(() => setup({ fs: failing }));
});

test('runPrompt: without a screenshot, only system prompt files are touched', async () => {
  const fs = fakeFs();
  const { run } = setup({ fs });
  await run.runPrompt(PROMPT);
  run.close();
  assert.ok(!fs.log.some(([, p]) => String(p).endsWith('.jpg')));
  assert.deepStrictEqual(fs.log.slice(1, 4).map(([op, p]) => [op, p]), [['mkdir', TMP], ['write', SYSTEM_FILE], ['rm', SYSTEM_FILE]]);
  assert.strictEqual(fs.files.size, 0);
});

// ---- Spare process pool & warming ----

test('spare: after a run, a spare is spawned; the next same-system-and-model run uses it without spawning before answering', async () => {
  const spawnsDuringRun2 = [];
  let inRun2 = false;
  const { run, calls, fs } = setup({
    answer: (call, _child, index) => {
      if (inRun2) spawnsDuringRun2.push(index);
      return { out: `${reply(`answer-${index}`)}\n` };
    },
  });

  const out1 = await run.runPrompt(PROMPT);
  assert.strictEqual(out1.text, 'answer-0');
  assert.strictEqual(calls.length, 2, 'run 1 + spare 1');
  assert.strictEqual(calls[1].input, '');
  assert.strictEqual(calls[1].killed, false);
  assert.strictEqual(fs.files.size, 1, 'spare keeps its own system prompt file');

  inRun2 = true;
  const out2 = await run.runPrompt({ ...PROMPT, user: 'second question' });
  inRun2 = false;
  assert.strictEqual(out2.text, 'answer-1', 'answered by the spare (calls[1])');
  assert.deepStrictEqual(spawnsDuringRun2, [2], 'the only new spawn happens after answering (the next spare)');
  assert.strictEqual(calls[1].input, userLine('second question'));
  assert.strictEqual(calls[1].killed, true);
  assert.strictEqual(calls.length, 3);
  run.close();
  assert.strictEqual(fs.files.size, 0);
});

test('spare: a different model or system kills the old spare and starts cold', async () => {
  for (const second of [{ ...PROMPT, model: 'opus' }, { ...PROMPT, system: 'Different system prompt.' }]) {
    const { run, calls } = setup();
    await run.runPrompt(PROMPT);
    assert.strictEqual(calls.length, 2);
    const spare = calls[1];
    await run.runPrompt(second);
    assert.strictEqual(spare.killed, true, 'old spare is killed');
    assert.strictEqual(spare.input, '', 'old spare is never written to');
    assert.strictEqual(calls.length, 4, 'cold run + new spare');
    assert.strictEqual(calls[2].input, userLine(second.user));
    run.close();
  }
});

test('spare: a spare that exited or errored before use is dropped silently and the run starts cold', async () => {
  for (const event of ['close', 'error']) {
    const { run, calls, fs } = setup();
    run.warm({ system: PROMPT.system, model: PROMPT.model });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(fs.files.size, 1);

    calls[0].child.emit(event, event === 'close' ? 1 : new Error('boom'));
    assert.strictEqual(fs.files.size, 0, 'dropped spare file is removed immediately');

    const out = await run.runPrompt(PROMPT);
    assert.strictEqual(out.text, 'Dear Sir, I need leave tomorrow.');
    assert.strictEqual(calls[0].input, '', 'dead spare is not used');
    assert.strictEqual(calls[1].input, userLine(PROMPT.user), 'cold process answers');
    run.close();
  }
});

test('spare: a used spare that closes with nothing gets one cold retry', async () => {
  // Spare closes with nothing -> cold retry succeeds.
  const ok = setup({
    answer: (_call, _child, index) => (index === 0 ? { out: '', code: 1 } : { out: `${reply('cold answer')}\n` }),
  });
  ok.run.warm({ system: PROMPT.system, model: PROMPT.model });
  const out = await ok.run.runPrompt(PROMPT);
  assert.strictEqual(out.text, 'cold answer');
  assert.strictEqual(ok.calls.length, 3, 'spare + one cold retry + next spare');
  ok.run.close();

  // Spare closes with nothing AND cold retry also closes with nothing -> fails after 1 retry (no second retry).
  const twice = setup({ answer: { out: '', code: 1 } });
  twice.run.warm({ system: PROMPT.system, model: PROMPT.model });
  await assert.rejects(twice.run.runPrompt(PROMPT), { code: 'claude_failed' });
  assert.strictEqual(twice.calls.length, 3, 'spare + 1 cold retry + post-failure spare');
  twice.run.close();

  // Spare writes stderr before closing -> something was heard, so no cold retry.
  const heard = setup({ answer: { out: '', err: 'Error: usage limit reached\n', code: 1 } });
  heard.run.warm({ system: PROMPT.system, model: PROMPT.model });
  await assert.rejects(heard.run.runPrompt(PROMPT), { code: 'claude_limit' });
  assert.strictEqual(heard.calls.length, 2, 'spare + post-failure spare (no retry)');
  heard.run.close();
});

test('spare: idle timer kills an unused spare and deletes its file', async () => {
  const { run, calls, fs } = setup({ spareMs: 20 });
  run.warm({ system: PROMPT.system, model: PROMPT.model });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(fs.files.size, 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(calls[0].killed, true);
  assert.strictEqual(fs.files.size, 0);
});

test('spare: close() kills the spare and removes its file', () => {
  const { run, calls, fs } = setup();
  run.warm({ system: PROMPT.system, model: PROMPT.model });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(fs.files.size, 1);
  run.close();
  assert.strictEqual(calls[0].killed, true);
  assert.strictEqual(fs.files.size, 0);
});

test('spare: warm() twice keeps one spare, warm() with different model replaces it, missing/failing warm() never throws', () => {
  const { run, calls } = setup();
  run.warm({ system: PROMPT.system, model: 'sonnet' });
  run.warm({ system: PROMPT.system, model: 'sonnet' });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].killed, false);

  run.warm({ system: PROMPT.system, model: 'opus' });
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[0].killed, true);
  assert.strictEqual(calls[1].killed, false);
  run.close();

  const noClaude = setup({ find: missing });
  assert.doesNotThrow(() => noClaude.run.warm({ system: PROMPT.system, model: 'sonnet' }));
  assert.strictEqual(noClaude.calls.length, 0);

  const fs = fakeFs();
  const brokenSpawn = createRun({ find: found, dataDir: DATA, fsImpl: fs, spawnImpl: () => { throw new Error('ENOENT'); } });
  assert.doesNotThrow(() => brokenSpawn.warm({ system: PROMPT.system, model: 'sonnet' }));
  assert.strictEqual(fs.files.size, 0, 'temp file cleaned up when spare spawn throws');
});

test('spare: stdout and stderr emitted while idle are drained so pipes never block', async () => {
  const { run, calls } = setup();
  run.warm({ system: PROMPT.system, model: PROMPT.model });
  const spareChild = calls[0].child;
  // Writing to stdout/stderr while idle should be consumed (not left buffered) and not kill the spare.
  assert.strictEqual(spareChild.stdout.write('{"type":"system","subtype":"init"}\n'), true);
  assert.strictEqual(spareChild.stderr.write('notice\n'), true);
  assert.strictEqual(spareChild.stdout.readableLength, 0);
  assert.strictEqual(spareChild.stderr.readableLength, 0);
  const out = await run.runPrompt(PROMPT);
  assert.strictEqual(out.text, 'Dear Sir, I need leave tomorrow.');
  assert.strictEqual(calls.length, 2, 'idle spare was still usable');
  run.close();
});

// Streaming: `onText` gets the answer's text deltas from the stream_event lines (--include-partial-messages).
const delta = (text, extra = {}) => `${JSON.stringify({
  type: 'stream_event', session_id: 's1', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, ...extra,
})}\n`;
const assistant = (text) => `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })}\n`;
const STREAMED = [
  `${JSON.stringify({ type: 'system', subtype: 'init' })}\n`,
  `${JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: {} } })}\n`,
  `${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } } })}\n`,
  delta('{"steps":'),
  delta('ignored sub-agent text', { parent_tool_use_id: 'toolu_1' }),
  delta('[]}'),
  assistant('{"steps":[]}'),
  `${reply('{"steps":[]}')}\n`,
];

test('runPrompt: with onText a text run adds --include-partial-messages, hands over each text delta in order, and answers once', async () => {
  const { run, calls } = setup({ answer: { chunks: STREAMED } });
  const got = [];
  const out = await run.runPrompt({ ...PROMPT, onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['{"steps":', '[]}']);
  assert.deepStrictEqual(out, { text: '{"steps":[]}', model: 'sonnet', usage: { inputTokens: 500, outputTokens: 40 } });
  assert.strictEqual(calls[0].args.at(-1), '--include-partial-messages');
  assert.strictEqual(calls[0].killed, true, 'the child is stopped on the result, as before');
  run.close();
});

test('runPrompt: without onText the flag is not used and stream_event lines are ignored', async () => {
  const { run, calls } = setup({ answer: { chunks: STREAMED } });
  const out = await run.runPrompt(PROMPT);
  assert.strictEqual(out.text, '{"steps":[]}');
  assert.ok(!calls[0].args.includes('--include-partial-messages'));
  run.close();
});

test('runPrompt: a delta line split over chunks, or two lines in one chunk, still comes out whole and in order', async () => {
  const joined = STREAMED.join('');
  const pieces = [];
  for (let i = 0; i < joined.length; i += 11) pieces.push(joined.slice(i, i + 11));
  const { run } = setup({ answer: { chunks: pieces } });
  const got = [];
  const out = await run.runPrompt({ ...PROMPT, onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['{"steps":', '[]}']);
  assert.strictEqual(out.text, '{"steps":[]}');
  run.close();
  const together = setup({ answer: { chunks: [`${delta('a')}${delta('b')}`, `${delta('c')}${reply('abc')}\n`] } });
  const got2 = [];
  assert.strictEqual((await together.run.runPrompt({ ...PROMPT, onText: (t) => got2.push(t) })).text, 'abc');
  assert.deepStrictEqual(got2, ['a', 'b', 'c']);
  together.run.close();
});

test('runPrompt: a failing streamed run is the same error as before, with no text handed over', async () => {
  const { run } = setup({ answer: { chunks: [`${reply('Usage limit reached', { is_error: true })}\n`] } });
  const got = [];
  await assert.rejects(run.runPrompt({ ...PROMPT, onText: (t) => got.push(t) }), { code: 'claude_limit' });
  assert.deepStrictEqual(got, []);
  run.close();
});

test('runPrompt: a cancel mid-stream kills the run at once and no text comes after it', async () => {
  const controller = new AbortController();
  const got = [];
  const s = setup({
    answer: (call, child) => {
      child.stdout.write(delta('first'));
      child.stdout.write(delta('second'));
      return 'hang';
    },
  });
  const pending = s.run.runPrompt({ ...PROMPT, signal: controller.signal, onText: (t) => { got.push(t); controller.abort(); } });
  await assert.rejects(pending, (err) => err.name === 'AbortError');
  assert.deepStrictEqual(got, ['first'], 'the second delta, read in the same chunk, is not handed over');
  assert.strictEqual(s.calls[0].killed, true);
  assert.ok(!s.fs.files.has(SYSTEM_FILE));
  s.run.close();
});

test('runPrompt: an onText that throws stops the run with that error', async () => {
  const s = setup({ answer: { chunks: STREAMED } });
  const boom = new Error('consumer broke');
  await assert.rejects(s.run.runPrompt({ ...PROMPT, onText: () => { throw boom; } }), (err) => err === boom);
  assert.strictEqual(s.calls[0].killed, true);
  s.run.close();
});

test('warm: a spare started without the flag is not used by a streamed run, and the spare after a streamed run is one', async () => {
  const s = setup({ answer: { chunks: STREAMED } });
  s.run.warm({ system: PROMPT.system, model: PROMPT.model });
  assert.strictEqual(s.calls.length, 1);
  assert.ok(!s.calls[0].args.includes('--include-partial-messages'));
  const got = [];
  await s.run.runPrompt({ ...PROMPT, onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['{"steps":', '[]}']);
  assert.strictEqual(s.calls[0].killed, true, 'the spare without the flag was put away');
  assert.ok(s.calls[1].args.includes('--include-partial-messages'), 'a run with the flag');
  assert.ok(s.calls[2].args.includes('--include-partial-messages'), 'and the new spare has it too');
  const again = [];
  await s.run.runPrompt({ ...PROMPT, onText: (t) => again.push(t) });
  assert.strictEqual(s.calls.length, 4, 'the second streamed run used the spare, and a new spare was started');
  assert.deepStrictEqual(again, ['{"steps":', '[]}']);
  s.run.close();
});

test('runPrompt: a streamed screenshot run reads stream-json from a one-shot process, hands over the deltas, and answers once', async () => {
  const fs = fakeFs();
  const { run, calls } = setup({ fs, answer: { chunks: STREAMED } });
  const got = [];
  const out = await run.runPrompt({ ...PROMPT, image: Buffer.from('jpeg bytes').toString('base64'), onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['{"steps":', '[]}']);
  assert.strictEqual(out.text, '{"steps":[]}');
  assert.deepStrictEqual(out.usage, { inputTokens: 500, outputTokens: 40 });
  assert.strictEqual(calls.length, 1);
  const { args } = calls[0];
  assert.deepStrictEqual(args.slice(0, 4), ['-p', '--output-format', 'stream-json', '--verbose']);
  assert.ok(!args.includes('--input-format'));
  assert.deepStrictEqual(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2), ['--tools', 'Read']);
  assert.strictEqual(args.at(-1), '--include-partial-messages');
  assert.strictEqual(fs.files.size, 0, 'the screenshot is deleted');
  run.close();
});

test('runPrompt: a streamed screenshot run that fails, or is cancelled, is the same error as before', async () => {
  const bad = setup({ answer: { out: `${reply('Not logged in', { is_error: true })}\n`, code: 1 } });
  await assert.rejects(bad.run.runPrompt({ ...PROMPT, image: 'aGk=', onText: () => {} }), { code: 'claude_signed_out' });
  const hang = setup({ answer: 'hang' });
  const controller = new AbortController();
  const pending = hang.run.runPrompt({ ...PROMPT, image: 'aGk=', signal: controller.signal, onText: () => {} });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, (err) => err.name === 'AbortError');
  assert.strictEqual(hang.calls[0].killed, true);
  assert.strictEqual(hang.fs.files.size, 0);
});

// A screenshot run reads with the Read tool, so it has several assistant turns: only the last one is the answer.
const se = (event) => `${JSON.stringify({ type: 'stream_event', event, parent_tool_use_id: null, session_id: 's1' })}\n`;
const turn = (text) => [se({ type: 'message_start', message: {} }), delta(text), se({ type: 'message_stop' })];
const STEP_REPLY = '{"action":{"type":"click","id":"e14"}}\n{"action":{"type":"keys","combo":"enter"}}';
const PREAMBLE_RUN = [
  `${JSON.stringify({ type: 'system', subtype: 'init' })}\n`,
  ...turn("I'll read the screenshot first."),
  assistant("I'll read the screenshot first."),
  `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] } })}\n`,
  se({ type: 'message_start', message: {} }), delta(STEP_REPLY.slice(0, 20)), delta(STEP_REPLY.slice(20)), se({ type: 'message_stop' }),
  `${reply(STEP_REPLY)}\n`,
];

test('runPrompt: a screenshot run with a preamble turn keeps the turns apart, so the first step line is not glued to it', async () => {
  const { createStepReader, MAC_ABILITIES } = require('../shared/agent/actions');
  const { run } = setup({ answer: { chunks: PREAMBLE_RUN } });
  const got = [];
  const reader = createStepReader({ abilities: MAC_ABILITIES });
  const events = [];
  const out = await run.runPrompt({ ...PROMPT, image: 'aGk=', onText: (t) => { got.push(t); events.push(...reader.push(t)); } });
  events.push(...reader.end());
  assert.strictEqual(got.join(''), `I'll read the screenshot first.\n${STEP_REPLY}`);
  assert.strictEqual(out.text, STEP_REPLY);
  assert.deepStrictEqual(events.filter((e) => e.step).map((e) => e.step.action?.type), ['click', 'keys']);
  assert.ok(!events.some((e) => e.bad));
  run.close();
});

test('runPrompt: the same for a text run, and a turn that wrote nothing adds no break', async () => {
  const { run } = setup({ answer: { chunks: [...turn('thinking aloud'), ...turn('second'), se({ type: 'message_start', message: {} }), se({ type: 'message_stop' }), `${reply('second')}\n`] } });
  const got = [];
  await run.runPrompt({ ...PROMPT, onText: (t) => got.push(t) });
  assert.strictEqual(got.join(''), 'thinking aloud\nsecond');
  run.close();
});

test('runPrompt: a sub-agent turn does not start a new line, and nothing is added before the first text', async () => {
  const sub = (event) => `${JSON.stringify({ type: 'stream_event', event, parent_tool_use_id: 'toolu_1' })}\n`;
  const { run } = setup({ answer: { chunks: [se({ type: 'message_start', message: {} }), delta('a'), sub({ type: 'message_start', message: {} }), delta('b'), `${reply('ab')}\n`] } });
  const got = [];
  await run.runPrompt({ ...PROMPT, onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['a', 'b']);
  run.close();
});

test('runPrompt: a screenshot run reads only the stream_event and result lines as JSON, and the last result wins', async (t) => {
  const parse = t.mock.method(JSON, 'parse');
  const { run } = setup({ answer: { chunks: [...PREAMBLE_RUN.slice(0, -1), `${reply('older')}\n`, `${reply(STEP_REPLY)}\n`] } });
  const out = await run.runPrompt({ ...PROMPT, image: 'aGk=', onText: () => {} });
  const parsed = parse.mock.calls.map((c) => c.arguments[0]).filter((a) => typeof a === 'string');
  assert.strictEqual(out.text, STEP_REPLY);
  assert.ok(!parsed.some((a) => a.startsWith('{"type":"assistant"') || a.startsWith('{"type":"system"') || a.startsWith('{"type":"user"')));
  parse.mock.restore();
  run.close();
});

// The real CLI (2.1.x) prints its `result` line with other keys before "type" (seen live: duration_api_ms,
// stop_reason, session_id, … then type). Reading must not depend on the key order.
const realOrderReply = (result) => JSON.stringify({
  duration_api_ms: 812, stop_reason: 'end_turn', session_id: 's1', total_cost_usd: 0.001,
  usage: { input_tokens: 500, output_tokens: 40 }, modelUsage: {}, permission_denials: [], terminal_reason: 'completed',
  type: 'result', subtype: 'success', is_error: false, result,
});

test('runPrompt: a result line whose "type" is not its first key is read (the real CLI order)', async () => {
  const { run } = setup({ answer: { out: `${realOrderReply('Dear Sir, I need leave tomorrow.')}\n` } });
  const out = await run.runPrompt(PROMPT);
  assert.strictEqual(out.text, 'Dear Sir, I need leave tomorrow.');
  run.close();
});

test('runPrompt with onText: a result line in the real CLI order ends the run', async () => {
  const { run } = setup({ answer: { out: `${realOrderReply('{"action":{"type":"wait"}}')}\n` } });
  const out = await run.runPrompt({ ...PROMPT, onText: () => {} });
  assert.strictEqual(out.text, '{"action":{"type":"wait"}}');
  run.close();
});

test('runPrompt: a screenshot run with onText reads a result line in the real CLI order', async () => {
  const { run } = setup({ answer: { chunks: [`${realOrderReply('{"action":{"type":"wait"}}')}\n`] } });
  const out = await run.runPrompt({ ...PROMPT, image: 'aGk=', onText: () => {} });
  assert.strictEqual(out.text, '{"action":{"type":"wait"}}');
  run.close();
});
