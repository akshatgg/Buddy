'use strict';

/**
 * The words the ports of "ask Instinct" are checked on, as data: inputs only. The answers are never written here; they are
 * what shared/instinct-parse.js and src/main/instinct-messages.js say (tools/sync-android-shared.js asks them and writes
 * android/.../instinct-cases.json, which the Kotlin port must answer the same way, character for character).
 *
 *   PARSE     [{ text, names }]  parseInstinct(text, names)
 *   MODE      [{ text, names }]  parseInstinctMode(text, names)
 *   UNDER_WAY [text]             looksUnderWay(text)
 *   SPOKEN    [text]             spokenReply(text)
 *   CLOSING   [text]             CLOSING.test(text.trim()) of src/main/instinct.js: a short thing from the phone that does not turn "working" on
 */

const MAX = 2000; // parseInstinct's longest text

// What must be a request to Instinct (the Mac's test/instinct-parse.test.js says what each one makes of the text)
const YES = [
  'ask instinct to book a table for 2 at 8',
  'Ask Instinct what the weather is in Goa',
  'tell instinct that I am running late',
  'tell instinct yes',
  'message Instinct: find me a flight to Delhi on Friday',
  'text instinct, cancel the booking',
  'please ask instinct to pay the electricity bill',
  'ask instinct to email Rahul at rahul@x.com',
  'Ask Instinct to book a table.',
  'Instinct, what is on my calendar today?',
  'hey instinct book a cab',
  'instinct se pucho kal ka weather kaisa hai',
  'instinct ko bolo ki main late hoon',
  'instinct ko bata do main late hoon',
  'kal ka weather instinct se pucho',
  'main late hoon, instinct ko bata do',
  'ask instinct',
  'can you ask instinct to book a table',
  'could you tell instinct I am late',
  'will you message instinct to call back',
  'would you text instinct to pay the bill',
  'please can you ping instinct to send the report',
  'can you please ask instinct to book a cab',
  'hi instinct, book a cab',
  'ok instinct, book a cab',
  'ok instinct: book a cab',
  'okay, instinct, book a cab',
  'hey instinct, book a cab',
  'ask instinct... book a table',
  'ask instinct…',
  'ask instinct… book a table',
  'can you tell instinct to book a cab',
  'ask instinct to',
  'tell instinct that',
  "tell instinct I'm going to my cousins'",
  'ask instinct "book a table"',
  "ask instinct 'book a table'",
  'ask instinct. book a table',
  'tell instinct I’m late',
  'ask instinct “book a table”',
  'ask instinct "book a table',
  'ask instinct book a table"',
  'ask instinct ""',
  'ask instinct to "',
  'ASK INSTINCT TO BOOK A TABLE',
  'Ask Instinct To Book A Table',
  'ask   instinct   to   book',
  'ask instinct, to, book a table',
  'ask instinct;book a table',
  'ask instinct-book a table',
  'ask instinct!!! now',
  'ping instinct to ask for the time',
  'msg instinct to reply',
  'text instinct that, to be fair, it works',
  'ask instinct to to do it',
  'ask instinct that that works',
  'ask instinct tomorrow',
  'ask instinct today at 5',
  'ask instinct thanks',
  'tell instinct to call me',
  'tell instinct, please call me',
  'tell instinct: I am here',
  'tell instinct   that   it is fine',
  'ask instinct to book a table\nfor two',
  'ask instinct\tto book',
  'ask instinct to é',
  'ask instinct to ñandú',
  'ask instinct to 3 tickets',
  'ask instinct to 😀 book',
  'ask instinct to \u00a0 book',
  'ask instinct\u3000to book',
  'ask instinct\ufeffto book',
  '\ufeffask instinct to book',
  '  ask instinct to book a table  ',
  'Ask Instinct to book a table$',
  'ask instinct to book $5',
  'ask instinct to book a table\n',
  'ask instinct\n',
  'ask instinct.\n',
  'ask instinct...\n',
  'ask instinct to book a table.\n\n',
  'instinct se pucho kal ka weather kaisa hai\n',
  'kal ka weather instinct se pucho\n',
  'kal ka weather instinct se pucho.',
  'kal ka weather instinct se pucho!',
  'kal ka weather instinct se pucho?  ',
  'kal ka weather instinct say pucho',
  'kal ka weather, instinct ko poocho',
  'kal ka weather instinct ko puchho',
  'kal ka weather instinct ko puchiye',
  'kal ka weather instinct ko puch lo',
  'kal ka weather instinct se pooch lo',
  'main late hoon instinct ko bol do',
  'main late hoon instinct ko message karo',
  'main late hoon instinct ko msg karo',
  'main late hoon instinct ko likho',
  'instinct se bolo late hoon main',
  'instinct se bolo ki late hoon main',
  'instinct se bolo, ki, late hoon main',
  'instinct ko batao ki main late hoon',
  'Instinct ko Batao Ki Main Late Hoon',
  'instinct. se pucho kal ka weather',
  'instinct... se pucho kal ka weather',
  'instinct… se pucho kal ka weather',
  'a instinct se pucho',
  'x y z instinct se pucho',
  '"kal ka weather" instinct se pucho',
  'instinct: book a cab',
  'instinct , book a cab',
  'Instinct,book a cab',
  'hello instinct, book a cab',
  'hi, instinct: book a cab',
  'hey, instinct, book a cab',
  'hey instinct... book a cab',
  'hey instinct',
  'hey instinct.',
  'hey instinct!',
  'hey    instinct   book a cab',
];

