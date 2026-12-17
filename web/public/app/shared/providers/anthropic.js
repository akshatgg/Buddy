// Made by tools/sync-web-app.js from shared/providers/anthropic.js. Do not edit: run `npm run sync:web-app`.
import * as dep0 from '../errors.js';
import * as dep1 from './http.js';
const module = { exports: {} };
const require = (name) => ({ '../errors': dep0, './http': dep1 })[name];
(function () {
'use strict';

const { BuddyError } = require('../errors');
const { requestJson, requestStream, errorFromEvent, parseJsonOrNull } = require('./http');

const BASE = 'https://api.anthropic.com/v1';
const LABEL = 'Claude';

function headers(apiKey) {
  return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
}

function messageBody({ model, system, user, image, maxTokens }) {
  const content = image
    ? [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
        { type: 'text', text: user },
      ]
    : user;
  return { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] };
}

async function complete({ apiKey, model, system, user, image, maxTokens, fetchImpl, signal }) {
  const j = await requestJson({
    fetchImpl,
    signal,
    label: LABEL,
    method: 'POST',
    url: `${BASE}/messages`,
    headers: headers(apiKey),
    body: messageBody({ model, system, user, image, maxTokens }),
  });
  const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) throw new BuddyError('empty', `${LABEL} returned no text. Try again.`);
  return {
    text,
    model: j.model || model,
    usage: { inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 },
  };
}

/**
 * complete(), but the answer is read as it is written: `onText(chunk)` gets each piece of text in order, and the
 * answer is the same { text, model, usage } at the end. An abort of `signal` stops it at once (http.js requestStream).
 */
async function stream({ apiKey, model, system, user, image, maxTokens, fetchImpl, signal, onText }) {
  let text = '';
  let usedModel = model;
  let inputTokens = 0;
  let outputTokens = 0;
  await requestStream({
    fetchImpl,
    signal,
    label: LABEL,
    url: `${BASE}/messages`,
    headers: headers(apiKey),
    body: { ...messageBody({ model, system, user, image, maxTokens }), stream: true },
    onEvent({ data }) {
      const ev = parseJsonOrNull(data);
      if (!ev || typeof ev !== 'object') return false;
      if (ev.type === 'error') throw errorFromEvent(ev.error, LABEL);
      if (ev.type === 'message_start') {
        usedModel = ev.message?.model || usedModel;
        inputTokens = ev.message?.usage?.input_tokens ?? inputTokens;
        outputTokens = ev.message?.usage?.output_tokens ?? outputTokens;
      } else if (ev.type === 'content_block_delta') {
        const piece = ev.delta?.type === 'text_delta' ? ev.delta.text : '';
        if (typeof piece === 'string' && piece) {
          text += piece;
          onText?.(piece);
        }
      } else if (ev.type === 'message_delta') {
        inputTokens = ev.usage?.input_tokens ?? inputTokens;
        outputTokens = ev.usage?.output_tokens ?? outputTokens;
      }
      return ev.type === 'message_stop';
    },
  });
  const answer = text.trim();
  if (!answer) throw new BuddyError('empty', `${LABEL} returned no text. Try again.`);
  return { text: answer, model: usedModel, usage: { inputTokens, outputTokens } };
}

async function listModels({ apiKey, fetchImpl, signal }) {
  const j = await requestJson({ fetchImpl, signal, label: LABEL, url: `${BASE}/models?limit=100`, headers: headers(apiKey) });
  return (j.data || []).map((m) => m.id).filter(Boolean);
}

module.exports = {
  id: 'anthropic',
  label: 'Claude (Anthropic)',
  keyUrl: 'https://console.anthropic.com/settings/keys',
  keyPrefixes: ['sk-ant-'],
  fallbackModels: ['claude-haiku-4-5-20251001', 'claude-sonnet-5-5'],
  isVisionModel: () => true,
  complete,
  stream,
  listModels,
};
})();
export const { id, label, keyUrl, keyPrefixes, fallbackModels, isVisionModel, complete, stream, listModels } = module.exports;
