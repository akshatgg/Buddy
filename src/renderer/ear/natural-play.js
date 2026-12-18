'use strict';
/* global module */
/* exported NaturalPlay */

/**
 * Plays Buddy's natural voice in the ear page. Main sends the sound of a line as it is made, chunk after chunk (24 kHz mono
 * Float32, `ear:pcm`); this puts each chunk on the audio clock right where the one before ends, so the chunks run together
 * with no gap while the next is still being made. play(job) answers when the line has been heard to its end (plus the
 * output's own delay, so that Buddy's tail is never taken for an answer), or { natural: 'failed' } when no sound came (main
 * then speaks the line with the system voice), or { stopped: true } after stop(). Free of the DOM (the audio context and the
 * timers are given) so that the unit tests can run it.
 */
const NaturalPlay = (() => {
  const RATE = 24000;
  const LEAD_S = 0.03; // the first chunk starts this far ahead of the audio clock, so that it is not cut at its start
  const FADE = 48; // samples faded at each end of a chunk (2 ms), so that a join can never click
  const KEEP_LINES = 6; // sound sent ahead for lines that have not begun: no more than this many lines

  function floatsOf(samples) {
    if (samples instanceof ArrayBuffer) return samples.byteLength >= 4 ? new Float32Array(samples, 0, Math.floor(samples.byteLength / 4)) : null;
    if (ArrayBuffer.isView(samples) && samples.byteLength >= 4) return new Float32Array(samples.buffer, samples.byteOffset, Math.floor(samples.byteLength / 4));
    return null;
  }

  function createPlayer({
    makeContext = (options) => new AudioContext(options),
    now = Date.now,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (t) => clearTimeout(t),
    firstWaitMs = 15000, // no sound at all this long: the line failed
    gapWaitMs = 12000, // nothing more this long after all sound played and no end came: the line is over
    maxMs = 110000,
    tailMaxMs = 400,
  } = {}) {
    const lines = new Map(); // job -> { parts: [{ data, rate }], ended, failed }
    let active = null;

    function lineOf(job) {
      let line = lines.get(job);
      if (!line) {
        line = { parts: [], ended: false, failed: false };
        lines.set(job, line);
        while (lines.size > KEEP_LINES) lines.delete(lines.keys().next().value);
      }
      return line;
    }

    function finish(a, result) {
      if (a.over) return;
      a.over = true;
      clearTimer(a.watch);
      clearTimer(a.hard);
      clearTimer(a.tail);
      if (active === a) active = null;
      lines.delete(a.job);
      if (a.ctx) {
        for (const s of a.sources) { try { s.onended = null; s.stop(); } catch { /* already over */ } }
        try { a.ctx.close(); } catch { /* already closed */ }
      }
      a.resolve(result);
    }

    const played = (a) => ({ startedAt: a.startedAt, chunks: a.chunks });

    function watch(a, ms, then) {
      clearTimer(a.watch);
      a.watch = setTimer(() => then(), ms);
    }

    // Where the line stands: finished, starved, or still playing.
    function check(a) {
      if (a.over) return;
      const waiting = a.line.parts.length > 0;
      const allPlayed = a.ended === a.chunks;
      if ((a.line.failed || a.line.ended) && a.chunks === 0 && !waiting) return finish(a, { natural: 'failed' }); // over with no sound: nothing was said
      if (a.chunks === 0) {
        watch(a, firstWaitMs, () => finish(a, { natural: 'failed' }));
        return undefined;
      }
      if (!allPlayed || waiting) {
        clearTimer(a.watch);
        return undefined;
      }
      if (a.line.ended || a.line.failed) {
        // All of it has played: the output's own delay is waited for, then the line is over.
        const latency = a.ctx && Number(a.ctx.outputLatency) > 0 ? Math.min(tailMaxMs, Math.round(a.ctx.outputLatency * 1000)) : 0;
        const result = a.line.failed ? { partial: true, ...played(a) } : played(a);
        if (latency > 0) {
          clearTimer(a.watch);
          a.tail = setTimer(() => finish(a, result), latency);
        } else finish(a, result);
        return undefined;
      }
      watch(a, gapWaitMs, () => finish(a, { partial: true, ...played(a) })); // starved: more may still come
      return undefined;
    }

    function schedule(a, part) {
      if (!a.ctx) {
        a.ctx = makeContext({ sampleRate: RATE });
        if (a.ctx.state === 'suspended') Promise.resolve(a.ctx.resume()).catch(() => {});
      }
      const { ctx } = a;
      const n = part.data.length;
      const buffer = ctx.createBuffer(1, n, part.rate);
      const data = new Float32Array(part.data);
      const fade = Math.min(FADE, Math.floor(n / 2));
      for (let i = 0; i < fade; i++) {
        const k = i / fade;
        data[i] *= k;
        data[n - 1 - i] *= k;
      }
      buffer.copyToChannel(data, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      const at = Math.max(a.nextAt, ctx.currentTime + LEAD_S);
      source.onended = () => {
        a.ended += 1;
        check(a);
      };
      source.start(at);
      a.nextAt = at + buffer.duration;
      if (a.startedAt === null) a.startedAt = now() + Math.round((at - ctx.currentTime) * 1000);
      a.sources.push(source);
      a.chunks += 1;
    }

    function pump(a) {
      try {
        while (a.line.parts.length && !a.over) schedule(a, a.line.parts.shift());
      } catch {
        if (a.chunks === 0) return finish(a, { natural: 'failed' });
        return finish(a, { partial: true, ...played(a) });
      }
      return check(a);
    }

    return {
      /** A message from main: { job, seq, samples, rate } (a chunk), { job, end: true } or { job, fail: true }. */
      push(m) {
        if (!m || typeof m !== 'object' || !Number.isSafeInteger(m.job)) return;
        if (m.fail === true) lineOf(m.job).failed = true;
        else if (m.end === true) lineOf(m.job).ended = true;
        else {
          const data = floatsOf(m.samples);
          if (!data) return;
          lineOf(m.job).parts.push({ data, rate: Number.isFinite(m.rate) && m.rate >= 8000 && m.rate <= 96000 ? m.rate : RATE });
        }
        if (active && active.job === m.job) pump(active);
      },
      /** Plays line `job` (whatever of it has already arrived, and the rest as it comes). */
      play(job) {
        if (active) finish(active, { stopped: true }); // one line at a time: the ear's commands are queued, so this is never meant
        for (const id of [...lines.keys()]) if (id < job) lines.delete(id); // sound of lines that never played
        return new Promise((resolve) => {
          const a = { job, line: lineOf(job), ctx: null, sources: [], chunks: 0, ended: 0, nextAt: 0, startedAt: null, over: false, watch: null, tail: null, hard: null, resolve };
          active = a;
          a.hard = setTimer(() => finish(a, a.chunks ? { partial: true, ...played(a) } : { natural: 'failed' }), maxMs);
          pump(a);
        });
      },
      /** Silence at once; what was waiting is dropped, and a line playing answers { stopped: true }. */
      stop() {
        lines.clear();
        if (active) finish(active, { stopped: true });
      },
    };
  }

  return { createPlayer };
})();

if (typeof module !== 'undefined') module.exports = NaturalPlay;