// What must not be (talk about Instinct, or for someone else, or not words for Instinct at all)
const NO = [
  'what is instinct',
  'tell me about instinct',
  'instinct is a great app',
  'my instinct says no',
  'go with your instinct',
  'ask rahul to call me',
  'open instinct',
  'instinctive answer please',
  'ask instinct.com about pricing',
  'can you open instinct',
  'can you tell me about instinct',
  '',
  'ok instinct says no',
  'Okay, instinct it is',
  'ok, instinct tells me to wait',
  'hello instinct is down again',
  'hi instinct how are you doing',
  'hello instinct book a cab',
  'can you tell instinct is slow today?',
  'could you tell instinct was wrong',
  'tell instinct seems off',
  "tell instinct isn't working",
  'tell instinct has gone quiet',
  'tell instinct says no',
  'tell instinct said so',
  'tell instinct looks fine',
  'tell instinct thinks so',
  "tell instinct wasn't there",
  'tell instinct had enough',
  'tell instinct’s wrong',
  'tell instinct was',
  'tell instinct is',
  'ask instinct...com pricing',
  'ask instinct.com',
  'ask instinctive',
  'ask instinct’s help',
  "ask instinct's help",
  'ask the instinct',
  'ask my instinct',
  'ask your instinct to help',
  'ask instincts',
  'instinct',
  'instinct.',
  'instinct is',
  'instinct se',
  'instinct se pucho',
  'instinct se kuch',
  'instinct ko',
  'se pucho',
  'pucho instinct se',
  'instinct, ',
  'ask',
  'ask someone',
  'tell',
  'please',
  'please can you',
  'can you',
  'hi',
  'hey instinctive',
  'hey instinct.com',
  'hi instinct',
  'hello instinct',
  'ok instinct',
  'okay instinct',
  'ok instinct book a cab',
  'asking instinct to book',
  'ask  \n',
  '   ',
  '\n',
  'ask instinct.\u0085book',
  'ask instinct.\u0085',
  'ask instinct\u0085book',
  'ask instinct to book a table\u0085',
  'kal ka weather instinct se pucho\u0085',
  'kal\u0085ka weather instinct se pucho',
  'kal ka weather\u2028instinct se pucho',
  'kal\nka weather instinct se pucho',
  'kal\rka weather instinct se pucho',
  'hello there instinct ko',
  '\u017fk instinct',
  'ask ınstinct to book',
  'ask İnstinct to book',
  'ask instinct\u200bto book',
  'ask instınct to book',
];

const BAD_INPUT = [null]; // the other kinds (numbers, objects) are the Mac test's; the phone's parser takes text or nothing

