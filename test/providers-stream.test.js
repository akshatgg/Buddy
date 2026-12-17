'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { streamFetch, offlineFetch } = require('./helpers/fake-fetch');
const { BuddyError } = require('../shared/errors');
const { PROVIDER_IDS, getProvider } = require('../shared/providers');
const { createSseParser, GRACE_MS } = require('../shared/providers/http');

const ASK = { apiKey: 'k-123', system: 'SYS', user: 'USER', image: null, maxTokens: 1024 };
const sse = (obj, event) => `${event ? `event: ${event}\n` : ''}data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n\n`;

/** Cut `text` into pieces of `size` characters, so events split anywhere. */
const slices = (text, size) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

const ANTHROPIC = [
  sse({ type: 'message_start', message: { model: 'claude-x', usage: { input_tokens: 11, output_tokens: 1 } } }, 'message_start'),
  sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'content_block_start'),
  sse({ type: 'ping' }, 'ping'),
  sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' {"a":' } }, 'content_block_delta'),
  sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '1}\n' } }, 'content_block_delta'),
  sse({ type: 'content_block_stop', index: 0 }, 'content_block_stop'),
  sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }, 'message_delta'),
  sse({ type: 'message_stop' }, 'message_stop'),
].join('');

const openaiBody = [
  sse({ model: 'gpt-x', choices: [{ delta: { role: 'assistant', content: '' } }] }),
  sse({ model: 'gpt-x', choices: [{ delta: { content: ' {"a":' } }] }),
  sse({ model: 'gpt-x', choices: [{ delta: { content: '1}\n' } }] }),
  sse({ model: 'gpt-x', choices: [{ delta: {}, finish_reason: 'stop' }] }),
  sse({ model: 'gpt-x', choices: [], usage: { prompt_tokens: 11, completion_tokens: 9 } }),
  sse('[DONE]'),
].join('');

const GEMINI = [
  sse({ candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: ' {"a":' }] } }], modelVersion: 'gem-x' }),
  sse({ candidates: [{ content: { parts: [{ text: '1}\n' }] } }], modelVersion: 'gem-x' }),
  sse({ candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 4, thoughtsTokenCount: 5 }, modelVersion: 'gem-x' }),
].join('');

const CASES = {
  anthropic: { body: ANTHROPIC, id: 'anthropic', model: 'claude-x', label: 'Claude', urlPart: '/messages' },
  openai: { body: openaiBody, id: 'openai', model: 'gpt-x', label: 'OpenAI', urlPart: '/chat/completions' },
  groq: { body: openaiBody, id: 'groq', model: 'gpt-x', label: 'Groq', urlPart: '/chat/completions' },
  gemini: { body: GEMINI, id: 'gemini', model: 'gem-x', label: 'Gemini', urlPart: ':streamGenerateContent?alt=sse' },
};

test('every provider has a stream next to complete', () => {
  assert.deepStrictEqual(Object.keys(CASES).sort(), PROVIDER_IDS.slice().sort());
  for (const id of PROVIDER_IDS) assert.strictEqual(typeof getProvider(id).stream, 'function', id);
});

for (const [id, c] of Object.entries(CASES)) {
  for (const [name, cut] of [['whole', (b) => [b]], ['in 7-character pieces', (b) => slices(b, 7)], ['one character at a time', (b) => slices(b, 1)]]) {
    test(`${id}: the text arrives in order, the same ${name}, and the answer is whole`, async () => {
      const fetchImpl = streamFetch(cut(c.body));
      const got = [];
      const out = await getProvider(id).stream({ ...ASK, model: 'm', fetchImpl, onText: (t) => got.push(t) });
      assert.deepStrictEqual(got, [' {"a":', '1}\n']);
      assert.strictEqual(out.text, '{"a":1}');
      assert.strictEqual(out.model, c.model);
      assert.deepStrictEqual(out.usage, { inputTokens: 11, outputTokens: 9 });
      assert.ok(fetchImpl.calls[0].url.includes(c.urlPart), fetchImpl.calls[0].url);
      assert.strictEqual(fetchImpl.calls[0].init.method, 'POST');
    });
  }
}

