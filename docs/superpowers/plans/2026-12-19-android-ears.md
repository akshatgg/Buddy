# Android: the Mac's new ears, voice and speed

**Goal:** the Android app gets what the Mac got on `better-ears`: instant time/date and the name heard through
punctuation, fast answers, the new wake engine (sherpa-onnx keyword spotter + Silero VAD + bare names), conversation
mode, and the natural Kokoro voice as an opt-in download.

**Base:** branch `android-ears` = `plat-android` + `better-ears` merged (clean). Each task is built on its own branch off
`android-ears`, in its own worktree, and merged back by the lead.

**How Android follows shared/:** the app cannot run shared/'s JavaScript. `npm run sync:android`
(tools/sync-android-shared.js) writes `android/app/src/main/assets/shared.json` (data the app reads) and
`android/app/src/test/resources/*-cases.json` (inputs and the JavaScript's answers). Each Kotlin port has a JVM test that
must answer every case exactly as the JavaScript does (see QuickParseTest, ChatPromptTest). New ports follow that pattern:
export cases from the JS, port, test against them. `npm test` fails while the exports are out of date.

## Global constraints

- Commits: plain conventional messages. NO `Co-Authored-By`, NO "Generated with Claude Code", no Claude attribution anywhere.
- Never push, open PRs, publish releases, or run `deploy:server`. Never merge into other branches. Never undo other work.
- Gates for every task: `npm test` (repo root) and `cd android && ./gradlew testDebugUnitTest` all green, and
  `./gradlew :app:assembleDebug -x checkCloudProperties` builds.
- User-facing words: plain, short, the same lines as the Mac where the Mac has one.
- Privacy as today: nothing heard leaves the phone except the request after a wake; no spoken words in logs (timings only).
- Emulators (`~/Library/Android/sdk/emulator/emulator`): Task C uses AVD `Pixel_7` on port 5554 (`adb -s emulator-5554`),
  Task B uses AVD `a5_test` on port 5556 (`adb -s emulator-5556`). Always pass `-s`. Task A needs no emulator.
- The sherpa-onnx AAR is already in the app (`app/libs/sherpa-onnx-static-link-onnxruntime-1.13.8.aar`, used by
  "Only my voice"); it has KeywordSpotter, Vad, OnlineRecognizer and OfflineTts.

## Task A: instant commands parity + fast answers (branch `android-quick`)

A1. Instant commands (the 3 failing JVM tests today: QuickParseTest x2, ChatPromptTest x1):
- QuickParse.kt: the `now` kind (time/date/day, English and Hinglish) and the buddy name heard through the speech writer's
  punctuation and near-misses ("Hey, Max. Volume down.", "Emax,", "B-Mex,") exactly as shared/quick-parse.js and
  shared/hearing-rules.js do. All 690 quick cases pass.
- QuickRun.kt runs `now` on the phone (local time zone/locale), with the Mac's lines (src/main/quick.js).
- The chat's new `ignore` kind (shared/prompts.js): handled as on the Mac (src/main: grep `'ignore'`).
A2. Fast answers: port the Mac's routing (src/main/ai.js and shared/providers/gemini.js, diff `40f5e83..better-ears`):
a chat via Gemini goes to `gemini-flash-lite-latest`; a job to the saved Gemini model (default `gemini-flash-latest`)
with thinking level low. Port what applies to the phone; report what does not and why. Report (do not change) which
model Buddy's server uses for the free route.

## Task B: natural voice, opt-in (branch `android-kokoro`)

- TtsModelFile: shared/tts-model.js's TTS_MODEL (export it in shared.json) downloaded from its k2-fsa URL only when the
  person turns the natural voice on, only on an unmetered network; size + SHA-256 checked; .tar.bz2 unpacked keeping only
  `keep`/`keepSuffixes` entries, no entry may leave the folder, the ".ok" file written last (follow VoiceModel.kt /
  SpeakerModelFile.kt). Progress and failure shown in Settings.
- KokoroSpeaker implements `Speaker` with sherpa OfflineTts (Kokoro), AudioTrack playback, text cut by a port of
  shared/tts-chunks.js (checked against exported cases), the next chunk made while the last plays, short fixed lines
  ("Yes?") cached. Falls back to the phone's TtsSpeaker whenever the model is missing or fails.
- Voice picker: TTS_VOICES (exported), default `af_heart`, in Settings next to the phone voice.
- Measure on the emulator: ms to first sound for "Yes?" and a 20-word sentence, fp32 vs int8
  (`kokoro-int8-multi-lang-v1_0`); pick the faster, report numbers (emulator, not a real phone).

## Task C: new wake engine (branch `android-wake`)

- HearingModelFile: HEARING_MODEL (shared/hearing-model.js; published, sha256 + bytes filled) exported in shared.json,
  downloaded when the wake switch is on, checked, .tar.gz unpacked safely, ".ok" last.
- WakeTokens.kt: port of shared/wake-tokens.js (+ shared/wake-vocab.json as an asset), checked against exported cases.
- HearingRules.kt: port of shared/hearing-rules.js (and shared/prompt-echo.js) checked against exported cases built from
  test/hearing-rules.test.js and test/prompt-echo.test.js inputs.
- The engine: port of src/main/hearing-worker.js (makeEars) + src/main/hearing-names.js: KeywordSpotter, Silero Vad and
  the bare-name recognizer, used by WakeControl when the hearing model is ready; Vosk's WakeListener stays the fallback.
  Keep everything WakeControl does today: the request said in the same breath starts at the phrase end, MicBus, calls
  and other apps recording pause it, "Only my voice". Timing logs like the Mac's `wake-timing` (no words).
- Device test on the emulator: the real model on test/fixtures/hearing/hey-max-through-the-room.wav and the clip sets
  the JS real-worker tests use (test/hearing-worker.test.js): wakes where the Mac wakes, near misses do not wake.

## Task D: conversation mode + ducking (after C, branch `android-follow`)

Port src/main/wake.js's follow-on (2 min window, `wakeFollowOn` switch, stop phrases end it, 600 ms of VAD speech to
count, Whisper hallucination + prompt-echo filters, a follow-up screen job or screen read needs a spoken yes, `ignore`
for side talk) and lower other sound while listening (AudioFocus transient may-duck), always restored.