// Names: what the buddy is called ("Hey Buddy, ..." and the buddy's own name in front)
const NAMED = [
  ['Buddy, can you ask Instinct to book a cab', ['Aarav']],
  ['Hey Buddy, ask Instinct to order milk', ['Aarav']],
  ['Aarav, tell Instinct yes please', ['Aarav']],
  ['ok aarav ask instinct to call mom', ['Aarav']],
  ['hey aarav, ask instinct to call mom', ['Aarav']],
  ['hi aarav ask instinct to call mom', ['Aarav']],
  ['hello Aarav: ask instinct to call mom', ['Aarav']],
  ['okay Aarav, ask instinct to call mom', ['Aarav']],
  ['Aarav ask instinct to call mom', ['aarav']],
  ['AARAV, ask instinct to call mom', ['Aarav']],
  ['aarav, ask instinct to call mom', []],
  ['Aarav, ask instinct to call mom', ['Rahul']],
  ['Aaravx, ask instinct to call mom', ['Aarav']],
  ['Aarav', ['Aarav']],
  ['Aarav, ask instinct', ['Aarav']],
  ['Aarav, instinct se pucho kal ka weather', ['Aarav']],
  ['Aarav, kal ka weather instinct se pucho', ['Aarav']],
  ['hey buddy, aarav, ask instinct to call mom', ['Aarav']],
  ['Aarav, buddy, ask instinct to call mom', ['Aarav']],
  ['Buddy, Aarav, ask instinct to call mom', ['Aarav']],
  ['Max Power, ask instinct to book', ['Max', 'Max Power']],
  ['Max Power, ask instinct to book', ['Max Power', 'Max']],
  ['Max, ask instinct to book', ['Max Power', 'Max']],
  ['Max Power ask instinct to book', ['Max', 'Max Power']],
  ['max   power, ask instinct to book', ['Max Power']],
  ['Hey Dr. Who, ask instinct to book', ['Dr. Who']],
  ['Dr. Who, ask instinct to book', ['Dr. Who']],
  ['DrXWho, ask instinct to book', ['Dr. Who']],
  ['C++, ask instinct to book', ['C++']],
  ['(Bob), ask instinct to book', ['(Bob)']],
  ['a|b, ask instinct to book', ['a|b']],
  ['[x] ask instinct to book', ['[x]']],
  ['back\\slash, ask instinct to book', ['back\\slash']],
  ['^Bob, ask instinct to book', ['^Bob']],
  ['Bob$, ask instinct to book', ['Bob$']],
  ['ZOË, ask instinct to x', ['Zoë']],
  ['zoë, ask instinct to x', ['Zoë']],
  ['Zoë, ask instinct to x', ['ZOË']],
  ['hey ÉLODIE ask instinct to x', ['élodie']],
  ['Ünal, ask instinct to x', ['ünal']],
  ['ÜNAL, ask instinct to x', ['Ünal']],
  ['Straße, ask instinct to x', ['STRASSE']],
  ['STRASSE, ask instinct to x', ['Straße']],
  ['ΣΑΣ, ask instinct to x', ['σας']],
  ['σας, ask instinct to x', ['ΣΑΣ']],
  ['Ισα, ask instinct to x', ['ΙΣΑ']],
  ['\u212aim, ask instinct to x', ['Kim']],
  ['Kim, ask instinct to x', ['\u212aim']],
  ['kim, ask instinct to x', ['\u212aim']],
  ['\u017fam, ask instinct to x', ['Sam']],
  ['Sam, ask instinct to x', ['\u017fam']],
  ['SAM, ask instinct to x', ['\u017fam']],
  ['ı, ask instinct to x', ['I']],
  ['I, ask instinct to x', ['ı']],
  ['i, ask instinct to x', ['İ']],
  ['İ, ask instinct to x', ['i']],
  ['😀, ask instinct to x', ['😀']],
  ['Ali😀, ask instinct to x', ['Ali😀']],
  ['  Aarav  ,  ask instinct to call mom', ['  Aarav  ']],
  ['Aarav, ask instinct to call mom', ['', '  ', 'Aarav']],
  ['Aarav, ask instinct to call mom', ['Aarav', 'Aarav', ' Aarav ']],
  ['-Aarav, ask instinct to call mom', ['Aarav']],
  [',Aarav, ask instinct to call mom', ['Aarav']],
  ['hey, Aarav, ask instinct to call mom', ['Aarav']],
  ['hey - Aarav - ask instinct to call mom', ['Aarav']],
  ['hey hey Aarav ask instinct to call mom', ['Aarav']],
  ['hey', ['hey']],
  ['hey hey, ask instinct to call mom', ['hey']],
  ['ok ok, ask instinct to call mom', ['ok']],
  ['okay okay ask instinct to call mom', ['okay']],
  ['okay, ask instinct to call mom', ['ok']],
  ['ok ay, ask instinct to call mom', ['ay']],
  ['hi hi hi ask instinct to call mom', ['hi']],
  ['Instinct, ask instinct to call mom', ['Instinct']],
  ['Instinct ask instinct to call mom', ['Instinct']],
  ['instinct, book a cab', ['instinct']],
  ['hey instinct, book a cab', ['Instinct']],
  ['ask instinct to book a table', ['ask']],
  ['ask instinct to book a table', ['ask instinct']],
  ['ask instinct to book a table', ['ask instinct to']],
  ['Aarav, instinct, book a cab', ['Aarav']],
  ['aarav', ['Aarav']],
  ['aarav.', ['Aarav']],
  ['aarav ', ['Aarav']],
  ['Aarav\u00a0ask instinct to x', ['Aarav']],
  ['Aarav\ufeffask instinct to x', ['Aarav']],
  ['Aarav\u0085ask instinct to x', ['Aarav']],
  ['Aarav.\u0085ask instinct to x', ['Aarav']],
  ['Aarav\nask instinct to x', ['Aarav']],
  ['Aarav\r\nask instinct to x', ['Aarav']],
  ['Buddy ask instinct to x', ['Aarav']],
  ['BUDDY, ASK INSTINCT TO X', ['Aarav']],
  ['Buddies, ask instinct to x', ['Aarav']],
  ['Buddy', []],
  ['Buddy,', []],
  ['hey Buddy', ['Aarav']],
  ['hello, buddy! can you tell instinct I am late?', ['Aarav']],
  ['Hey Aarav, please ask Instinct to order milk', ['Aarav']],
  ['Aarav, Hinglish: instinct se pucho kal ka weather', ['Aarav']],
  ['Aarav, kal ka weather, instinct ko bata do', ['Aarav']],
];

