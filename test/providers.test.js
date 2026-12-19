'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { fakeFetch, offlineFetch } = require('./helpers/fake-fetch');
const { BuddyError } = require('../shared/errors');
const { PROVIDERS, PROVIDER_IDS, getProvider, providerForKey } = require('../shared/providers');

const ASK = { apiKey: 'k-123', system: 'SYS', user: 'USER', image: null, maxTokens: 1024 };

test('the four providers are registered in order', () => {
  assert.deepStrictEqual(PROVIDER_IDS, ['anthropic', 'openai', 'gemini', 'groq']);
  for (const id of PROVIDER_IDS) {
    const p = PROVIDERS[id];
    assert.strictEqual(p.id, id);
    assert.ok(p.label && p.keyUrl.startsWith('https://') && p.fallbackModels.length);
  }
  assert.throws(() => getProvider('nope'), { code: 'bad_request' });
});

test('getProvider knows the registered ids only, not names every object has', () => {
  for (const id of PROVIDER_IDS) assert.strictEqual(getProvider(id), PROVIDERS[id]);
  const notProviders = [
    'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', '', 'Anthropic', ' anthropic',
    undefined, null, 1, true, ['anthropic'], { id: 'anthropic' },
  ];
  for (const bad of notProviders) {
    assert.throws(() => getProvider(bad), { code: 'bad_request' }, `getProvider(${JSON.stringify(bad)})`);
  }
});

test('every provider says how its keys begin', () => {
  assert.deepStrictEqual(
    Object.fromEntries(PROVIDER_IDS.map((id) => [id, PROVIDERS[id].keyPrefixes])),
    { anthropic: ['sk-ant-'], openai: ['sk-'], gemini: ['AIza'], groq: ['gsk_'] },
  );
});

test('providerForKey names the provider a key begins like, and null when it begins like none', () => {
  const cases = [
    ['sk-ant-api03-x', 'anthropic'],
    ['sk-proj-x', 'openai'],
    ['sk-x', 'openai'],
    ['AIzaSyx', 'gemini'],
    ['gsk_x', 'groq'],
    ['hello', null],
    ['', null],
    [undefined, null],
    [42, null],
    // Only the start counts, and exactly as written: keys are case-sensitive.
    ['my-sk-ant-key', null],
    ['AIZASYX', null],
    ['SK-ANT-x', null],
    ['sk', null],
    ['gsk', null],
    // Anything that is not text.
    [null, null],
    [true, null],
    [{}, null],
    [['sk-ant-x'], null],
    [{ toString: () => 'sk-ant-x' }, null],
  ];
  for (const [key, id] of cases) assert.strictEqual(providerForKey(key), id, JSON.stringify(key) ?? String(key));
});

test('providerForKey: the longest matching start wins, whichever provider is listed first', () => {
  PROVIDER_IDS.reverse(); // now OpenAI's short "sk-" is met before Claude's "sk-ant-"
  try {
    assert.strictEqual(providerForKey('sk-ant-api03-x'), 'anthropic');
    assert.strictEqual(providerForKey('sk-proj-x'), 'openai');
  } finally {
    PROVIDER_IDS.reverse();
  }
  assert.deepStrictEqual(PROVIDER_IDS, ['anthropic', 'openai', 'gemini', 'groq']);
});

test('claude: builds a Messages request and reads text and usage', async () => {
  const fetchImpl = fakeFetch(200, {
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'text', text: ' Hello. ' }],
    usage: { input_tokens: 11, output_tokens: 3 },
  });
  const out = await getProvider('anthropic').complete({ ...ASK, model: 'claude-haiku-4-5-20251001', fetchImpl });
  const call = fetchImpl.calls[0];
  assert.strictEqual(call.url, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(call.init.headers['x-api-key'], 'k-123');
  assert.strictEqual(call.init.headers['anthropic-version'], '2023-06-01');
  assert.deepStrictEqual(call.body, {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 1024,
    system: 'SYS',
    messages: [{ role: 'user', content: 'USER' }],
  });
  assert.deepStrictEqual(out, {
    text: 'Hello.',
    model: 'claude-haiku-4-5-20251001',
    usage: { inputTokens: 11, outputTokens: 3 },
  });
});

test('claude: a screenshot goes first as a base64 JPEG block', async () => {
  const fetchImpl = fakeFetch(200, { content: [{ type: 'text', text: 'ok' }], usage: {} });
  await getProvider('anthropic').complete({ ...ASK, image: 'IMG', model: 'm', fetchImpl });
  assert.deepStrictEqual(fetchImpl.calls[0].body.messages[0].content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'IMG' } },
    { type: 'text', text: 'USER' },
  ]);
});

