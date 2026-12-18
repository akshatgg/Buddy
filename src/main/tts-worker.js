'use strict';

/**
 * The natural voice's own process (an Electron utilityProcess): sherpa-onnx's OfflineTts over the Kokoro model. Its argv's
 * last item is JSON { paths, cpus }. It loads the model as it starts and says { type: 'ready', ms, sampleRate }; then for
 * each { type: 'speak', job, chunks, sid, speed } it makes the chunks one after the other and sends each as soon as it is
 * made: { type: 'pcm', job, seq, samples (an ArrayBuffer of Float32, mono), rate, ms }, and at the end
 * { type: 'done', job }. { type: 'cancel', job } stops a line after the chunk being made (between chunks the process listens
 * again, so a cancel is seen at once), or drops it if it has not begun. Failures are { type: 'error', what: 'load' |
 * 'generate' | 'request', job? }. A native crash here ends only this process. Nothing is written or logged, and no text is kept.
 */

const MAX_THREADS = 4; // measured: more did not help, and Buddy's own work needs the rest
const MAX_CHUNKS = 60;
const MAX_CHUNK_CHARS = 1000;

/** sherpa-onnx's config for the Kokoro model whose files are `paths`. */
function ttsConfig(paths, cpus) {
  return {
    model: {
      kokoro: {
        model: paths.model, voices: paths.voices, tokens: paths.tokens, dataDir: paths.dataDir, lexicon: paths.lexicon, lang: 'en-us',
      },
      numThreads: Math.max(1, Math.min(MAX_THREADS, cpus - 1)),
      debug: false,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  };
}

const isId = (v) => Number.isSafeInteger(v);

/**
 * The worker's logic, apart from the process: `load()` makes the engine ({ generate({ text, sid, speed }), numSpeakers,
 * sampleRate }), `post(message)` sends to main, `tick()` gives messages a turn between chunks.
 */
function createTtsWorker({ load, post, tick = () => new Promise((resolve) => setImmediate(resolve)) }) {
  let engine = null;
  let current = null; // the job being made: { job, cancelled }
  const queue = [];
  let running = false;

  async function speak(item) {
    current = { job: item.job, cancelled: false };
    try {
      for (let seq = 0; seq < item.chunks.length; seq++) {
        await tick(); // a cancel that came meanwhile is seen here
        if (current.cancelled) return;
        const t0 = Date.now();
        let made;
        try {
          made = engine.generate({ text: item.chunks[seq], sid: item.sid, speed: item.speed, enableExternalBuffer: false }); // Electron refuses an external buffer
        } catch {
          post({ type: 'error', what: 'generate', job: item.job });
          return;
        }
        if (current.cancelled) return;
        const samples = made && made.samples ? new Float32Array(made.samples) : new Float32Array(0); // a copy: the engine's own buffer cannot cross processes
        if (!samples.length) continue;
        post({ type: 'pcm', job: item.job, seq, samples: samples.buffer, rate: made.sampleRate || engine.sampleRate, ms: Date.now() - t0 });
      }
      post({ type: 'done', job: item.job });
    } finally {
      current = null;
    }
  }

  async function run() {
    if (running) return;
    running = true;
    try {
      while (queue.length) await speak(queue.shift());
    } finally {
      running = false;
    }
  }

  return {
    /** Loads the engine. */
    start() {
      const t0 = Date.now();
      try {
        engine = load();
      } catch {
        post({ type: 'error', what: 'load' });
        return;
      }
      post({ type: 'ready', ms: Date.now() - t0, sampleRate: engine.sampleRate });
    },
    /** A message from main. */
    message(m) {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'cancel') {
        if (current && current.job === m.job) current.cancelled = true;
        const at = queue.findIndex((item) => item.job === m.job);
        if (at !== -1) queue.splice(at, 1);
        return;
      }
      if (m.type !== 'speak') return;
      const speed = m.speed === undefined ? 1 : m.speed;
      const ok = isId(m.job)
        && Array.isArray(m.chunks) && m.chunks.length > 0 && m.chunks.length <= MAX_CHUNKS
        && m.chunks.every((c) => typeof c === 'string' && c.trim() && c.length <= MAX_CHUNK_CHARS)
        && isId(m.sid) && m.sid >= 0 && (!engine || m.sid < engine.numSpeakers)
        && typeof speed === 'number' && speed >= 0.5 && speed <= 2;
      if (!ok) {
        post({ type: 'error', what: 'request', ...(isId(m.job) ? { job: m.job } : {}) });
        return;
      }
      if (!engine) {
        post({ type: 'error', what: 'load', job: m.job });
        return;
      }
      const item = { job: m.job, chunks: m.chunks, sid: m.sid, speed, low: m.low === true };
      if (item.low) queue.push(item);
      else { // the person's lines go before the low-priority ones
        const at = queue.findIndex((q) => q.low);
        if (at === -1) queue.push(item);
        else queue.splice(at, 0, item);
      }
      run();
    },
  };
}

if (process.parentPort) {
  const { paths, cpus } = JSON.parse(process.argv[process.argv.length - 1]);
  const worker = createTtsWorker({
    load: () => new (require('sherpa-onnx-node').OfflineTts)(ttsConfig(paths, cpus)),
    post: (m) => process.parentPort.postMessage(m),
  });
  process.parentPort.on('message', (event) => worker.message(event.data));
  worker.start();
}

module.exports = { createTtsWorker, ttsConfig };