// Long texts, and ones that make a backtracking engine work: the answer for each is whatever the JavaScript says, and must come fast
const x = (n) => 'x'.repeat(n);
const LONG = [
  [`ask instinct ${x(MAX - 'ask instinct '.length)}`, []], // exactly MAX characters
  [`ask instinct ${x(MAX - 'ask instinct '.length + 1)}`, []], // MAX + 1: not a request
  [`ask instinct ${x(1900)}`, []],
  [`ask instinct ${x(MAX)}`, []],
  [`ask instinct to ${x(MAX - 'ask instinct to '.length)}`, []],
  [`ask instinct to ${x(MAX - 'ask instinct to '.length + 1)}`, []],
  [`${x(MAX)}`, []],
  [`${x(MAX + 1)}`, []],
  [`${'a, '.repeat(900)} instinct se pucho`, []],
  [`${'a, '.repeat(600)} instinct se pucho`, []], // 1800 characters
  [`${'a, '.repeat(660)}instinct se pucho`, []], // about 2000
  [`${'a '.repeat(990)}instinct se pucho`, []],
  [`ask instinct ${','.repeat(1500)} book`, []],
  [`ask instinct${' '.repeat(1900)}book`, []],
  [`ask${' '.repeat(1900)}instinct`, []],
  [`please${','.repeat(1900)}ask instinct`, []],
  [`ask instinct ${'... '.repeat(450)}book`, []],
  [`ask instinct ${'. '.repeat(900)}book`, []],
  [`kal ka weather ${',. '.repeat(600)}instinct se pucho`, []],
  [`${'instinct '.repeat(220)}se pucho`, []],
  [`${'instinct, '.repeat(190)}book`, []],
  [`ask instinct "${x(1900)}"`, []],
  [`ask instinct ${'"'.repeat(1900)}`, []],
  [`ask instinct ${'"a'.repeat(900)}"`, []],
  [`Aarav, ask instinct ${x(1900)}`, ['Aarav']],
  [`${' '.repeat(900)}ask instinct to book${' '.repeat(900)}`, []],
  [`${'é'.repeat(MAX)}`, []],
  [`ask instinct ${'😀'.repeat(995)}`, []], // 2 UTF-16 units each: 1990 + 13 > 2000
  [`ask instinct ${'😀'.repeat(990)}`, []], // 1980 + 13: under
  [`ask instinct to ${'a. '.repeat(600)}`, []],
];