test('openai: builds a Chat Completions request with a data-URL image', async () => {
  const fetchImpl = fakeFetch(200, {
    model: 'gpt-4.1-mini',
    choices: [{ message: { content: 'Hi!' } }],
    usage: { prompt_tokens: 20, completion_tokens: 2 },
  });
  const out = await getProvider('openai').complete({ ...ASK, image: 'IMG', model: 'gpt-4.1-mini', fetchImpl });
  const call = fetchImpl.calls[0];
  assert.strictEqual(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.strictEqual(call.init.headers.Authorization, 'Bearer k-123');
  assert.strictEqual(call.body.max_completion_tokens, 1024);
  assert.strictEqual(call.body.reasoning_effort, undefined);
  assert.deepStrictEqual(call.body.messages, [
    { role: 'system', content: 'SYS' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'USER' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,IMG' } },
      ],
    },
  ]);
  assert.deepStrictEqual(out.usage, { inputTokens: 20, outputTokens: 2 });
});

test('openai: reasoning models are asked to think briefly', async () => {
  const fetchImpl = fakeFetch(200, { choices: [{ message: { content: 'x' } }], usage: {} });
  await getProvider('openai').complete({ ...ASK, model: 'gpt-5-mini', fetchImpl });
  assert.strictEqual(fetchImpl.calls[0].body.reasoning_effort, 'low');
});

test('groq: same shape, Groq base URL', async () => {
  const fetchImpl = fakeFetch(200, { choices: [{ message: { content: 'x' } }], usage: {} });
  await getProvider('groq').complete({ ...ASK, model: 'llama-3.3-70b-versatile', fetchImpl });
  assert.strictEqual(fetchImpl.calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.strictEqual(fetchImpl.calls[0].body.reasoning_effort, undefined);
});

test('gemini: builds generateContent, skips thoughts, counts thoughts as output', async () => {
  const fetchImpl = fakeFetch(200, {
    modelVersion: 'gemini-flash-latest',
    candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: 'Answer' }] } }],
    usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 5, thoughtsTokenCount: 7 },
  });
  const out = await getProvider('gemini').complete({ ...ASK, image: 'IMG', model: 'gemini-flash-latest', fetchImpl });
  const call = fetchImpl.calls[0];
  assert.strictEqual(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent');
  assert.strictEqual(call.init.headers['x-goog-api-key'], 'k-123');
  assert.deepStrictEqual(call.body.systemInstruction, { parts: [{ text: 'SYS' }] });
  assert.deepStrictEqual(call.body.contents[0].parts, [
    { text: 'USER' },
    { inline_data: { mime_type: 'image/jpeg', data: 'IMG' } },
  ]);
  assert.strictEqual(call.body.generationConfig.maxOutputTokens, 4096);
  assert.deepStrictEqual(out, { text: 'Answer', model: 'gemini-flash-latest', usage: { inputTokens: 30, outputTokens: 12 } });
});

test("gemini: `thinking: 'min'` asks for the least thinking the model takes; no thinking asked for leaves it as it was", async () => {
  const body = async (model, extra = {}) => {
    const fetchImpl = fakeFetch(200, { candidates: [{ content: { parts: [{ text: 'A' }] } }], usageMetadata: {} });
    await getProvider('gemini').complete({ ...ASK, model, fetchImpl, ...extra });
    return fetchImpl.calls[0].body.generationConfig.thinkingConfig;
  };
  assert.strictEqual(await body('gemini-flash-latest'), undefined);
  assert.deepStrictEqual(await body('gemini-flash-latest', { thinking: 'min' }), { thinkingLevel: 'low' });
  assert.deepStrictEqual(await body('gemini-3.8-flash', { thinking: 'min' }), { thinkingLevel: 'low' });
  assert.deepStrictEqual(await body('gemini-2.5-flash', { thinking: 'min' }), { thinkingBudget: 0 });
  assert.deepStrictEqual(await body('gemini-2.5-pro', { thinking: 'min' }), { thinkingBudget: 128 });
  assert.strictEqual(await body('gemini-flash-lite-latest', { thinking: 'min' }), undefined);
});

test('gemini: a model that refuses the thinking setting is asked again without it, before anything is written', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body);
    calls.push(b.generationConfig.thinkingConfig);
    if (b.generationConfig.thinkingConfig) return { ok: false, status: 400, headers: new Headers(), text: async () => '{"error":{"message":"Thinking level LOW is not supported for this model."}}', json: async () => ({ error: { message: 'Thinking level LOW is not supported for this model.' } }) };
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ candidates: [{ content: { parts: [{ text: 'A' }] } }], usageMetadata: {} }) };
  };
  const out = await getProvider('gemini').complete({ ...ASK, model: 'gemini-flash-latest', thinking: 'min', fetchImpl });
  assert.strictEqual(out.text, 'A');
  assert.deepStrictEqual(calls, [{ thinkingLevel: 'low' }, undefined]);
});

