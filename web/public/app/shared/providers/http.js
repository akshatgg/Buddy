// Made by tools/sync-web-app.js from shared/providers/http.js. Do not edit: run `npm run sync:web-app`.
import * as dep0 from '../errors.js';
const module = { exports: {} };
const require = (name) => ({ '../errors': dep0 })[name];
(function () {
'use strict';

/**
 * The HTTP plumbing every provider shares: one request, JSON in and out, and
 * provider failures turned into BuddyErrors whose messages can be shown to the
 * user as they are.
 */

const { BuddyError } = require('../errors');

// A kind of error is a short identifier ("overloaded_error", "INVALID_ARGUMENT"). Nothing else from an
// answer is ever logged: a provider can echo the person's own text back inside its message.
const TYPE_SHAPE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** What an error answer says: `text` is only for telling the kinds of failure apart; `type` is safe to log. */
async function readBody(res) {
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body);
      const type = [j?.error?.type, j?.error?.status].find((t) => typeof t === 'string' && TYPE_SHAPE.test(t)) ?? null;
      return { text: String(j?.error?.message || j?.error?.status || j?.message || body).slice(0, 300), type };
    } catch {
      return { text: body.slice(0, 300), type: null };
    }
  } catch {
    return { text: '', type: null };
  }
}

async function errorFromResponse(res, label) {
  const { text, type } = await readBody(res);
  return mapFailure({ status: res.status, text, type, label });
}

/** A failure turned into a BuddyError whose message can be shown as it is: from an HTTP status, or an error event in a stream. */
function mapFailure({ status, text, type, label }) {
  // The log gets the status and the kind of error, never the answer's own words.
  console.warn(`[buddy] ${label} answered ${status}${type ? ` (${type})` : ''}`);
  if (status === 401 || status === 403) {
    return new BuddyError('bad_key', `Your ${label} key was rejected. Check it in Settings.`);
  }
  // Checked before 429: OpenAI reports an empty wallet as a 429 too.
  if (status === 402 || /credit balance|insufficient_quota|exceeded your current quota|billing/i.test(text)) {
    return new BuddyError('no_credit', `Your ${label} account is out of credit.`);
  }
  if (status === 429) {
    return new BuddyError('rate_limited', `${label} is busy right now. Try again in a minute.`);
  }
  if (status === 404 || /model.*(not found|does not exist|not supported)/i.test(text)) {
    return new BuddyError('bad_model', "This model isn't available for your key. Pick another in Settings.");
  }
  return new BuddyError('upstream', `${label} had a problem. Try again in a moment.`); // the status is in the log, not here
}

/** A request given a deadline (AbortSignal.timeout) ran out of time: that is not the internet being down. */
const isTimeout = (err) => err?.name === 'TimeoutError';
const tookTooLong = (label) => new BuddyError('timeout', `${label} took too long to answer. Try again.`);

/**
 * fetch + JSON. A network failure becomes BuddyError('network'), and a request that ran out of time
 * BuddyError('timeout'); an abort is passed through untouched so callers can tell "cancelled" from "failed".
 */
async function requestJson({ fetchImpl = fetch, url, method = 'GET', headers = {}, body, signal, label }) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    if (isTimeout(err)) throw tookTooLong(label);
    throw new BuddyError('network', `Couldn't reach ${label}. Check your internet.`);
  }
  if (!res.ok) throw await errorFromResponse(res, label);
  try {
    return await res.json(); // the deadline covers reading the answer too
  } catch (err) {
    throw isTimeout(err) ? tookTooLong(label) : err;
  }
}

/** An error the provider sent inside a stream that had already started (`{ type, message, status, code }`). */
function errorFromEvent(err, label) {
  const type = [err?.type, err?.status].find((t) => typeof t === 'string' && TYPE_SHAPE.test(t)) ?? null;
  const status = Number.isInteger(err?.code) ? err.code : 200;
  const text = String(err?.message || err?.status || err?.type || '').slice(0, 300);
  return mapFailure({ status, text, type, label });
}

/**
 * A reader for the body of an answer: a web stream's reader, or an adapter over anything with an async iterator
 * (a stand-in for tests). Null when the answer has no body to read.
 */
function readerOf(body) {
  if (body && typeof body.getReader === 'function') return body.getReader();
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const it = body[Symbol.asyncIterator]();
    return { read: () => it.next(), cancel: async () => { await it.return?.(); } };
  }
  return null;
}