const PARSE = (() => {
  const rows = [];
  const seen = new Set();
  const add = (text, names = []) => {
    const key = JSON.stringify([text, names]);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ text, names });
  };
  for (const t of YES) add(t);
  for (const t of NO) add(t);
  for (const t of BAD_INPUT) add(t);
  for (const [t, names] of NAMED) add(t, names);
  for (const [t, names] of LONG) add(t, names);
  // The same words, with a name in front, and a greeting
  for (const t of YES.slice(0, 40)) add(`Aarav, ${t}`, ['Aarav']);
  for (const t of YES.slice(0, 40)) add(`hey buddy ${t}`);
  return rows;
})();

// Instinct mode: the whole message is the words
const MODE_YES = [
  'instinct mode', 'Instinct mode on', 'turn on instinct mode', 'start instinct mode', 'talk to instinct', 'instinct se baat karo',
  'instinct se baat kro', 'Instinct mode.', 'please turn on instinct mode', 'hey buddy, instinct mode', 'Buddy, talk to Instinct!',
  '  instinct   mode  on  ', 'INSTINCT MODE ON', 'Instinct Mode On!', 'instinct mode on please', 'instinct mode on, please.',
  'please instinct mode', 'Please, instinct mode', 'please instinct mode please', 'instinct mode on…', 'instinct mode on ...',
  'instinct mode on?!', 'talk to instinct.', 'Talk to Instinct, please', 'instinct se baat karo!', 'instinct se baat kro.',
  'instinct\tmode', 'instinct\nmode', 'instinct\u00a0mode', 'instinct\u3000mode on', 'start   instinct   mode',
  'hello buddy instinct mode', 'ok buddy, talk to instinct', 'okay, buddy: turn on instinct mode', 'Hey Buddy please talk to instinct',
];
const MODE_OFF_YES = [
  'instinct mode off', 'turn off instinct mode', 'stop instinct mode', 'exit instinct mode', 'leave instinct mode', 'back to buddy',
  'instinct mode band karo', 'instinct mode band kro', 'Back to Buddy.', 'please stop instinct mode', 'hey buddy, back to buddy',
  'INSTINCT MODE OFF', 'Back To Buddy!', 'back  to  buddy', 'back to buddy please', 'please back to buddy', 'instinct mode off.',
  'instinct mode off…', 'turn off instinct mode, please', 'exit instinct mode?', 'back\tto\nbuddy', 'back to\u00a0buddy',
  'hey buddy, instinct mode band karo', 'Buddy, leave instinct mode!',
];
const MODE_NO = [
  'what is instinct mode', 'instinct mode is cool', 'how do I turn on instinct mode', 'instinct mode off please do it later at 5',
  'turn on instinct mode and book a table', 'back to buddy tomorrow', 'talk to instinct about my flight', 'ask instinct mode',
  'instinct', 'mode', 'back to', '', '   ', 'open youtube', 'instinct se baat karo kal', 'instinct mode on off', 'instinct mode please on',
  'instinct modes', 'instinct  moded', 'turn on the instinct mode', 'turn on instinct mode now', 'back to Buddy now', 'back to the buddy',
  'back to buddys', 'back to', 'back to ', 'back to .', 'go back to buddy', 'Instinct mode?!?! really', 'instinct mode,on',
  'talk to instinct.com', 'talk to  instinct about', 'instinct se baat', 'instinct se baat karo.com', 'turn off instinct',
  'stop instinct', 'instinct off', 'instinct mode of', 'instinct\u0085mode', 'instinct mode\u0085', 'instinct mode off\u0085',
  'back to buddy\u0085', 'back\u0085to buddy', 'please\u0085instinct mode', 'pleaseinstinct mode',
  'please please instinct mode', 'back to buddy please please',
];
const MODE_NAMED = [
  ['back to Aarav', ['Aarav']], ['hey Aarav, instinct mode', ['Aarav']], ['back to Aarav', []], ['back to aarav', ['Aarav']],
  ['Back To AARAV.', ['Aarav']], ['back to Max Power', ['Max Power']], ['back to  max   power', ['Max Power']], ['back to Max', ['Max Power']],
  ['back to Max', ['Max Power', 'Max']], ['Aarav, back to Aarav', ['Aarav']], ['Aarav, instinct mode on', ['Aarav']],
  ['Aarav instinct mode', ['Aarav']], ['Aarav, instinct mode off', ['Aarav']], ['hey Aarav, back to buddy', ['Aarav']],
  ['back to Zoë', ['Zoë']], ['BACK TO ZOË', ['zoë']], ['back to zoë please', ['ZOË']], ['back to Straße', ['STRASSE']],
  ['back to \u212aim', ['Kim']], ['back to kim', ['\u212aim']], ['back to İ', ['i']], ['back to i', ['İ']],
  ['back to  Aarav ', [' Aarav ']], ['back to', ['']], ['back to ', [' ']], ['back to (x)', ['(x)']], ['back to a|b', ['a|b']],
  ['back to a.b', ['a.b']], ['back to a b', ['a  b']], ['back to a\tb', ['a b']], ['back to Aarav\u0085', ['Aarav']],
  ['back to Aarav!', ['Aarav']], ['back to Aarav, please', ['Aarav']], ['please back to Aarav', ['Aarav']],
  ['instinct mode', ['instinct']], ['instinct mode', ['Instinct mode']], ['mode', ['instinct']], ['Instinct, mode', ['Instinct']],
  ['Buddy, back to Aarav', ['Aarav']], ['back to buddy', ['Aarav']], ['back to Buddy', ['Buddy']], ['Aarav, back to buddy', ['Aarav']],
];
const MODE = (() => {
  const rows = [];
  const seen = new Set();
  const add = (text, names = []) => {
    const key = JSON.stringify([text, names]);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ text, names });
  };
  for (const t of [...MODE_YES, ...MODE_OFF_YES, ...MODE_NO]) add(t);
  for (const t of BAD_INPUT) add(t);
  for (const [t, names] of MODE_NAMED) add(t, names);
  // The same words with "Hey Buddy," in front (and the buddy's own name)
  for (const t of [...MODE_YES, ...MODE_OFF_YES].slice(0, 30)) { add(`Hey Buddy, ${t}`); add(`hey Aarav, ${t}`, ['Aarav']); }
  for (const t of MODE_NO.slice(0, 30)) { add(`Hey Buddy, ${t}`); add(`Aarav, ${t}`, ['Aarav']); }
  add(`instinct mode${' '.repeat(2500)}`);
  add(`instinct mode${' '.repeat(1900)}`);
  add(`please${' '.repeat(1900)}instinct mode`);
  add(`instinct mode on${'.'.repeat(1900)}`);
  add(`instinct mode on${' .'.repeat(900)}`);
  add(`instinct mode${','.repeat(1900)}please`);
  add(x(MAX));
  add(x(MAX + 1));
  add(`${'instinct mode '.repeat(150)}`);
  return rows;
})();