test('errors are turned into codes with messages for the user', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const cases = [
    [401, { error: { message: 'invalid x-api-key' } }, 'bad_key'],
    [403, { error: { message: 'forbidden' } }, 'bad_key'],
    [400, { error: { message: 'Your credit balance is too low to access the Anthropic API.' } }, 'no_credit'],
    [429, { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } }, 'no_credit'],
    [429, { error: { message: 'Rate limit reached' } }, 'rate_limited'],
    [404, { error: { message: 'model: claude-x not found' } }, 'bad_model'],
    [500, 'boom', 'upstream'],
  ];
  for (const [status, body, code] of cases) {
    await t.test(`${status} -> ${code}`, async () => {
      await assert.rejects(
        getProvider('anthropic').complete({ ...ASK, model: 'm', fetchImpl: fakeFetch(status, body) }),
        (err) => err.code === code && typeof err.message === 'string' && err.message.length > 0,
      );
    });
  }
});

// What a person is shown is plain words. A provider's own wording stays out of it: it can be long, in JSON, or
// echo the text the person sent. The status and the kind of error go to the log, and nothing else of the answer.
const SECRET_TEXT = 'me go home yesterday, my password is hunter2';

test('an unexpected provider error is shown as plain words, never as the provider\'s response', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const bodies = [
    { error: { type: 'api_error', message: `Internal failure while handling: ${SECRET_TEXT}` } },
    `<html>502 Bad Gateway ${SECRET_TEXT}</html>`,
    { message: SECRET_TEXT },
    '',
  ];
  for (const body of bodies) {
    await assert.rejects(
      getProvider('anthropic').complete({ ...ASK, model: 'm', fetchImpl: fakeFetch(500, body) }),
      (err) => {
        assert.strictEqual(err.code, 'upstream');
        assert.strictEqual(err.message, 'Claude had a problem. Try again in a moment.', 'plain words: no status number, no response');
        return true;
      },
      JSON.stringify(body),
    );
  }
});

test('the other provider errors keep their fixed messages too', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const cases = [
    [401, { error: { message: SECRET_TEXT } }, 'Your OpenAI key was rejected. Check it in Settings.'],
    [402, SECRET_TEXT, 'Your OpenAI account is out of credit.'],
    [429, { error: { message: SECRET_TEXT } }, 'OpenAI is busy right now. Try again in a minute.'],
    [404, { error: { message: SECRET_TEXT } }, "This model isn't available for your key. Pick another in Settings."],
  ];
  for (const [status, body, message] of cases) {
    await assert.rejects(
      getProvider('openai').complete({ ...ASK, model: 'm', fetchImpl: fakeFetch(status, body) }),
      { message },
      String(status),
    );
  }
});

test('the status and the kind of error are logged, and never any text from the response', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const cases = [
    ['anthropic', 529, { type: 'error', error: { type: 'overloaded_error', message: `Overloaded. ${SECRET_TEXT}` } }, 'Claude answered 529 (overloaded_error)'],
    ['openai', 400, { error: { type: 'invalid_request_error', message: SECRET_TEXT, code: 'bad_value' } }, 'OpenAI answered 400 (invalid_request_error)'],
    ['gemini', 400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: SECRET_TEXT } }, 'Gemini answered 400 (INVALID_ARGUMENT)'],
    ['groq', 500, `plain text ${SECRET_TEXT}`, 'Groq answered 500'],
    ['groq', 503, { message: SECRET_TEXT }, 'Groq answered 503'],
    ['anthropic', 500, '', 'Claude answered 500'],
  ];
  for (const [id, status, body, line] of cases) {
    warn.mock.resetCalls();
    await assert.rejects(getProvider(id).complete({ ...ASK, model: 'm', fetchImpl: fakeFetch(status, body) }));
    assert.deepStrictEqual(warn.mock.calls.map((c) => c.arguments), [[`[buddy] ${line}`]], `${id} ${status}`);
  }
});

test('a kind of error that is not a short identifier is not logged, since it could carry text', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const type of [SECRET_TEXT, 'x'.repeat(65), 'has space', 'quote"d', '', 42, null, ['overloaded_error']]) {
    warn.mock.resetCalls();
    const body = { error: { type, message: 'm' } };
    await assert.rejects(getProvider('anthropic').complete({ ...ASK, model: 'm', fetchImpl: fakeFetch(500, body) }));
    assert.deepStrictEqual(warn.mock.calls.map((c) => c.arguments), [['[buddy] Claude answered 500']], JSON.stringify(type));
  }
});