test('stream requests ask for streaming, and carry the same prompt, key and cap as complete', async () => {
  const a = streamFetch([ANTHROPIC]);
  await getProvider('anthropic').stream({ ...ASK, image: 'QUJD', model: 'claude-m', fetchImpl: a });
  assert.strictEqual(a.calls[0].init.headers['x-api-key'], 'k-123');
  assert.strictEqual(a.calls[0].body.stream, true);
  assert.strictEqual(a.calls[0].body.max_tokens, 1024);
  assert.strictEqual(a.calls[0].body.system, 'SYS');
  assert.strictEqual(a.calls[0].body.messages[0].content[0].type, 'image');
  const o = streamFetch([openaiBody]);
  await getProvider('openai').stream({ ...ASK, model: 'gpt-5-mini', fetchImpl: o });
  assert.strictEqual(o.calls[0].init.headers.Authorization, 'Bearer k-123');
  assert.strictEqual(o.calls[0].body.stream, true);
  assert.deepStrictEqual(o.calls[0].body.stream_options, { include_usage: true });
  assert.strictEqual(o.calls[0].body.reasoning_effort, 'low');
  assert.strictEqual(o.calls[0].body.max_completion_tokens, 1024);
  const g = streamFetch([GEMINI]);
  await getProvider('gemini').stream({ ...ASK, model: 'gemini-x', fetchImpl: g });
  assert.strictEqual(g.calls[0].init.headers['x-goog-api-key'], 'k-123');
  assert.strictEqual(g.calls[0].body.generationConfig.maxOutputTokens, 4096);
});

test('CRLF line ends, comments, an event split in the middle of a field, and a missing final blank line all read', async () => {
  const body = ': keep-alive\r\n\r\nevent: message_stop\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\r\n\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":" there"}}\r\n\r\ndata: {"type":"message_stop"}';
  const got = [];
  const out = await getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: streamFetch(slices(body, 5)), onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['hi', ' there']);
  assert.strictEqual(out.text, 'hi there');
});

test('a multi-byte character cut between two chunks is not broken', async () => {
  const bytes = new TextEncoder().encode(sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'नमस्ते 🙂' } }) + sse({ type: 'message_stop' }));
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3));
        c.close();
      },
    }),
  });
  const got = [];
  const out = await getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl, onText: (t) => got.push(t) });
  assert.strictEqual(got.join(''), 'नमस्ते 🙂');
  assert.strictEqual(out.text, 'नमस्ते 🙂');
});

test('stream works without onText, and ignores what is not JSON', async () => {
  const out = await getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl: streamFetch(['data: not json\n\n', openaiBody]) });
  assert.strictEqual(out.text, '{"a":1}');
});

test('openai: nothing is read after [DONE]', async () => {
  const fetchImpl = streamFetch([
    sse({ choices: [{ delta: { content: 'a' } }] }), sse('[DONE]'), sse({ choices: [{ delta: { content: 'LATE' } }] }),
  ]);
  const got = [];
  const out = await getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl, onText: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['a']);
  assert.strictEqual(out.text, 'a');
  assert.strictEqual(fetchImpl.state.sent, 3, 'the body is still read to its end, so the connection can be kept');
  assert.strictEqual(fetchImpl.state.cancelled, false, 'and not thrown away');
});

test('after the end event the body is read to its end, unheard; a body that never ends is let go after a short grace', async () => {
  const hanging = streamFetch([sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } }), sse({ type: 'message_stop' })], { hangAfter: true });
  const t0 = Date.now();
  const out = await getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: hanging });
  assert.strictEqual(out.text, 'x');
  assert.ok(Date.now() - t0 >= GRACE_MS - 20 && Date.now() - t0 < GRACE_MS + 400, `waited ${Date.now() - t0} ms`);
  assert.strictEqual(hanging.state.cancelled, true, 'cancelled once the grace is over');
});