// Instinct's first words of work in progress, and answers
const UNDER_WAY = [
  "On it. I'll pull the founder emails…", 'Drafting one email per company now…', 'Let me check.', 'on it', 'Working on it!',
  'Got it', 'Sure thing, one sec', 'Give me a minute', 'One moment', "I'll look into that", 'I will check', "I'm checking your calendar",
  'Looking at your inbox', 'Checking now', 'Hang on', 'Hold on a sec', 'Pulling the numbers', 'Searching your drive', 'Finding flights',
  'Booking it now',
  'Delhi is 12 degrees right now with fog.', '17 drafts are sitting in your Gmail', '6:06 on Tuesday morning.',
  'Sure, here it is: https://x.example', 'Done. I booked it.', 'Your on it list is empty', 'Letter sent', 'Online now', '', '   ',
  // ten more
  '  LET ME CHECK', 'The weather: let me know', "I’ll check", 'I’ll', 'Ill be there', 'Illness is going around', "i'll\u00a0do it",
  "I'll_do it", "I'llx", 'I willing', 'I will.', "I'm looking into it", "I'm booking it", "I'm getting that", "I'm done", "I'm on", "I'm onboard",
  'One minute', 'One minutes', 'One min', 'One secs', 'one sec!', 'Hold', 'Hang', 'Working', 'Workings', 'Searching', 'looking',
  'Lookingly', 'checking', 'Checkout', 'Got', 'Got it!', 'Gotcha', 'On', 'Onit', 'On itself', 'Sure', 'Sure thing!', 'Surething',
  'Give', 'Give me', 'Give me the report', 'Let', 'Letme', 'Let me', 'Drafting', 'Drafted', 'Pulling', 'Pull it', 'Finding', 'Find it',
  'Booking', 'Booked', '\n\nOn it', '\u00a0On it', '\ufeffOn it', '\u2028On it', '\u0085On it', 'Ünder way', '\u017fure thing', 'ON IT', 'Working On It',
  '😀 On it', '"On it"', '- On it', "I'm\u00a0on it", "I'm  on it", "I'ma go",
  // the Mac's final rules: result words after a progress word, completion after "got it", "let me know", the 160-character cap
  'Got it — booked a table for 2 at 8.', 'Let me know if you want the 8pm slot instead.', 'Booking confirmed for Friday 8pm.',
  'Looking good: your flight is on time.', 'Sure thing! Here is the summary…', 'Working hours tomorrow are…', 'On iteration 3…',
  `On it${' x'.repeat(78)}`, `On it${' x'.repeat(77)}`, `On it${' x'.repeat(77)}y`, 'On it.', "On it. I'll pull the founder emails for those companies",
  'Drafting one email per company now, in your personal Gmail', 'Let me check.', 'Looking into it now', 'Give me a minute',
  'I’m on it', 'I’ll check now', 'Got it, booked.', 'Sure thing, done', 'On it, will be ready soon', 'Checking complete',
  'Drafting\u00a0done', 'Working\u2003hours', 'Looking great', "I'm checking it now", 'I’m booking it',
];