test('no network becomes a network error', async () => {
  await assert.rejects(
    getProvider('openai').complete({ ...ASK, model: 'm', fetchImpl: offlineFetch() }),
    { code: 'network', message: "Couldn't reach OpenAI. Check your internet." },
  );
});

/** A fetch that never answers, and gives up with the signal's reason when the signal fires, as Node's does. */
function hangingFetch(_url, { signal }) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
}

/** AbortSignal.timeout's timer does not keep Node running, so a test that waits for one needs something that does. */
async function keepingNodeAlive(run) {
  const keepAlive = setInterval(() => {}, 10);
  try {
    return await run();
  } finally {
    clearInterval(keepAlive);
  }
}

test('a request that takes too long is a timeout in plain words, not "no internet"', () => keepingNodeAlive(async () => {
  const labels = { anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', groq: 'Groq' };
  for (const id of PROVIDER_IDS) {
    const signal = AbortSignal.timeout(10);
    await assert.rejects(
      getProvider(id).complete({ ...ASK, model: 'm', fetchImpl: hangingFetch, signal }),
      { name: 'BuddyError', code: 'timeout', message: `${labels[id]} took too long to answer. Try again.` },
      id,
    );
  }
}));

test('asking for the list of models can time out the same way', () => keepingNodeAlive(async () => {
  for (const id of PROVIDER_IDS) {
    await assert.rejects(
      getProvider(id).listModels({ apiKey: 'k', fetchImpl: hangingFetch, signal: AbortSignal.timeout(10) }),
      { code: 'timeout' },
      id,
    );
  }
}));

test('a timeout while the answer is still being read is a timeout too', async () => {
  const slowBody = async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
  });
  await assert.rejects(
    getProvider('openai').complete({ ...ASK, model: 'm', fetchImpl: slowBody }),
    { code: 'timeout', message: 'OpenAI took too long to answer. Try again.' },
  );
});

test('a request that is cancelled is still passed through as an abort, not turned into a Buddy error', async () => {
  const controller = new AbortController();
  const asking = getProvider('anthropic').complete({ ...ASK, model: 'm', fetchImpl: hangingFetch, signal: controller.signal });
  controller.abort();
  await assert.rejects(asking, (err) => err.name === 'AbortError' && !(err instanceof BuddyError));
});

test('an empty answer is an error, not an empty paste', async () => {
  const fetchImpl = fakeFetch(200, { content: [], usage: {} });
  await assert.rejects(getProvider('anthropic').complete({ ...ASK, model: 'm', fetchImpl }), { code: 'empty' });
});

test('listModels: OpenAI keeps chat models only, newest-looking first', async () => {
  const fetchImpl = fakeFetch(200, {
    data: [{ id: 'gpt-4.1' }, { id: 'text-embedding-3-small' }, { id: 'gpt-4.1-mini' }, { id: 'whisper-1' }, { id: 'gpt-5' }],
  });
  assert.deepStrictEqual(await getProvider('openai').listModels({ apiKey: 'k', fetchImpl }), ['gpt-5', 'gpt-4.1-mini', 'gpt-4.1']);
});

test('listModels: Gemini strips the models/ prefix and keeps text models', async () => {
  const fetchImpl = fakeFetch(200, {
    models: [
      { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
    ],
  });
  assert.deepStrictEqual(await getProvider('gemini').listModels({ apiKey: 'k', fetchImpl }), ['gemini-flash-latest']);
});

test('listModels: Claude returns the ids as given', async () => {
  const fetchImpl = fakeFetch(200, { data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-4-5-20251001' }] });
  assert.deepStrictEqual(
    await getProvider('anthropic').listModels({ apiKey: 'k', fetchImpl }),
    ['claude-sonnet-5-5', 'claude-haiku-4-5-20251001'],
  );
  assert.strictEqual(fetchImpl.calls[0].url, 'https://api.anthropic.com/v1/models?limit=100');
});

test('vision support per provider', () => {
  assert.strictEqual(getProvider('anthropic').isVisionModel('claude-haiku-4-5-20251001'), true);
  assert.strictEqual(getProvider('openai').isVisionModel('gpt-4.1-mini'), true);
  assert.strictEqual(getProvider('openai').isVisionModel('o3-mini'), false);
  assert.strictEqual(getProvider('groq').isVisionModel('llama-3.3-70b-versatile'), false);
  assert.strictEqual(getProvider('groq').isVisionModel('meta-llama/llama-4-scout-17b-16e-instruct'), true);
  assert.strictEqual(getProvider('gemini').isVisionModel('gemini-flash-latest'), true);
});