test('an abort during the grace ends it at once, and the whole answer is still returned', async () => {
  const hanging = streamFetch([sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } }), sse({ type: 'message_stop' })], { hangAfter: true });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const t0 = Date.now();
  const out = await getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: hanging, signal: controller.signal });
  assert.strictEqual(out.text, 'x');
  assert.ok(Date.now() - t0 < GRACE_MS - 50);
  assert.strictEqual(hanging.state.cancelled, true);
});

test('a stream that ends without its end event is a network error, not a short answer', async () => {
  const delta = sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'half an ans' } });
  const got = [];
  await assert.rejects(
    getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([delta]), onText: (t) => got.push(t) }),
    { code: 'network', message: "Couldn't reach Claude. Check your internet." },
  );
  assert.deepStrictEqual(got, ['half an ans']);
  await assert.rejects(
    getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse({ choices: [{ delta: { content: 'half' } }] })]) }),
    { code: 'network' },
  );
  await assert.rejects(
    getProvider('gemini').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse({ candidates: [{ content: { parts: [{ text: 'half' }] } }] })]) }),
    { code: 'network' },
  );
  // Gemini's last candidate has a finishReason: that is its end event, and nothing else follows it.
  const ok = await getProvider('gemini').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse({ candidates: [{ content: { parts: [{ text: 'whole' }] }, finishReason: 'STOP' }] })]) });
  assert.strictEqual(ok.text, 'whole');
});

test('openai: a 400 about streaming (organization not verified) is asked again whole, once, and remembered', async () => {
  const refusal = { error: { message: 'Your organization must be verified to stream this model.', type: 'invalid_request_error' } };
  const whole = { model: 'o3', choices: [{ message: { content: 'whole answer' } }], usage: { prompt_tokens: 3, completion_tokens: 4 } };
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const answer = body.stream ? { ok: false, status: 400, text: JSON.stringify(refusal) } : { ok: true, status: 200, text: JSON.stringify(whole) };
    return { ok: answer.ok, status: answer.status, text: async () => answer.text, json: async () => JSON.parse(answer.text) };
  };
  const got = [];
  for (const id of ['openai', 'groq']) {
    calls.length = 0;
    const model = `${id}-model-1`;
    const out = await getProvider(id).stream({ ...ASK, model, fetchImpl, onText: (t) => got.push(t) });
    assert.deepStrictEqual(out, { text: 'whole answer', model: 'o3', usage: { inputTokens: 3, outputTokens: 4 } });
    assert.deepStrictEqual(calls.map((b) => Boolean(b.stream)), [true, false]);
    await getProvider(id).stream({ ...ASK, model, fetchImpl });
    assert.deepStrictEqual(calls.map((b) => Boolean(b.stream)), [true, false, false], 'not asked to stream again for that model');
    await getProvider(id).stream({ ...ASK, model: `${id}-model-2`, fetchImpl });
    assert.strictEqual(calls.at(-2).stream, true, 'another model is tried');
  }
  assert.deepStrictEqual(got, [], 'no text pieces for a whole answer');
});

test('openai: other 400s are not about streaming, and are errors as in complete', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const fetchImpl = streamFetch({ error: { message: 'max_completion_tokens is too large', type: 'invalid_request_error' } }, { status: 400 });
  await assert.rejects(getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl }), { code: 'upstream' });
  assert.strictEqual(fetchImpl.calls.length, 1);
});

