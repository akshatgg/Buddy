# Better ears: sherpa-onnx keyword spotting + Silero VAD for "Hey Buddy"

Date: 2026-12-18. Branch `better-ears` (worktree ~/projects/buddy-ears), based on `listen-fix` (the wake loop survives a lost or busy microphone).
Owner asked: "it sometimes can't hear me, find open source that hears better" → chose: replace the wake engine with sherpa-onnx + Silero.

## Why (measured, not guessed)

88 clips made with the Mac's voices (Aman and Rishi en-IN, Lekha hi-IN, Samantha, Daniel, Eddy, Flo, Reed): 32 with "hey buddy"
("hey buddy", "hey buddy, open youtube on chrome", "hey buddy play arijit singh ke gaane", "okay, hey buddy") and 56 near misses
("hey daddy", "hello everybody", "hey baby", "my buddy is coming tomorrow", "hey bobby, how are you", "he is a body builder",
"open youtube on chrome"). Probe scripts: session scratchpad `sherpa-probe/` (kws-test.js, vosk-test.py).

| Engine | Clean: caught | Clean: false wakes | Noise + a TV voice: caught | Noise + TV: false wakes |
|---|---|---|---|---|
| Vosk small en-in, grammar, Buddy's rule (today) | 28/32 | **38/56** | 19/32 | **17/56** |
| sherpa-onnx KWS gigaspeech 3.3M int8, threshold 0.1, score 2.5 | **31/32** | **0/56** | **24/32** | **0/56** |

Vosk's grammar mode forces every sound onto "hey buddy"/"buddy"/[unk], so look-alikes wake it, and its rule (the phrase must
start a final result) misses the phrase said right after other talk or over a TV. sherpa-onnx's keyword spotter scores the
phrase itself. CPU: ~2.6% of one core. Raising the score past ~3 starts false wakes (3.5 → 2/56), so 2.5 it is.

"Buddy" alone as a keyword: 19/56 false wakes ("hello every**body**", "my buddy …"). Today Buddy accepts "Buddy" alone only
when at most 0.6 s of noise came before it; the new rule keeps that meaning with Silero VAD: a one-word phrase counts only
when there was no speech in the `WAKE_QUIET_BEFORE_MS` (500 ms) before its first token.

## What changes

1. **The wake phrase is spotted by sherpa-onnx `KeywordSpotter`** (already a dependency: sherpa-onnx-node 1.13.8, shipped
   unpacked for "Only my voice"; mac arm64 + win x64), in an Electron utilityProcess (a native crash ends only that process).
2. **Silero VAD** (same library, `Vad`, silero_vad.onnx 629 KB, MIT) runs beside it on the same audio and says, every
   chunk, whether a voice is there. It is used (a) for the one-word rule above, (b) to tell "Hey Buddy" + a pause (→ "Yes?")
   from "Hey Buddy open chrome" (→ request in the same breath), (c) as the level fed to VoiceTiming for the request's end
   (1 = voice, 0 = quiet), so a fan or TV no longer keeps the request open or ends it early.
3. **Any name works.** Keywords are text split into the model's word pieces in JS (shared/wake-tokens.js), so "Hey Raju"
   wakes it with no "the model can't hear that name" hint.
4. **Vosk stays** for the short yes/no answers ("hear" command) and as the wake engine when the new one cannot run (no model
   yet, the worker failed to load, or crashed twice in 60 s). Nothing about the request recording, early transcription,
   Only my voice, or the server changes.
5. **Android** gets the same engine in a second phase, on branch plat-android (its sherpa-onnx 1.13.8 AAR already has
   `KeywordSpotter` and `Vad`). Not in this branch.

## The model ("Buddy's sharper ears")

