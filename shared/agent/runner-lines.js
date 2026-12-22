'use strict';

/**
 * What the agent runner says to the person, per platform. The Mac's are the words src/main/agent/runner.js has always
 * said; the phone's and the PC's say "phone" and "PC". Windows has no Accessibility line (it has no such permission).
 * The Android app reads its lines from shared.json.
 */

const NO_ROUTE = (what) => ({
  signed_out: `Sign in to Buddy first, then I can use ${what}.`,
  blocked: 'Your free access is paused, so I cannot do jobs now.',
  network: "Couldn't reach Buddy's server. Check your internet.",
  no_key: 'Add your own API key in Settings first.',
});

const RUNNER_LINES = Object.freeze({
  mac: {
    off: 'Using your Mac is off. Turn it on in Settings → Permissions.',
    consent: 'I will click and type in your apps for you. I always ask before deleting, paying, sending or changing settings. Okay?',
    declined: "Okay, I won't.",
    freeWeak: "The free AI can't use your computer. Add your own key in Settings.",
    busy: "I'm busy with a job. Say stop first.",
    noAccess: 'Buddy needs Accessibility to use your Mac. Open Settings to allow it.',
    typeAnswer: 'Click here to type your answer.',
    tapYes: 'Tap Yes to confirm.',
    usingIt: "You're using your Mac, so I'm waiting. I'll carry on when you stop.",
    carryOn: 'Carrying on.',
    noRoute: NO_ROUTE('your Mac'),
    noRouteElse: 'I have no AI to use right now. Check Settings.',
  },
  windows: {
    off: 'Using your PC is off. Turn it on in Settings.',
    consent: 'I will click and type in your apps for you. I always ask before deleting, paying, sending or changing settings. Okay?',
    declined: "Okay, I won't.",
    freeWeak: "The free AI can't use your computer. Add your own key in Settings.",
    busy: "I'm busy with a job. Say stop first.",
    typeAnswer: 'Click here to type your answer.',
    tapYes: 'Tap Yes to confirm.',
    usingIt: "You're using your PC, so I'm waiting. I'll carry on when you stop.",
    carryOn: 'Carrying on.',
    noRoute: NO_ROUTE('your PC'),
    noRouteElse: 'I have no AI to use right now. Check Settings.',
  },
  android: {
    off: 'Using your phone is off. Turn on "Use my phone for me" in Settings.',
    consent: 'I will tap and type in your apps for you. I ask before deleting, paying, sending or changing settings, and before every tap in the banking and payment apps I know. You can stop me any time. Okay?',
    declined: "Okay, I won't.",
    freeWeak: "The free AI can't use your phone. Add your own key in Settings.",
    busy: "I'm busy with a job. Say stop first.",
    noAccess: "Buddy's Accessibility service must be on to use your phone. Open Settings to turn it on.",
    typeAnswer: 'Tap here to type your answer.',
    tapYes: 'Tap Yes to confirm.',
    noRoute: NO_ROUTE('your phone'),
    noRouteElse: 'I have no AI to use right now. Check Settings.',
  },
});

module.exports = { RUNNER_LINES };