test('an error event keeps its kind: rate limits, keys, permissions, missing models, credit', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const cases = [
    ['anthropic', { type: 'error', error: { type: 'rate_limit_error', message: 'x' } }, 'rate_limited'],
    ['anthropic', { type: 'error', error: { type: 'authentication_error', message: 'x' } }, 'bad_key'],
    ['anthropic', { type: 'error', error: { type: 'permission_error', message: 'x' } }, 'bad_key'],
    ['anthropic', { type: 'error', error: { type: 'not_found_error', message: 'x' } }, 'bad_model'],
    ['anthropic', { type: 'error', error: { type: 'overloaded_error', message: 'x' } }, 'upstream'],
    ['anthropic', { type: 'error', error: { type: 'api_error', message: 'x' } }, 'upstream'],
    ['openai', { error: { code: 'rate_limit_exceeded', type: 'requests', message: 'x' } }, 'rate_limited'],
    ['openai', { error: { code: 'invalid_api_key', type: 'invalid_request_error', message: 'x' } }, 'bad_key'],
    ['openai', { error: { code: 'model_not_found', type: 'invalid_request_error', message: 'x' } }, 'bad_model'],
    ['openai', { error: { code: 'insufficient_quota', type: 'insufficient_quota', message: 'x' } }, 'no_credit'],
    ['openai', { error: { code: 'server_error', type: 'server_error', message: 'x' } }, 'upstream'],
    ['gemini', { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'x' } }, 'rate_limited'],
    ['gemini', { error: { status: 'RESOURCE_EXHAUSTED', message: 'x' } }, 'rate_limited'],
    ['gemini', { error: { status: 'PERMISSION_DENIED', message: 'x' } }, 'bad_key'],
    ['gemini', { error: { status: 'NOT_FOUND', message: 'x' } }, 'bad_model'],
  ];
  for (const [id, event, code] of cases) {
    await assert.rejects(getProvider(id).stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse(event)]) }), { code }, `${id} ${JSON.stringify(event)}`);
  }
});

test('an HTTP error before streaming maps like complete', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const cases = [
    ['anthropic', 401, { error: { type: 'authentication_error', message: 'bad' } }, 'bad_key', 'Your Claude key was rejected. Check it in Settings.'],
    ['openai', 429, { error: { message: 'You exceeded your current quota' } }, 'no_credit', 'Your OpenAI account is out of credit.'],
    ['groq', 429, { error: { message: 'slow down' } }, 'rate_limited', 'Groq is busy right now. Try again in a minute.'],
    ['gemini', 404, { error: { status: 'NOT_FOUND', message: 'model gone not found' } }, 'bad_model', "This model isn't available for your key. Pick another in Settings."],
    ['gemini', 500, { error: { message: 'secret user text' } }, 'upstream', 'Gemini had a problem. Try again in a moment.'],
  ];
  for (const [id, status, body, code, message] of cases) {
    const got = [];
    await assert.rejects(
      getProvider(id).stream({ ...ASK, model: 'm', fetchImpl: streamFetch(body, { status }), onText: (x) => got.push(x) }),
      (err) => err instanceof BuddyError && err.code === code && err.message === message,
      `${id} ${status}`,
    );
    assert.deepStrictEqual(got, []);
  }
});

test('no network becomes a network error', async () => {
  await assert.rejects(
    getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: offlineFetch() }),
    { code: 'network', message: "Couldn't reach Claude. Check your internet." },
  );
});

test('an error event inside the stream is a provider error in plain words', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const a = streamFetch([sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } }), sse({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded, echo of the user text' } })]);
  await assert.rejects(getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: a }), { code: 'upstream', message: 'Claude had a problem. Try again in a moment.' });
  const o = streamFetch([sse({ error: { message: 'You exceeded your current quota', type: 'insufficient_quota' } })]);
  await assert.rejects(getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl: o }), { code: 'no_credit' });
});

test('a stream with no text is the same empty error as complete', async () => {
  await assert.rejects(getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse({ type: 'message_stop' })]) }), { code: 'empty', message: 'Claude returned no text. Try again.' });
  await assert.rejects(getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse('[DONE]')]) }), { code: 'empty' });
  await assert.rejects(
    getProvider('gemini').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([sse({ promptFeedback: { blockReason: 'SAFETY' } })]) }),
    { code: 'empty', message: 'Gemini blocked this request.' },
  );
});