One tar.gz published as a Buddy release asset, tag `hearing-model-1`, like `voice-model-1` and `speaker-model-1`:
`encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx` (4.8 MB), `decoder-…int8.onnx` (0.28 MB), `joiner-…int8.onnx`
(0.16 MB), `tokens.txt`, `silero_vad.onnx`, plus `LICENSE-NOTES.txt` (Apache-2.0 k2-fsa gigaspeech KWS; MIT Silero).
About 6 MB. Upstream: https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2
and https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx. `tools/pack-hearing-model.js` makes
the tar.gz and prints its sha256/bytes and the `gh release` command; the OWNER publishes it (not Claude). Until then a dev
run can point `BUDDY_HEARING_MODEL_DIR` at an unpacked folder.

The word-piece vocabulary (500 pieces + scores, sentencepiece UNIGRAM model, from the model's bpe.model) is committed as
`shared/wake-vocab.json` (16 KB) so both apps split keywords the same way.

## Pieces

- `shared/wake-tokens.js` — `piecesOf(text, vocab)`: sentencepiece unigram (Viterbi over piece scores; each word gets the
  `▁` prefix; uppercase; characters the vocab lacks → no keyword); `keywordLine(phrase, vocab)` → `"▁HE Y ▁BU D D Y @hey_buddy"`;
  `keywordsText(phrases, vocab)` → the keywords file text (phrases it cannot split are left out).
- `shared/hearing-rules.js` — pure decisions: `WAKE_KWS` {threshold 0.1, score 2.5, trailingBlanks 1, maxActivePaths 4},
  `WAKE_QUIET_BEFORE_MS` 500, `FOLLOW_WINDOW_MS` 700; `wakeFromSpot({ keyword, startSample, tokenSamples }, phrases, vadBefore)`
  → `{ phrase, fromSample, phraseFrom, phraseTo }` or null (one-word rule); `followsAfter(vadFlags)`.
- `shared/hearing-model.js` — the release spec (tag, file, url, sha256, bytes, files) like shared/voice-model.js.
- `src/main/hearing-model.js` — download + check + unpack into userData (reuse voice-model.js's tar.gz code), `ready()`, `dir()`.
- `src/main/hearing-worker.js` — the utilityProcess: on `{ type: 'start', phrases, keywords, kws }` builds the spotter
  and VAD; on `{ type: 'pcm', from, samples }` (Int16, 16 kHz, `from` = sample number) feeds both and answers
  `{ type: 'spot', keyword, startSample, tokenSamples }` and `{ type: 'vad', from, to, speech }` per 512-sample window;
  `{ type: 'error', what }` when a model will not load.
- `src/main/hearing.js` — main side: starts/stops the worker, a `MessageChannelMain` with one port to the worker and one to
  the ear page (`webContents.postMessage('ear:hearing', null, [port])`), restarts after a crash, gives up (→ Vosk) after two
  crashes in 60 s, `available()`.
- `src/renderer/ear/ear.js` — the wake loop takes the port when there is one: PCM goes to the worker instead of Vosk; a
  `spot` becomes the same `woke` as today; VAD flags drive the follow decision and the request's VoiceTiming. Without the
  port the loop is exactly as today.
- `src/main/wake.js` — ready when the hearing model is ready OR the Vosk model is; phrases no longer filtered by
  `model.missing()` when the hearing engine is on; nothing else in its flow changes.

## Not in scope

Android (phase 2), noise suppression models, replacing Vosk for yes/no, server Whisper, any setting in the UI (a
sensitivity slider can come later; the numbers live in shared/hearing-rules.js).

## Testing

Unit: wake-tokens against 360 phrases encoded by the official sentencepiece (`test/fixtures/wake-pieces.json`);
hearing-rules cases; hearing.js and the worker with fakes; ear-core additions. Integration (skipped when
`BUDDY_HEARING_MODEL_DIR` is unset): the real worker over generated "hey buddy" and near-miss clips must catch ≥ 7/8 and
wake on 0/14. Live: the dev app, `say -v Rishi "hey buddy, open youtube on chrome"` from the speakers.
