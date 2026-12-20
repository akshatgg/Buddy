# Manual checklist

Phase 1 is the sections from The chat panel to Look and feel (the chat panel replaced the three tabs). Phase 2 is the section
"Phase 2: sign-in and free mode". The section "Settings: the sidebar and the
shortcut recorder" is the Settings polish, "Single-key shortcut" is the shortcut
that is one key tapped on its own, and the last one, "Feelings", is the buddy's
feelings: sleep, petting, shaking, sad, celebrate and listening.

Run Phase 1 before calling it done, and again after any change to
`src/native/`, `src/main/actions.js` or the panel. Run it with the installed
Buddy.app (`npm run dist:mac`, then "Install on your Mac" in the README), and use
a real API key. Accessibility and Screen Recording go to Buddy, not to your
terminal.

## Connect an AI
- [ ] Welcome → Connect an AI shows all four AIs; paste a Gemini key while Claude is chosen → Save key switches to Google Gemini and lists Gemini models.

## The chat panel
- [ ] Open the panel → it greets you by your first name ("Hi Akshat! What should we do?") and the box has the keyboard.
- [ ] TextEdit: select `i am go to market yesterday`, open the panel → the selection card shows it → press ↩ in the empty box → the fix replaces the selection, the panel stays hidden, the bubble says "Done! It's in TextEdit ✅".
- [ ] Open the panel again within 5 minutes → the same chat, with "✅ Put it in TextEdit" and Undo → Undo puts the old text back.
- [ ] TextEdit, empty line: `boss ko mail, kal chutti chahiye` → the mail goes in at the cursor (or, if the AI only shows it, Insert puts it there).
- [ ] Then `make it shorter` → the shorter mail takes the place of the first one (not a second copy).
- [ ] `what does "per my last email" mean?` → an answer with Copy only; nothing goes into the app. In Hinglish (`iska matlab kya hai`) the answer is in Hinglish.
- [ ] Gmail in Chrome, nothing selected, a draft with mistakes: `fix my English` → "📖 Read your text in Google Chrome" → the whole draft is replaced. Same in Safari.
- [ ] Gmail, a received mail open: `reply to this` → "👀 Looked at Google Chrome" → a reply. With the cursor in the reply box it goes in; with the cursor on the mail itself, it is copied ("Copied — press ⌘V") and Buddy does not say "Done!".
- [ ] `reply and send it` in WhatsApp Desktop → the reply goes in, then "Send it?" → Send → it is sent, the bubble says "Sent ✅", and Undo is gone. Not now → nothing is sent.
- [ ] Mail: write a reply, then `send it` → Send → Mail sends it (⌘⇧D). In an app Buddy doesn't know (Notes) → "I don't know how to send in Notes. Press Send yourself."
- [ ] Ask something, then click somewhere else while Buddy is thinking → nothing is typed into the app; the bubble says "Your answer is ready. Open me to see it."
- [ ] ✕ or Esc ends the chat: opening the panel again starts a new one. A click on the buddy does the same.
- [ ] After each paste, the clipboard still holds what it held before.
- [ ] Copy an image (in Preview or Finder), open the panel with nothing selected and close it, then paste in Notes → the image is still on the clipboard.

## Remembers you
- [ ] `mail to my boss Mr. Sharma, kal chutti chahiye` → "📝 Remembered: Your boss is Mr. Sharma." → the mail is to Mr. Sharma. Undo on that line forgets it.
- [ ] A new chat: `boss ko mail, I'm sick today` → the mail is to Mr. Sharma, with no [Name].
- [ ] Settings → Memory lists it; ✕ removes it; Add saves one by hand; "Forget everything" asks once more, then empties the list.
- [ ] `my ATM PIN is 4321` → nothing is remembered. Adding "My card number is 4111 1111 1111 1111" in Settings is refused.
- [ ] "Learn about me from chats" off → a chat saves nothing new, and what is saved is still used.