/**
 * Server-sent events, fed text as it arrives in any pieces: `push(text)` and `end()` call `onEvent({ event, data })`
 * for each whole event (lines end in \n, \r\n or \r; `data:` lines of one event join with \n; comments are skipped).
 * They answer true once `onEvent` has answered true, and read nothing after that.
 */
function createSseParser(onEvent) {
  let buf = '';
  let event = '';
  let data = [];
  let stopped = false;
  const dispatch = () => {
    if (!data.length) {
      event = '';
      return false;
    }
    const e = { event: event || 'message', data: data.join('\n') };
    event = '';
    data = [];
    return onEvent(e) === true;
  };
  const line = (l) => {
    if (l === '') return dispatch();
    if (l.startsWith(':')) return false;
    const i = l.indexOf(':');
    const field = i === -1 ? l : l.slice(0, i);
    let value = i === -1 ? '' : l.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
    return false;
  };
  return {
    push(text) {
      if (stopped) return true;
      buf += text;
      let start = 0;
      for (let i = 0; i < buf.length; i += 1) {
        const c = buf[i];
        if (c !== '\n' && c !== '\r') continue;
        if (c === '\r' && i === buf.length - 1) break; // maybe half of \r\n: wait for the next piece
        const l = buf.slice(start, i);
        if (c === '\r' && buf[i + 1] === '\n') i += 1;
        start = i + 1;
        if (line(l)) {
          stopped = true;
          buf = '';
          return true;
        }
      }
      buf = buf.slice(start);
      return false;
    },
    end() {
      if (stopped) return true;
      const rest = buf.replace(/\r$/, '');
      buf = '';
      if (rest !== '' && line(rest)) stopped = true;
      else if (dispatch()) stopped = true;
      return stopped;
    },
  };
}

/** What a cancelled request is: a timeout in words, or an abort, passed through as an abort (never a BuddyError). */
function abortFailure(signal, label) {
  if (isTimeout(signal.reason)) return tookTooLong(label);
  if (signal.reason?.name === 'AbortError') return signal.reason;
  return new DOMException('The operation was aborted', 'AbortError');
}

/**
 * fetch + server-sent events: one request whose answer is read as it arrives. `onEvent({ event, data })` is called for
 * each event and answers true to stop reading (a "[DONE]" line). Errors before the first byte are the ones requestJson
 * gives; one while reading is a timeout or a network failure in words. When `signal` aborts, reading stops at once, the
 * request is cancelled, and the abort is thrown as an abort (a timeout as a timeout), not as a provider error.
 */
async function requestStream({ fetchImpl = fetch, url, method = 'POST', headers = {}, body, signal, label, onEvent }) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    if (isTimeout(err)) throw tookTooLong(label);
    throw new BuddyError('network', `Couldn't reach ${label}. Check your internet.`);
  }
  if (!res.ok) throw await errorFromResponse(res, label);
  const reader = readerOf(res.body);
  if (!reader) throw new BuddyError('upstream', `${label} had a problem. Try again in a moment.`);
  const cancel = () => { Promise.resolve(reader.cancel?.(signal?.reason)).catch(() => {}); };
  const onAbort = () => cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  const decoder = new TextDecoder();
  // Events already read but not yet handed over when the signal fires are dropped: nothing is passed on after an abort.
  const parser = createSseParser((e) => (signal?.aborted ? true : onEvent(e)));
  try {
    if (signal?.aborted) throw abortFailure(signal, label);
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (signal?.aborted) throw abortFailure(signal, label);
        if (err?.name === 'AbortError') throw err;
        if (isTimeout(err)) throw tookTooLong(label);
        throw new BuddyError('network', `Couldn't reach ${label}. Check your internet.`);
      }
      if (signal?.aborted) throw abortFailure(signal, label);
      if (chunk.done) {
        parser.push(decoder.decode());
        parser.end();
        return;
      }
      const text = typeof chunk.value === 'string' ? chunk.value : decoder.decode(chunk.value, { stream: true });
      const stopped = parser.push(text);
      if (signal?.aborted) throw abortFailure(signal, label);
      if (stopped) return;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    cancel(); // the connection is closed whether reading ended, was stopped, or failed
  }
}

/** JSON.parse that answers null for what is not JSON (a keep-alive, a half line). */
function parseJsonOrNull(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

module.exports = { requestJson, requestStream, errorFromResponse, errorFromEvent, createSseParser, parseJsonOrNull };
})();
export const { requestJson, requestStream, errorFromResponse, errorFromEvent, createSseParser, parseJsonOrNull } = module.exports;
