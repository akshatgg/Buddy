'use strict';

/**
 * The main side of Buddy's natural voice: starts and stops the voice worker (tts-worker.js, an Electron utilityProcess that
 * holds the Kokoro model, about 400 MB), sends it lines to speak and hands each sound back as it is made. The worker is
 * wanted warm while Buddy listens or speaks (warm()), and is ended after `idleMs` with no line (10 minutes), then started
 * again when next wanted. If it crashes (or says its model would not load, or does not load in `loadTimeoutMs`) the lines
 * waiting are failed and it is started again if it was wanted warm; a second crash within `giveUpMs` and it is given up
 * for this run: available() is false and Buddy speaks with the system's voice until it restarts.
 *
 * `fork(workerPath, args)` returns { postMessage(msg), on('message' | 'exit', fn), kill() } (main passes utilityProcess.fork);
 * `model` is createTtsModel(...). Nothing is logged here, and no text is kept (a line's text goes to the worker only).
 */

const os = require('node:os');
const path = require('node:path');

const WORKER = path.join(__dirname, 'tts-worker.js');

function createTts({
  fork, model, now = Date.now, idleMs = 600000, giveUpMs = 60000, loadTimeoutMs = 40000, cpus = os.cpus().length,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clearTimer = clearTimeout,
}) {
  let child = null;
  let loaded = false;
  let loadMs = null;
  let wanted = false; // asked to be warm: started again after a crash
  let lastFailure = null;
  let gaveUp = false;
  let idleTimer = null;
  let loadTimer = null;
  let nextJob = 1;
  const jobs = new Map(); // id -> handlers
  const giveUpListeners = [];
  const readyListeners = [];
  const low = new Set(); // lines of low priority (filling the cache of Buddy's fixed lines): not the person's, so Buddy stop leaves them
  let sawLoad = false; // a worker said it could not load the model, since the last good run

  function armIdle() {
    clearTimer(idleTimer);
    idleTimer = setTimer(() => {
      idleTimer = null;
      if (jobs.size) return armIdle(); // a line is being made: not idle
      wanted = false;
      end();
    }, idleMs);
  }

  /** Ends the worker on purpose (idle, closing): its exit is no crash. */
  function end() {
    clearTimer(idleTimer);
    clearTimer(loadTimer);
    idleTimer = null;
    loadTimer = null;
    const old = child;
    child = null;
    loaded = false;
    if (old) {
      try { old.kill(); } catch { /* already gone */ }
    }
  }

  function failAll(what) {
    for (const [id, h] of [...jobs]) {
      jobs.delete(id);
      low.delete(id);
      try { h.onError?.(what); } catch { /* the handler's own trouble */ }
    }
  }

  /** The worker `kid` went, or said it cannot work (and is killed): its lines fail; started again, or given up on a second one soon. */
  function crashed(kid, what) {
    if (child !== kid) return;
    end();
    failAll(what);
    const at = now();
    const soon = lastFailure !== null && at - lastFailure < giveUpMs;
    lastFailure = at;
    sawLoad = (soon && sawLoad) || what === 'load';
    if (soon) {
      give();
      return;
    }
    if (wanted) launch();
  }

  function give() {
    if (gaveUp) return;
    gaveUp = true;
    wanted = false;
    for (const fn of giveUpListeners) fn(sawLoad ? 'load' : 'crash');
  }

  function launch() {
    if (child) return child;
    if (gaveUp) return null;
    const paths = model.paths();
    if (!paths) return null;
    let kid;
    try {
      kid = fork(WORKER, [JSON.stringify({ paths, cpus })]);
    } catch {
      const at = now();
      const soon = lastFailure !== null && at - lastFailure < giveUpMs;
      lastFailure = at;
      if (soon) give();
      return null;
    }
    child = kid;
    loaded = false;
    kid.on('message', (m) => {
      if (child !== kid || !m) return;
      armIdle();
      if (m.type === 'ready') {
        loaded = true;
        loadMs = m.ms;
        for (const fn of readyListeners) { try { fn(); } catch { /* the listener's own trouble */ } }
        clearTimer(loadTimer);
        loadTimer = null;
      } else if (m.type === 'error' && m.what === 'load') {
        crashed(kid, 'load');
      } else if (m.type === 'error') {
        const h = jobs.get(m.job);
        if (h) {
          jobs.delete(m.job);
          low.delete(m.job);
          h.onError?.(m.what);
        }
      } else if (m.type === 'pcm') {
        jobs.get(m.job)?.onPcm?.(m);
      } else if (m.type === 'done') {
        const h = jobs.get(m.job);
        if (h) {
          jobs.delete(m.job);
          low.delete(m.job);
          h.onDone?.();
        }
      }
    });
    kid.on('exit', () => crashed(kid, 'crashed'));
    loadTimer = setTimer(() => {
      loadTimer = null;
      if (child === kid && !loaded) {
        try { kid.kill(); } catch { /* already gone */ }
        crashed(kid, 'crashed');
      }
    }, loadTimeoutMs);
    armIdle();
    return kid;
  }

  return {
    /** The model is there and the worker has not been given up. */
    available: () => !gaveUp && model.ready(),
    running: () => child !== null,
    loaded: () => loaded,
    loadMs: () => loadMs,
    /** Wants the worker loaded and waiting: started now, and started again if it crashes. */
    warm() {
      if (gaveUp || !model.ready()) return;
      wanted = true;
      if (child) armIdle();
      else launch();
    },
    /**
     * Speaks { chunks, sid, speed }: `h.onPcm({ seq, samples, rate, ms })` for each sound as it is made, then `h.onDone()`, or
     * `h.onError(what)` if the line fails ('generate', 'load', 'crashed', 'closed'). Returns { id, cancel() }, or null when there
     * is no worker to ask (no model, given up, could not be started): the caller speaks otherwise.
     */
    speak({ chunks, sid, speed = 1, low: isLow = false }, h = {}) {
      if (gaveUp || !model.ready()) return null;
      wanted = true;
      const kid = launch();
      if (!kid) return null;
      const id = nextJob++;
      jobs.set(id, h);
      if (isLow) low.add(id);
      armIdle();
      try {
        kid.postMessage({ type: 'speak', job: id, chunks, sid, speed, ...(isLow ? { low: true } : {}) });
      } catch {
        jobs.delete(id);
        low.delete(id);
        return null;
      }
      return {
        id,
        cancel() {
          if (!jobs.delete(id)) return;
          low.delete(id);
          try { child?.postMessage({ type: 'cancel', job: id }); } catch { /* the worker is gone */ }
        },
      };
    },
    /** Cancels every line (Buddy stop). */
    cancelAll() {
      for (const id of [...jobs.keys()]) {
        if (low.has(id)) continue;
        jobs.delete(id);
        try { child?.postMessage({ type: 'cancel', job: id }); } catch { /* the worker is gone */ }
      }
    },
    /** A line number that is never one of the worker's: for sound that does not come from it (the cache). */
    newId: () => nextJob++,
    /** True while a line of the person's is being made or waits (not the cache's). */
    busy: () => [...jobs.keys()].some((id) => !low.has(id)),
    /** Takes back a give-up: the model was fetched again. */
    reset() {
      gaveUp = false;
      lastFailure = null;
      sawLoad = false;
    },
    /** `fn(reason)` once, when the worker is given up for this run: 'load' (the model would not load) or 'crash'. */
    onGiveUp: (fn) => { giveUpListeners.push(fn); },
    /** `fn()` each time a worker has loaded its model. */
    onReady: (fn) => { readyListeners.push(fn); },
    /** Ends the worker (Buddy quits, the natural voice is switched off). */
    close() {
      wanted = false;
      const had = child !== null;
      end();
      if (had || jobs.size) failAll('closed');
    },
  };
}

module.exports = { createTts };