## Voice
- [ ] The first 🎤 (or the first opening with "Listen when the panel opens" on) → macOS asks for the microphone, the panel stays open → Allow → it listens.
- [ ] Say `boss ko mail likho, kal chutti chahiye` and stop → "Writing down what you said…" → the words appear and are sent. Also in English, and in Hindi.
- [ ] Say nothing → it stops quietly after about 8 seconds. Type a letter while it listens → it stops and nothing is sent.
- [ ] Settings → General → "Listen when the panel opens" off → the panel doesn't listen until 🎤 is pressed.
- [ ] Microphone refused in System Settings → 🎤 → "Allow the microphone in Settings." with Open Settings → Settings → Permissions shows the Microphone row.
- [ ] Without GROQ_API_KEY on the server → 🎤 → "Voice isn't set up yet."; the Admin window says "Voice needs GROQ_API_KEY in Vercel."


### Natural voice (Settings → General)
- [ ] New install: "Natural voice" is on. Settings shows "Getting the natural voice… N%" about 15 s after launch; until it is ready Buddy speaks with the system voice; when it is ready the line goes away and Buddy sounds like a person.
- [ ] Switch it off: Buddy speaks with the system voice at once, and the voice list shows the Mac's voices. Switch it on again: no new download, the list shows Heart, Bella, Michael, Emma, George, Alpha, Beta, Omega, Psi.
- [ ] Pick a voice and press Play: you hear that voice. Say "Hey Buddy": "Yes?" comes at once and Buddy does not hear itself.
- [ ] Say "stop" (or press Stop) while Buddy is speaking a long answer: it goes quiet at once and does not start again.
- [ ] Disconnect from the internet before the first download: Settings says it could not get the natural voice and the system voice keeps working; switch it off and on to try again.
- [ ] Activity Monitor: "Buddy voice" is there (about 400 MB) while Buddy is on, and gone about 10 minutes after the last thing Buddy said.

## Claude Code does the job
Run with the real Claude Code signed in (Max), on a small throwaway project with git and `npm test`.
- [ ] Settings → Claude Code → Add a folder → the folder is listed with its name and path; ✕ removes it; a folder renamed on disk shows "(not found)".
- [ ] With one project: `fix the typo in README.md` → "On it!", "🔧 Started in <name>", live lines (Reading…, Editing…), then "✅ Done in <name>" with a short summary, Open folder (opens the Finder) and Copy. The file is changed on disk.
- [ ] With two projects and none named: "Which project?" with a button per project and Not now; the pick runs there, and the next job without a name goes to the same one.
- [ ] `run the tests in <name>` → "Run npm test?" with Allow and No → Allow runs them; No → Claude Code's summary says it could not run them. (Read-only commands such as `ls` or `git status` run without a question: Claude Code allows those itself.)
- [ ] Stop during a long job → "⏹ Stopped" within 3 seconds, the files as they were at that moment.
- [ ] Close the panel during a job and open it again within 5 minutes → the same chat with the job; let it finish with the panel hidden → the bubble says "Done in <name> ✅". A question while the panel is hidden → the bubble says "Run …? Open me to answer."
- [ ] A message during a job (`what does chutti mean?`) is answered as usual; a second code job meanwhile gets "I'm still working in <name>. Stop it first."
- [ ] Claude Code signed out (`claude /logout` in a terminal) → a code job shows "Claude Code isn't signed in…" with Open Settings and nothing starts.

## Safety and errors
- [ ] Cursor in a password field in Safari, in Chrome and in one native app (Notes → Lock Note asks for a password),
  open the panel → "I don't read password fields." and nothing is read.
- [ ] With the cursor still in that native password field, ask the panel to write something → it copies the answer ("Copied — press ⌘V") and types nothing into the field.
- [ ] Accessibility switched off for Buddy, then Insert → "Copied — press ⌘V" and the text is on the clipboard.
- [ ] Wi-Fi off → send a message → "Couldn't reach …" with Try again; the buddy looks sad for a moment.
- [ ] A wrong key in Settings → "Your … key was rejected. Check it in Settings."
- [ ] With no key saved, and again with a wrong key → send a message → the error comes with an "Open Settings" button; it opens Settings, and the panel steps aside.