test('a connection lost while reading is a network error', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({ pull() { throw new TypeError('terminated'); } }),
  });
  await assert.rejects(getProvider('openai').stream({ ...ASK, model: 'm', fetchImpl }), { code: 'network', message: "Couldn't reach OpenAI. Check your internet." });
});

for (const id of Object.keys(CASES)) {
  test(`${id}: aborting mid-stream stops reading at once, cancels the request, and is an abort, not a provider error`, async () => {
    const text = id === 'gemini' ? GEMINI.split('\n\n')[0] : id === 'anthropic' ? ANTHROPIC.split('\n\n').slice(0, 4).join('\n\n') : openaiBody.split('\n\n').slice(0, 2).join('\n\n');
    const fetchImpl = streamFetch([`${text}\n\n`, sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'NEVER' } })], { hangAfter: true });
    const controller = new AbortController();
    const got = [];
    const running = getProvider(id).stream({
      ...ASK, model: 'm', fetchImpl, signal: controller.signal,
      onText: (t) => { got.push(t); controller.abort(); },
    });
    await assert.rejects(running, (err) => err.name === 'AbortError' && !(err instanceof BuddyError));
    assert.deepStrictEqual(got, [' {"a":'], 'no text after the abort');
    assert.strictEqual(fetchImpl.state.cancelled, true, 'the body was cancelled');
    assert.strictEqual(fetchImpl.calls[0].init.signal, controller.signal, 'the same signal went to fetch');
  });
}

test('an abort inside onText drops the events already read in the same piece', async () => {
  const both = sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'one' } }) + sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'two' } });
  const controller = new AbortController();
  const got = [];
  await assert.rejects(
    getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl: streamFetch([both]), signal: controller.signal, onText: (t) => { got.push(t); controller.abort(); } }),
    (err) => err.name === 'AbortError',
  );
  assert.deepStrictEqual(got, ['one']);
});

test('abort while waiting for the next piece ends the wait', async () => {
  const fetchImpl = streamFetch([sse({ type: 'message_start', message: {} })], { hangAfter: true });
  const controller = new AbortController();
  const running = getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(running, (err) => err.name === 'AbortError');
  assert.strictEqual(fetchImpl.state.cancelled, true);
});

test('an already aborted signal never reads', async () => {
  const fetchImpl = streamFetch([ANTHROPIC]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(getProvider('anthropic').stream({ ...ASK, model: 'm', fetchImpl, signal: controller.signal }), (err) => err.name === 'AbortError');
  assert.strictEqual(fetchImpl.state.sent, 0);
});

test('a deadline passing mid-stream is a timeout in plain words, as with complete', async () => {
  const fetchImpl = streamFetch([sse({ type: 'message_start', message: {} })], { hangAfter: true });
  const keepAlive = setInterval(() => {}, 10);
  try {
    await assert.rejects(
      getProvider('gemini').stream({ ...ASK, model: 'm', fetchImpl, signal: AbortSignal.timeout(20) }),
      { name: 'BuddyError', code: 'timeout', message: 'Gemini took too long to answer. Try again.' },
    );
  } finally {
    clearInterval(keepAlive);
  }
});

test('createSseParser: lines end in \\n, \\r\\n or \\r, even when \\r and \\n arrive apart', () => {
  const seen = [];
  const p = createSseParser((e) => { seen.push(e); return false; });
  for (const piece of ['data: a\r', '\n\r', '\ndata: b\rdata: c\r\r', 'event: x\ndata: d\n\n']) p.push(piece);
  p.end();
  assert.deepStrictEqual(seen, [
    { event: 'message', data: 'a' },
    { event: 'message', data: 'b\nc' },
    { event: 'x', data: 'd' },
  ]);
});