// Instinct's answers as Buddy says them
const longWords = (n) => {
  const words = [];
  let s = '';
  for (let i = 0; s.length < n; i++) { words.push(`word${i}`); s = words.join(' '); }
  return s;
};
const sentence = 'This is a sentence of about forty chars. ';
const SPOKEN = [
  'Booked! See https://opentable.com/r/123 for details.',
  '**Done** —  table   for 2',
  'Booked: table #5, see snake_case and `code`',
  'see https://x.example/f.',
  '(see https://x.example/f)',
  'https://en.wikipedia.org/wiki/Foo_(bar) is it',
  'Try https://en.wikipedia.org/wiki/Foo_(bar).',
  '(a page, https://en.wikipedia.org/wiki/Foo_(bar)).',
  'Really, https://x.example/a?!',
  'Open HTTPS://X.EXAMPLE now',
  'Open (https://x.example/f), or https://y.example/a.html! Then https://z.example?q=1, done?',
  'see "https://x.example/a".',
  '<https://x.example/a>',
  "it's 'https://x.example/a'!",
  '[the page](https://x.example/a)',
  '[https://x.example/a]',
  'https://x.example/a[1] is it',
  'see https://x.example/a">',
  'see https://x.example/a)))',
  'see (https://x.example/a))',
  'see https://x.example/a(b(c))).',
  'see https://x.example/a(b(c)))).',
  'see ((https://x.example/a))',
  'see [(https://x.example/a)]',
  'see https://x.example/a].',
  'see https://x.example/a]]',
  'see https://x.example/[a][b]]',
  'see https://x.example/a.,!?)]"\'>',
  'see https://x.example/a.,!?)]"\'>.',
  'see https://x.example/a...',
  'see https://x.example/',
  'see https://',
  'see http://',
  'see http://a',
  'see https:/x.example',
  'see httpss://x.example',
  'see xhttps://x.example',
  'see _https://x.example',
  'see 1https://x.example',
  'see-https://x.example now',
  'see\u00a0https://x.example\u00a0now',
  'see https://x.example\u3000now',
  'see https://x.example\u0085now',
  'see https://x.example\nnow',
  'a https://a.example b https://b.example c',
  'https://a.example https://b.example',
  'https://a.example,https://b.example',
  'https://a.example\nhttps://b.example',
  'link: https://x.example/é?q=ü',
  'link: https://x.example/😀)',
  '',
  '   ',
  '**',
  '*`*`*',
  'a * b ` c',
  'a ** b ``` c',
  '***bold*** and `code` and *it*',
  'multiple   spaces\n\nand\tlines\r\nhere',
  '\u00a0\u3000 nbsp and ideographic \ufeff',
  'ends with space ',
  ' starts with space',
  'Short answer.',
  'Naïve café 😀 résumé',
  // the 400 cut
  x(399),
  x(400),
  x(401),
  `${'ab '.repeat(133)}c`, // 400 characters, spaces
  `${'ab '.repeat(133)}cd`, // 401
  'word '.repeat(80).trim(), // 399
  'word '.repeat(80), // trimmed to 399
  'word '.repeat(81).trim(), // 404
  longWords(1200),
  `${sentence.repeat(15)}`,
  `${sentence.repeat(9)}${x(500)}`,
  `${x(500)}`,
  `${x(1200)}`,
  `${x(399)} ${x(10)}`,
  `${x(150)}. ${x(300)}`, // a sentence end after 100
  `${x(100)}. ${x(300)}`, // a sentence end at 100: not past it
  `${x(99)}. ${x(300)}`,
  `${x(101)}. ${x(300)}`,
  `${x(102)}? ${x(300)}`,
  `${x(150)}! ${x(300)}`,
  `${x(120)}. ${x(100)} ${x(40)}? ${x(100)}  ${x(300)}`,
  `${x(120)}. ${x(100)}! ${x(40)}? ${x(300)}`,
  `${x(120)}? ${x(100)}. ${x(40)}! ${x(300)}`,
  `${x(150)}.${x(300)}`, // no space after the dot
  `${x(150)}. ${x(247)}`, // 400 exactly with a mid sentence end
  `${x(150)}.  ${x(300)}`,
  `${x(398)}. `,
  `${x(397)}. ${x(10)}`,
  `${x(396)}. ${x(10)}`,
  `${'See https://x.example/a/very/long/link/ok '.repeat(20)}`,
  `${'Point one is here. '.repeat(30)}https://x.example/z`,
  `${'a '.repeat(250)}`,
  `${'a. '.repeat(250)}`,
  `${'Yes! '.repeat(100)}`,
  `${'Why? '.repeat(100)}`,
  `${sentence.repeat(14)}https://x.example/${x(100)} ${sentence.repeat(3)}`,
  `${'é'.repeat(500)}`,
  `${'é '.repeat(300)}`,
  `${'😀 '.repeat(250)}`,
  `${'*'.repeat(500)}text`,
  `${'`'.repeat(500)} ${sentence.repeat(10)}`,
  `${'https://x.example/a '.repeat(30)}`,
];

// A short thing sent from the phone that closes a conversation (Instinct has nothing to work on after it), and near misses
const CLOSING = [
  'thanks', 'Thanks!', 'thank you', 'Thank you.', 'thx', 'ok', 'OK', 'okay', 'Okay!!', 'k', 'great', 'cool', 'nice', 'perfect', 'got it', 'Got it.',
  'yes', 'no', 'yep', 'nope', 'thanks . !', 'ok\u00a0', '  thanks  ', 'thanks\n', 'ok.\u3000', 'Perfect!!!',
  'thanks a lot', 'ok book it', 'no thanks', 'yes please', 'okay then', 'k8s', 'nope!!x', 'got it, booked', 'cool!?', 'thank', 'thanks…', '', ' ', '!',
  'Ok.\u0085', 'ok\u200b',
];

module.exports = { PARSE, MODE, UNDER_WAY, SPOKEN, CLOSING, MAX };