## Always on
These apply to the installed Buddy.app: a development run never adds a login item.
- [ ] System Settings → General → Login Items: no stray "Electron" item from earlier development runs (remove it by hand if there is one).
- [ ] Buddy on → restart the Mac → the buddy is back, waving.
- [ ] Buddy off (menu bar → Turn off buddy) → restart → no buddy, and no Buddy login item.
- [ ] Turn off buddy → ⌥Space does nothing; turn it on → ⌥Space works again.
- [ ] With Buddy off, record a shortcut in Settings → Shortcut that another app owns → "⌥ … is taken. Try another one." (its keys first, e.g. "⌃ ⌥ K is taken. Try another one.") and nothing changes.
- [ ] ⌘Q while the panel is open does nothing; menu bar → Quit quits Buddy.
- [ ] In the panel's text boxes ⌘C, ⌘V, ⌘Z and ⌘A work. ⌘W closes Settings (and the Welcome window); in the panel it does nothing.
- [ ] After a rebuild and reinstall, Accessibility may need to be switched off and on again for Buddy; then Fix works.

## Look and feel
- [ ] Floats and blinks; the head follows the pointer; dragging snaps to the side; clicks beside the character reach the app underneath.
- [ ] Visible over a full-screen app and on every desktop (Space).
- [ ] Buddy's processes stay at a few % CPU while idle (Activity Monitor).
- [ ] Light and dark mode both look right (panel, Settings, Welcome, bubble).

## Phase 2: sign-in and free mode
Run with the installed Buddy.app built with a real `cloud.json`, against the deployed server.
- [ ] First launch: the Welcome starts with "Sign in with Google"; Next stays off until you are signed in; the browser tab says "Almost done" and "You can close this tab. Buddy is finishing signing you in."
- [ ] Press Sign in, close the Google tab, press Sign in again: a new Google page opens and signing in there works.
- [ ] Press Cancel on Google's page: Buddy says "You didn't finish signing in with Google. Try again." in the Welcome and in Settings.
- [ ] Settings: the profile at the top of the sidebar shows your name and email. Sign out (at the bottom of the sidebar) → the panel says "Sign in to use Buddy." with Open Settings. Sign in again works.
- [ ] Restart the Mac: still signed in.
- [ ] Signed in as akshatg9636@gmail.com, the menu bar has "Admin…"; signed in with another Google account, it does not.
- [ ] Sign in with a second Google account: no Admin… item in the menu bar, and the Admin window cannot be opened.
- [ ] Admin → Free mode on, Unlimited, Save. Reopen Settings: the AI card says "Free AI is on. No key needed." With no key saved, a chat in Gmail (`boss ko mail, kal chutti chahiye`) works.
- [ ] Admin → Daily limit 2, Save. The third Write says "You've used today's 2 free requests. They come back at midnight."
- [ ] Admin → also let users add their own key. With a key saved, the third Write still answers; with none, it says to add one, with Open Settings.
- [ ] Admin → Users lists you, and "Today" counts up. Block → Write says "Your free access is paused."; Unblock → it works again.
- [ ] Block yourself while signed in as the admin, then Unblock: the Admin window keeps working (blocking stops free answers only).
- [ ] Admin → Free mode off, Save. Settings shows the key form again, and a key saved earlier is still there.
- [ ] `what does this mean?` with a mail open, free mode on → Buddy looks at the screen and answers (the free model can read screenshots); it costs one free request, not two.
- [ ] Wi-Fi off with free mode on: send a message → a red line in the chat says "Couldn't reach Buddy's server. Check your internet.", with Try again, and the buddy is sad for a moment, then idle.
- [ ] With the server deliberately broken (for example FIREBASE_SERVICE_ACCOUNT removed and redeployed), using Buddy shows a server problem and nobody is signed out; put it back and redeploy.
- [ ] Firestore console: users/{uid} holds only email, name, joined, lastActive, blocked, usedDay and usedCount — no text.

