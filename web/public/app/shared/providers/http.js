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

/**
 * What a request answers when the service will not stream that request (a 400 about streaming or about the
 * organization being verified): not a failure for the person, the same request goes again without streaming.
 */
class NotStreamable extends Error {
  constructor() {
    super('This request cannot be streamed.');
    this.name = 'NotStreamable';
  }
}
const REFUSES_STREAMING = /stream|verif/i;

async function errorFromResponse(res, label, { canRefuseStreaming = false } = {}) {
  const { text, type } = await readBody(res);
  if (canRefuseStreaming && res.status === 400 && REFUSES_STREAMING.test(text)) return new NotStreamable();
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

// What an error event inside a stream is, as the HTTP status the same failure would have had (the stream's own answer
// is already 200, so the status says nothing). Anthropic's types, Google's statuses and OpenAI's codes.
const EVENT_STATUS = {
  invalid_request_error: 400,
  authentication_error: 401,
  invalid_api_key: 401,
  incorrect_api_key: 401,
  UNAUTHENTICATED: 401,
  permission_error: 403,
  PERMISSION_DENIED: 403,
  not_found_error: 404,
  model_not_found: 404,
  NOT_FOUND: 404,
  rate_limit_error: 429,
  rate_limit_exceeded: 429,
  RESOURCE_EXHAUSTED: 429,
  overloaded_error: 529,
  api_error: 500,
  server_error: 500,
  INTERNAL: 500,
  UNAVAILABLE: 503,
};

/** An error the provider sent inside a stream that had already started (`{ type, message, status, code }`). */
function errorFromEvent(err, label) {
  const names = [err?.code, err?.status, err?.type].filter((t) => typeof t === 'string' && TYPE_SHAPE.test(t));
  const type = names[0] ?? null;
  const status = Number.isInteger(err?.code) ? err.code : (names.map((n) => EVENT_STATUS[n]).find(Boolean) ?? 200);
  // `text` only tells kinds of failure apart (an empty wallet is reported as a rate limit too), so the names go in it.
  const text = [err?.message || err?.status || err?.type || '', ...names].join(' ').slice(0, 300);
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

// How long the end of a body is waited for after the answer is whole: a connection whose body was read to its end is
// kept for the next request; one that is cancelled is thrown away, and the next request pays for a new one.
const GRACE_MS = 250;

/** Read what is left of the body, unheard, for up to GRACE_MS (less when `signal` aborts). True when it ended in time. */
async function drain(reader, signal) {
  let timer;
  let wake;
  const give = new Promise((resolve) => {
    wake = () => resolve({ gaveUp: true });
    timer = setTimeout(wake, GRACE_MS);
    signal?.addEventListener('abort', wake, { once: true });
  });
  try {
    for (;;) {
      const chunk = await Promise.race([reader.read(), give]);
      if (chunk.gaveUp) return false;
      if (chunk.done) return true;
    }
  } catch {
    return false; // the answer is whole already: a body that fails now changes nothing
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', wake);
  }
}

/**
 * fetch + server-sent events: one request whose answer is read as it arrives. `onEvent({ event, data })` is called for
 * each event and answers true at the event that ends the answer ("message_stop", "[DONE]", a last candidate): nothing
 * after it is handed over, but the body is still read to its end (for a short while, GRACE_MS) so the connection can be
 * kept for the next request. A body that ends without that event is a network failure, not a short answer. Errors before
 * the first byte are the ones requestJson gives; one while reading is a timeout or a network failure in words. When
 * `signal` aborts, reading stops at once, the request is cancelled, and the abort is thrown as an abort (a timeout as a
 * timeout), not as a provider error. `canRefuseStreaming`: a 400 about streaming throws NotStreamable.
 */
async function requestStream({ fetchImpl = fetch, url, method = 'POST', headers = {}, body, signal, label, onEvent, canRefuseStreaming = false }) {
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
  if (!res.ok) throw await errorFromResponse(res, label, { canRefuseStreaming });
  const reader = readerOf(res.body);
  if (!reader) throw new BuddyError('upstream', `${label} had a problem. Try again in a moment.`);
  const cancel = () => { Promise.resolve(reader.cancel?.(signal?.reason)).catch(() => {}); };
  const onAbort = () => cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  const decoder = new TextDecoder();
  let clean = false; // the body was read to its end (or the answer is whole and the rest is only being let go): no need to cancel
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
        if (parser.push(decoder.decode()) || parser.end()) return;
        throw new BuddyError('network', `Couldn't reach ${label}. Check your internet.`); // it stopped before the answer ended
      }
      const text = typeof chunk.value === 'string' ? chunk.value : decoder.decode(chunk.value, { stream: true });
      const stopped = parser.push(text);
      if (signal?.aborted) throw abortFailure(signal, label);
      if (stopped) {
        clean = await drain(reader, signal);
        return;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!clean) cancel(); // the connection is closed when reading was cut short or failed; a whole body leaves it to be reused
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

module.exports = {
  requestJson, requestStream, errorFromResponse, errorFromEvent, createSseParser, parseJsonOrNull, NotStreamable, GRACE_MS,
};
})();
export const { requestJson, requestStream, errorFromResponse, errorFromEvent, createSseParser, parseJsonOrNull, NotStreamable, GRACE_MS } = module.exports;
