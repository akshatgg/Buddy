'use strict';

/** A fetch stand-in: records each call and answers with one status and body. */
function fakeFetch(status, body) {
  const calls = [];
  async function fetchImpl(url, init = {}) {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}

/** A fetch that fails the way Node's does when there is no network. */
function offlineFetch() {
  return async () => {
    throw new TypeError('fetch failed');
  };
}

/**
 * A fetch stand-in whose answer is a stream of `chunks` (strings, sent as UTF-8 bytes in exactly those pieces). With
 * `hangAfter`, the stream sends the chunks and then waits for ever (until it is cancelled). `state.cancelled` says the
 * reader gave up on the body; `state.sent` how many chunks were pulled out of it.
 */
function streamFetch(chunks, { status = 200, hangAfter = false } = {}) {
  const calls = [];
  const state = { cancelled: false, sent: 0 };
  async function fetchImpl(url, init = {}) {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    if (status < 200 || status >= 300) {
      const text = typeof chunks === 'string' ? chunks : JSON.stringify(chunks);
      return { ok: false, status, text: async () => text, json: async () => JSON.parse(text) };
    }
    const encoder = new TextEncoder();
    let i = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (i < chunks.length) {
          state.sent += 1;
          controller.enqueue(encoder.encode(chunks[i]));
          i += 1;
          return undefined;
        }
        if (hangAfter) return new Promise(() => {});
        controller.close();
        return undefined;
      },
      cancel() {
        state.cancelled = true;
      },
    }, { highWaterMark: 0 });
    return { ok: true, status, body };
  }
  fetchImpl.calls = calls;
  fetchImpl.state = state;
  return fetchImpl;
}

module.exports = { fakeFetch, offlineFetch, streamFetch };