## Settings: the sidebar and the shortcut recorder
Run with the installed Buddy.app, signed in with a real Google account. The keys are pressed for real.
- [ ] Settings → Shortcut, click the box: while it says "Press your shortcut…", ⌥ Space doesn't open the panel; Esc gives up and ⌥ Space works again.
- [ ] Hold ⇧ and ⌘ while it waits: they show as key caps, followed by a dashed cap; let go of them and it says "Press your shortcut…" again.
- [ ] ⌘ Space: Spotlight usually takes it first, and the box keeps waiting; if it reaches the box, it is refused ("⌘Space is used by every app (Spotlight). Pick another one."). Either way the shortcut stays ⌥ Space.
- [ ] ⌘C → "⌘C is used by every app (Copy). Pick another one." and the box keeps waiting; Esc → the line goes, and the box is not red.
- [ ] ⇧⌘B → "Saved ✓". In TextEdit, ⇧⌘B opens the panel and ⌥ Space no longer does. Reset to ⌥ Space → ⌥ Space opens it again; Reset once more says "Already ⌥ Space."
- [ ] The sidebar shows your Google photo, round. (Signed in before photos were kept, it shows your initials until you sign in again.)
- [ ] Sign out at the bottom of the sidebar → "Not signed in", and Sign in with Google in its place; Sign in with Google → finish in the browser → back in Settings, your name, email, photo and Sign out. The button doesn't jump when a line appears under it.
- [ ] Every window in light and dark mode (System Settings → Appearance): Settings (each section), the Welcome (each step), Admin, the panel (empty, a long chat, an error, "Send it?", listening) and the bubble.

## Releases and Update now

- [ ] Pushing a tag `vX.Y.Z` runs Actions → Release; every job is green and the release has `Buddy-arm64.dmg`, `Buddy-Setup-x64.exe`, `latest-mac.yml` and `latest.yml`.
- [ ] The website's Download for Mac gives `Buddy-arm64.dmg` of that release.
- [ ] With an older Buddy installed in Applications, opening it shows "Buddy X.Y.Z is available" once; Update now downloads, quits, swaps the app and opens the new one (Settings → General shows the new version).
- [ ] After that update, Settings opens on Permissions with the "Buddy was updated" note; Allow, switch Buddy on in System Settings, and copy/paste work again.
- [ ] The menu bar menu shows "Update now (Buddy X.Y.Z)" while a newer version is out, and "Updating… N%" after it is pressed.
- [ ] Check now with no internet says "Could not reach GitHub…" in plain words; switching off "Check for updates automatically" stops the launch dialog.
- [ ] Buddy run from the mounted DMG (not Applications) offers Download instead of Update now.

## Single-key shortcut

- [ ] Settings → Shortcut: click the box and tap Right ⌥ on its own → saved as "Right ⌥", with the note "Tap it on its own to open your buddy: press and let go, with no other key."
- [ ] In TextEdit, tap Right ⌥ → the panel opens; tap it again → it closes.
- [ ] Hold Right ⌥ for a second and let go → nothing. Type ⌥ with a letter (a special character) → nothing. ⌥-click → nothing. Tap Left ⌥ → nothing.
- [ ] A volume, brightness or play key, and scrolling, spoil a tap like any other key: with Right ⌥ recorded, ⌥ + volume up and ⇧ ⌥ + volume change the volume and do not open Buddy; with fn recorded, fn + F12 does not; with ⌃ or ⌥ recorded, ⌃- or ⌥-scrolling does not. A tap while a page is still gliding after a flick-scroll still opens Buddy.
- [ ] Record Left ⌘: ⌘C, ⌘V and ⌘-click in other apps never open Buddy; a ⌘ tap does.
- [ ] Record ⇧ and ⌘ tapped together → "Left ⇧ Left ⌘"; tapping both opens Buddy, ⇧ alone or ⌘ alone does not.
- [ ] Record fn → "fn" and the note about emoji and dictation; tapping fn opens Buddy (after setting "Press 🌐 key to" to "Do Nothing" if macOS opens emoji instead).
- [ ] With "Press 🌐 key to: Show Emoji & Symbols", click the box and tap fn: it is still saved as "fn" (the emoji picker may open and take the focus; close it), and the note says how to turn that off.
- [ ] Record Caps Lock → "⇪ Caps Lock" and its note; each press opens or closes Buddy once, and capitals toggle as the note says.
- [ ] While recording, press ⌘ and B together → saved as "⌘ B", not as a ⌘ tap.
- [ ] Buddy has Accessibility but is not in System Settings → Privacy & Security → Input Monitoring: the single key still works (macOS lets an app with Accessibility listen to the keys).
- [ ] With Buddy's Accessibility off, click the Shortcut box: the line under it says "Buddy needs Accessibility to hear a key tapped on its own. Allow it in Permissions.", and ⇧ ⌘ B can still be recorded.
- [ ] With a single key saved and working, turn Buddy's Accessibility off in System Settings and on again: the note turns red ("Buddy needs Accessibility to hear this key. Allow it in Permissions."), and within 10 seconds of turning it back on the key works again, without restarting Buddy.
- [ ] Quit the helper (`pkill buddy-helper`): within a few seconds the key works again.
- [ ] Quit and reopen Buddy with Right ⌥ saved: tapping it opens the panel without visiting Settings.
- [ ] Type in a password field (a browser's login form), then tap the key: it opens the panel.
- [ ] Sleep and wake the Mac: the key still works.
- [ ] Turn Buddy off (General): tapping the key does nothing; on again: it works.
- [ ] Reset to ⌥ Space: ⌥ Space works again and tapping the key does nothing.

## Feelings

Run with the installed Buddy, on the Mac and on Windows. "Left alone" means the panel is closed, the pointer is
elsewhere, and no answer is on its way.
- [ ] Left alone for a minute, the buddy yawns (mouth open, eyes shut, arms out a little), then its eyes stay half shut and it floats more slowly.
- [ ] A minute later it falls asleep: sleeping eyes ‿ ‿, head down, slow breathing, the glow of its eyes and ear rims dimmed. It no longer follows the pointer.
- [ ] Asleep, "z" letters rise above its head in bursts for its first 5 minutes: three letters, then a pause, a burst about every 12 seconds. After 5 minutes no more come, and it stays asleep (eyes shut, head down, slow breathing). They go when it wakes. With Buddy turned off or the screen locked meanwhile, none come back until it shows again, and none at all if it has then slept more than 5 minutes.
- [ ] Move the pointer onto the sleeping buddy → its eyes blink open, it stretches both arms up and gives a little shake, then it follows the pointer again. The shortcut (the panel opens) and a click wake it too.
- [ ] Open the panel and leave it open, untouched, for three minutes → the buddy neither gets drowsy nor fidgets. Close it → a minute later it yawns.
- [ ] Left alone and awake, it fidgets every 15 to 25 seconds: it looks around, swings its arms, hums (happy eyes, "♪" rising) or hops.
- [ ] Rub the pointer left and right over its head, not pressed, with a real mouse and again with the trackpad → heart eyes, small hearts rising, a gentle sway. Passing over it once, or resting on it, does nothing; so does rubbing while it thinks or listens.
- [ ] Grab it and shake it hard → it wobbles while held; let go → swirl eyes, stars circling, its head going round, then it shakes it off. An ordinary drag only snaps it to the side.
- [ ] Wi-Fi off → send a message → the buddy is sad for a moment (droopy eyes, head and arms down, one sigh, a small sweat drop), then idle. The same with a wrong key, and when today's free requests are used up.
- [ ] TextEdit: a fix that goes in ("Done! It's in TextEdit ✅") → the buddy jumps with happy eyes and both arms up, with sparkles. The same for Insert, and for Send ("Sent ✅"). When the text can only be copied ("Copied — press ⌘V"), it is only happy.
- [ ] Talk to the panel → the buddy tilts its head as if leaning in; its ear rims go dim while you are quiet and light up as you talk: a normal voice clearly brighter than at rest, a loud one brighter still. When you stop, it stops listening, then thinks about what you said.
- [ ] Press 🎤 while Buddy is still thinking about a message → it listens; when you stop, it goes back to thinking until the answer comes.
- [ ] Turn Buddy off, wait three minutes, turn it on → it wakes and waves.
- [ ] Both buddies at each size (small, medium, large): the eye shapes (heart, swirl, droopy, half shut, sleeping ‿) look right, and the symbols above the head are not cut off.
- [ ] Battery, the whole app, a few minutes each: the buddy asleep for more than 5 minutes first (the "z" letters have stopped), and awake at rest (the pointer resting on it, still, so that it neither fidgets nor falls asleep). On the Mac, Buddy, Buddy Helper (GPU) and Buddy Helper (Renderer) together, in Activity Monitor's CPU tab (how far their CPU Time goes up) or its Energy tab; on Windows, Buddy's processes in Task Manager. Asleep should then use less than awake at rest, about a quarter less on a Mac with a 60 Hz screen (the design, section 5); using as much or more is a bug. In its first 5 minutes, with the letters, it uses a little more than awake at rest, about a sixth.

## In the notch
- [ ] On a MacBook with a notch, a fresh Buddy lives in the notch: two eyes either side of the camera, the notch a little wider, nothing floating. Settings → Buddy shows "Where Buddy lives" with "In the notch" chosen.
- [ ] The black shape matches the real notch in the light and the dark menu bar: no seam, no lighter or darker edge, the bottom corners rounded.
- [ ] The eyes blink, look toward the pointer, and the hover: the wings grow and the pointer is a hand over the shape; beside it, clicks reach the menu bar as before.
- [ ] A click on it opens the panel centred under the notch, its top at the bottom of the menu bar; a click anywhere else closes it; a click on it again toggles it, as on the floating buddy.
- [ ] Hinglish mail end to end from the notch: "boss ko mail, kal chutti chahiye" in Gmail, Do it: the text lands in Gmail and "Done! It's in Gmail ✅" slides out beside the right eye for a moment, then the notch shrinks back. No bubble window.
- [ ] A long sentence from Buddy ends with … and never grows wider than about 260 pt; a second one replaces the first at once.
- [ ] The moods: happy ^ ^ for a moment after a Do it; celebrate bounces twice; thinking looks up-left with the dot; sad droops; wave winks once at start; listening (🎤 in the panel) opens the eyes a little wider.
- [ ] Over a full-screen app (a video, Keynote) and on every desktop the notch Buddy is still there and still clickable.
- [ ] Lock the screen and unlock it: the eyes stop while locked and come back.
- [ ] Plug in an external screen and close the lid: Buddy floats on the external screen where it last was. Open the lid: back in the notch, the floating one gone.
- [ ] Settings → Buddy → Floating: the floating Buddy appears where it was and the notch is just a notch; In the notch: back in the notch. "Saved ✓" under the row each time.
- [ ] Size (Settings → Buddy) changes the floating Buddy only; in the notch nothing changes.
- [ ] Show buddy / Hide buddy and Turn off buddy in the menu bar menu act on the notch Buddy; with it hidden, the notch shows nothing.
- [ ] A Mac without a notch (or an external screen only): no "Where Buddy lives" row and the floating Buddy as before.
- [ ] Buddy's processes stay at a few % CPU while the notch Buddy idles (Activity Monitor).

## Claude Code is the brain

Run with the real Claude Code (2.1.289 or newer) signed in to a Max plan, and free mode off for this account.

- [ ] Settings → AI shows a fifth choice under the four keys, "Claude Code on this computer", on a row of its own. Pick it → the key box, "Get a key" and Refresh go; in their place "Claude Code: signed in as you@mail.com (Max)" in green, with Check again; the model list says Fable, Opus, Sonnet, Haiku, with Sonnet chosen.
- [ ] Settings → Claude Code says the same line; Check again there and in the AI form both ask again (the line flickers to "Checking…").
- [ ] The Welcome window (delete `onboarded` from settings.json, or a fresh user data folder with `BUDDY_USER_DATA`) → Connect an AI shows the fifth choice, and Check again works there too.
- [ ] Panel: "boss ko mail, kal chutti chahiye" → an answer in about 2–5 s with Insert and Copy, from Claude Code (Activity Monitor shows a `claude` process while it thinks, and none after).
- [ ] TextEdit: select `i am go to market yesterday`, open the panel, ↩ in the empty box → the fix replaces the selection; the panel stays hidden; "Done! It's in TextEdit ✅".
- [ ] "what does this say?" on a window with text → "👀 Looked at …", then an answer about what is on screen; `~/Library/Application Support/Buddy/claude-tmp` is empty afterwards (no screenshot and no system prompt file left), and gone after a relaunch.
- [ ] Pick Opus in the model list → the next answer comes from Opus (`ps -ax | grep claude` shows `--model opus` while it thinks); pick Sonnet again.
- [ ] Settings → AI, pick Claude (Anthropic) → the key box is back; pick Claude Code again → its line is back and nothing was saved as a key.
- [ ] In a terminal, `claude auth logout`. Check again → "Claude Code is installed but not signed in. Open a terminal, run claude, and sign in." Panel, any message → the same words in red, with Try again and Open Settings → Settings opens on AI. `claude auth login`, Check again → signed in again; Try again answers.
- [ ] Move the command away (`mv "$(which claude)" /tmp/claude.off`), Check again → "Claude Code isn't installed on this computer." with Get Claude Code → opens claude.com/claude-code. Panel → "Claude Code isn't installed on this computer. Install it, or pick another AI in Settings." with Open Settings. Move it back (`mv /tmp/claude.off <the path it came from>`), Check again → signed in.
- [ ] When the plan's limit is reached (Claude Code says so in a terminal too): the chat says "Your Claude Code usage limit is reached for now. Wait, or pick another AI in Settings." with Open Settings.
- [ ] Free mode on with own keys allowed (Admin → daily limit 1): the first message is the server's; the second comes from Claude Code (a `claude` process appears), with no "used up" error. Own keys not allowed → the "used up" error as before, and Claude Code is not run.
- [ ] Quit Buddy while an answer is on its way → no `claude` process is left behind.
- [ ] Windows: the owner tests the pick, a write, a screenshot step and the signed-out line with Claude Code installed there, once as the native `claude.exe` and once as the npm `claude.cmd` (`%APPDATA%\npm`). Quit Buddy while an answer is on its way, and Cancel a message while it thinks: no `claude` (or `node`) process is left in Task Manager.

## Buddy watches Claude Code

Run with the installed Buddy.app and the real Claude Code, signed in. Keep a copy of `~/.claude/settings.json` first.
- [ ] Settings → Claude Code: the switch "Show me what Claude Code is doing" is live, with "Buddy adds a few small hooks to Claude Code's settings so it hears when Claude Code starts, finishes or needs you." under it. On → "Watching. Hooks are in ~/.claude/settings.json." and the file has one entry on each of UserPromptSubmit, PreToolUse, PostToolUse, Stop, StopFailure, SessionEnd, PermissionRequest and Notification, whose command holds the port and the token, after your own cc-status hooks; `~/.claude/settings.json.before-buddy` is the file as it was.
- [ ] Send a prompt, then press Esc while Claude Code works → about 5 minutes later the buddy stops thinking (Esc sends no hook).
- [ ] A terminal, `claude` in a project, ask for something that reads a few files → the buddy thinks as soon as you send, and does not jump again on every tool.
- [ ] Ask for something that needs a permission (a Bash command) → the buddy waves and the bubble says "Claude Code needs you in <folder>"; allow it → thinking again; when Claude Code finishes → happy and "Claude Code is done in <folder>".
- [ ] Ask again and say no to the permission → thinking, then happy and "done", with no second wave for the same need.
- [ ] Two terminals, both working → the bubble "2 sessions working"; one finishes → "Claude Code is done in <folder> (1 still working)" and the buddy keeps thinking; the other finishes → happy.
- [ ] A run that fails (turn the network off) → sleepy and "Claude Code hit a problem in <folder>"; at your usage limit → "Claude Code's limit is reached".
- [ ] Close a terminal with Claude Code waiting for you (/exit, or close the tab) → the buddy goes idle.
- [ ] Settings → General → Always on off → the buddy goes idle and the port closes; on again → Claude Code is watched again without visiting Settings → Claude Code.
- [ ] Quit and reopen Buddy with the switch on → the same port and token, the hooks unchanged; remove Buddy's entries from the file by hand, reopen Buddy → they are back.
- [ ] Switch off → your own hooks stay as they were, Buddy's are gone, and no empty `hooks` is left behind in a file that had none.
- [ ] Put a trailing comma in `~/.claude/settings.json` and flip the switch on → "I couldn't read Claude Code's settings file, so I didn't change it.", the switch stays off, the file is untouched; fix the file and it works.
- [ ] On a Mac without Claude Code: the switch is dimmed with "Install Claude Code first.".
- [ ] Windows (the owner, as for the Windows port): the same bash command as on the Mac, run by Claude Code in Git Bash. On a Windows machine without Git Bash (Claude Code uses PowerShell there) the hook fails harmlessly, without blocking Claude Code, and watching does not work there: check both.
- [ ] Once Claude Code is Buddy's brain (piece 1 merged): a chat answer through it never moves the buddy through the hooks.
