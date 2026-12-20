// Made by tools/sync-web-app.js from shared/quick-parse.js. Do not edit: run `npm run sync:web-app`.
import * as dep0 from './keys.js';
const module = { exports: {} };
const require = (name) => ({ './keys': dep0 })[name];
(function () {
'use strict';

/**
 * The instant commands' parser: what "open instagram", "play kesariya on youtube", "volume 40", "scroll down" or the
 * Hinglish "instagram kholo" mean, as a plain command ({ kind: 'open', target }, { kind: 'search', ... }, ...), or null
 * when the words are a request for the AI. It only reads text: running a command (opening an app, pressing a key) is the
 * platform's own (src/main/quick.js on the Mac and Windows). So this stays free of Electron, Node and the DOM, and the
 * iPhone web app runs it as it is (tools/sync-web-app.js); the Android app has a Kotlin port, checked against the cases in
 * shared/quick-cases.js (tools/sync-android-shared.js writes them to quick-cases.json).
 */

const { KEY_NAMES, KEY_MODIFIERS } = require('./keys');

const SITES = {
  instagram: { name: 'Instagram', url: 'https://www.instagram.com' },
  insta: { name: 'Instagram', url: 'https://www.instagram.com' },
  ig: { name: 'Instagram', url: 'https://www.instagram.com' },
  youtube: { name: 'YouTube', url: 'https://www.youtube.com' },
  yt: { name: 'YouTube', url: 'https://www.youtube.com' },
  'youtube music': { name: 'YouTube Music', url: 'https://music.youtube.com' },
  gmail: { name: 'Gmail', url: 'https://mail.google.com' },
  google: { name: 'Google', url: 'https://www.google.com' },
  'google maps': { name: 'Google Maps', url: 'https://maps.google.com' },
  'google drive': { name: 'Google Drive', url: 'https://drive.google.com' },
  drive: { name: 'Google Drive', url: 'https://drive.google.com' },
  'google docs': { name: 'Google Docs', url: 'https://docs.google.com' },
  docs: { name: 'Google Docs', url: 'https://docs.google.com' },
  'google sheets': { name: 'Google Sheets', url: 'https://sheets.google.com' },
  sheets: { name: 'Google Sheets', url: 'https://sheets.google.com' },
  facebook: { name: 'Facebook', url: 'https://www.facebook.com' },
  fb: { name: 'Facebook', url: 'https://www.facebook.com' },
  twitter: { name: 'X', url: 'https://x.com' },
  x: { name: 'X', url: 'https://x.com' },
  linkedin: { name: 'LinkedIn', url: 'https://www.linkedin.com' },
  netflix: { name: 'Netflix', url: 'https://www.netflix.com' },
  amazon: { name: 'Amazon', url: 'https://www.amazon.in' },
  flipkart: { name: 'Flipkart', url: 'https://www.flipkart.com' },
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com', app: 'ChatGPT' },
  'chat gpt': { name: 'ChatGPT', url: 'https://chatgpt.com', app: 'ChatGPT' },
  claude: { name: 'Claude', url: 'https://claude.ai', app: 'Claude' },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com' },
  github: { name: 'GitHub', url: 'https://github.com' },
  reddit: { name: 'Reddit', url: 'https://www.reddit.com' },
  wikipedia: { name: 'Wikipedia', url: 'https://www.wikipedia.org' },
  pinterest: { name: 'Pinterest', url: 'https://www.pinterest.com' },
  hotstar: { name: 'Hotstar', url: 'https://www.hotstar.com' },
  jiohotstar: { name: 'Hotstar', url: 'https://www.hotstar.com' },
  'prime video': { name: 'Prime Video', url: 'https://www.primevideo.com' },
  'amazon prime': { name: 'Prime Video', url: 'https://www.primevideo.com' },
  zomato: { name: 'Zomato', url: 'https://www.zomato.com' },
  swiggy: { name: 'Swiggy', url: 'https://www.swiggy.com' },
  irctc: { name: 'IRCTC', url: 'https://www.irctc.co.in' },
  canva: { name: 'Canva', url: 'https://www.canva.com' },
  whatsapp: { name: 'WhatsApp', url: 'https://web.whatsapp.com', app: 'WhatsApp' },
  spotify: { name: 'Spotify', url: 'https://open.spotify.com', app: 'Spotify' },
  telegram: { name: 'Telegram', url: 'https://web.telegram.org', app: 'Telegram' },
  discord: { name: 'Discord', url: 'https://discord.com/app', app: 'Discord' },
  slack: { name: 'Slack', url: 'https://app.slack.com', app: 'Slack' },
  notion: { name: 'Notion', url: 'https://www.notion.so', app: 'Notion' },
  figma: { name: 'Figma', url: 'https://www.figma.com', app: 'Figma' },
  outlook: { name: 'Outlook', url: 'https://outlook.live.com', app: 'Microsoft Outlook' },
};

const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/;
const LEAD_POLITE = /^(?:please|can you|could you|will you|just|pls|plz)(?:\s*,\s*|\s+)/;
const LEAD_POLITE_ANY_CASE = new RegExp(LEAD_POLITE.source, 'i');
const TRAIL_FILLER = /(?:\s*,\s*|\s+)(?:please|plz|for me|now|jaldi|yaar|na|abhi)$/;
const BAD_TARGETS = new Set([
  'this', 'it', 'that', 'window', 'tab', 'the window', 'everything', 'this tab', 'that tab', 'current tab', 'this window', 'that window',
  'current window', 'this page', 'that page', 'this app', 'that app',
]);
const CONNECTORS = new Set(['and', 'then', 'aur', 'phir', 'fir', 'to', 'with', 'for', 'in', 'on']);
const PERSONAL_WORDS = new Set([
  'my', 'mere', 'meri', 'mera', 'our', 'file', 'files', 'folder', 'folders', 'pdf', 'photo', 'photos',
  'mail', 'mails', 'email', 'emails', 'message', 'messages', 'chat', 'chats', 'desktop', 'downloads',
  'document', 'documents',
]);
const EMPTY_QUERY_RE = /^(?:karo|kar do|kardo|kro|kr do|do|please|pls|plz|(?:on|in)\s+google|google)(?:\s+(?:karo|kar do|kardo|kro|kr do|do|please|pls|plz|(?:on|in)\s+google|google))*$/;
const HINGLISH_LOC_WORDS = new Set(['pe', 'par', 'me', 'mein', 'ko']);
const QUIT_SUFFIX_RE = /^(.+?) (?:band karo|band kar do|bandh karo|close karo|quit karo)$/;
const OPEN_SUFFIX_RE = /^(.+?) (?:kholo|khol do|kholdo|khol|open karo|open kar do|open kardo|open kro|open kr do|chalu karo|start karo|chalao)$/;
const DEICTIC_QUERIES = new Set([
  'this', 'that', 'it', 'the', 'this song', 'that song', 'the song', 'this video', 'that video', 'the video',
  'ye', 'yeh', 'ye gaana', 'yeh gaana', 'is gaane ko',
]);
// Hinglish "play" verbs ("X chalao", "X ka gaana bajao", "X sunao"); the English one is a leading "play".
const HI_PLAY = 'chalao|chala do|chalado|bajao|baja do|bajado|lagao|laga do|lagado|sunao|suna do|sunado|play karo|play kar do|play kardo|play kro';
// A Google search is only for plain words to look up. These make it a question or a task for the AI: Hindi grammar at the
// front ("ka ceo kaun hai", "karna hai"), a question word, a word that points back ("isme", "this"), or a second ask.
const SEARCH_HI_START = new Set(['ka', 'ki', 'ke', 'se', 'kya', 'kaise', 'karna', 'karke', 'pe']);
const SEARCH_QUESTION_WORDS = new Set([
  'kya', 'kaise', 'kaisa', 'kaisi', 'kaun', 'kaunsa', 'kaunsi', 'kaunse', 'kahan', 'kaha', 'kidhar', 'kab', 'kyun', 'kyu',
  'what', 'how', 'who', 'why', 'where', 'when',
]);
const SEARCH_BACK_WORDS = new Set(['it', 'this', 'is', 'isme', 'iska', 'iski', 'iske', 'isko']);
const SEARCH_THEN_TASK_RE = /(?:^| )(?:and|aur|then|phir|fir)\s+(?:book|order|buy|send|call|message|text|email|mail|open|close|remind|add|set|play|pay|reserve|schedule|download|share|tell|show|find)(?: |$)/;
const HI_PLAY_RE = new RegExp(`^(?:${HI_PLAY})$`);
const isPlayVerb = (verb) => verb === 'play' || HI_PLAY_RE.test(verb);
const BROWSERS = {
  chrome: 'Google Chrome', 'google chrome': 'Google Chrome', safari: 'Safari', firefox: 'Firefox', 'mozilla firefox': 'Firefox',
  brave: 'Brave Browser', 'brave browser': 'Brave Browser', arc: 'Arc', edge: 'Microsoft Edge', 'microsoft edge': 'Microsoft Edge',
  opera: 'Opera', vivaldi: 'Vivaldi',
};
const BROWSER_ALT = Object.keys(BROWSERS).sort((a, b) => b.length - a.length).join('|');
const LOC_WORDS = new Set(['pe', 'par', 'me', 'mein']);
const PLAY_LOC_WORDS = new Set(['pe', 'par', 'mein']); // not "me": it is also English ("play call me maybe")
const GENERIC_MUSIC = new Set([
  'music', 'song', 'songs', 'gaana', 'gaane', 'gana', 'gane', 'video', 'videos', 'audio', 'track', 'tracks', 'something', 'anything',
]);
const PLAY_FIRST_REJECT = new Set([
  'this', 'that', 'it', 'them', 'these', 'those', 'my', 'mera', 'meri', 'mere', 'next', 'previous', 'another', 'a', 'an', 'some',
  'something', 'anything', 'kuch', 'koi', 'pehla', 'doosra', 'agla', 'pichla', 'ye', 'yeh', 'wo', 'woh', 'is', 'us', 'iss', 'uss', 'isko', 'usko',
]);
const QUESTION_WORDS = new Set(['kaise', 'kaisa', 'kya', 'kitna', 'kitni', 'kab', 'kyun', 'kyu', 'kaun', 'kahan']);
// What is never a song in any phrasing, and what is not one when said in Hinglish with no word for music ("alarm lagao").
const NOT_PLAY_WORDS = new Set([
  'alarm', 'timer', 'reminder', 'reminders', 'dnd', 'notification', 'notifications', 'joke', 'jokes', 'news', 'calendar', 'mausam', 'naam',
]);
const NOT_PLAY_WORDS_HINGLISH = new Set(['call', 'phone', 'focus', 'weather', 'plan']);
// Bare "X chalao" plays X only when X is not one of these (a device, a chore, a dev thing: "wifi chalao", "build chalao").
const NOT_A_SONG_WORDS = new Set([
  'gaadi', 'car', 'bike', 'scooter', 'fan', 'ac', 'light', 'lights', 'tv', 'television', 'wifi', 'bluetooth', 'hotspot', 'internet', 'vpn',
  'kaam', 'dimag', 'dimaag', 'test', 'tests', 'npm', 'build', 'server', 'servers', 'meeting', 'presentation', 'machine', 'engine', 'heater',
  'geyser', 'cooler', 'laptop', 'computer', 'pc', 'mac', 'camera', 'torch', 'flashlight', 'printer', 'projector', 'game', 'games', 'script',
  'code', 'app', 'program', 'project', 'deploy', 'backup', 'class', 'call', 'phone', 'video', 'screen', 'share', 'sharing', 'mic', 'speaker',
  'timer', 'alarm', 'reminder', 'store', 'shop', 'dukaan', 'business', 'kaaam', 'padhai', 'office', 'zoom', 'meet', 'teams',
]);
// Not songs: a role to play, a game or playing along ("play antakshari with me").
const PLAY_ROLE_RE = /(?:^| )(?:role|advocate|along)(?: |$)|(?:^| )with me$/;
const PLAY_GAME_RE = /^(?:(?:the|a) )?(?:antakshari|antakshri|chess|games?|tic[ -]tac[ -]toe|(?:20|twenty) questions)(?: |$)/;
const SPOKEN_ASK_VERB_RE = /^(?:bajao|baja do|bajado|lagao|laga do|lagado|sunao|suna do|sunado)$/;
const CHALAO_VERB_RE = /^(?:chalao|chala do|chalado)$/;
const ENGLISH_PLAY_NOT_FIRST = new Set(['store', 'pause', 'again', 'back', 'with', 'chess', 'game', 'games', 'cricket']);
const PLAY_TASK_RE = /(?:^| )(?:send|share|forward|bhej|bhejo|bhejna|whatsapp|email|mail|download|upload|remind|schedule|record|reply|save|sent|bheja|bheji)(?: |$)/;
const PLAY_SEQUENCE_RE = /(?:^| )(?:then|phir|fir|baad me|uske baad|after that)(?: |$)|[,&]/;
const PLAY_THEN_TASK_RE = /(?:^| )(?:and|aur)\s+(?:open|close|quit|call|set|turn|search|google|tell|volume|pause|stop|message|ping|remind|add|write|type|click|press|scroll|go|show|find)(?: |$)/;
const PLAY_I_SENT_RE = /(?:^| )(?:i|you|he|she|we|they|maine|usne|tumne) (?:sent|got|received|made|saved|downloaded|recorded|shared|bheja|bheji|diya|di)(?: |$)/;
const NON_MUSIC_WORDS = new Set(['episode', 'episodes', 'season', 'seasons', 'series', 'podcast', 'recording', 'voicenote', 'attachment', 'message', 'messages', 'file', 'files']);
const MUSICY_WORDS = new Set(['song', 'songs', 'gaane', 'gaana', 'music', 'album', 'albums', 'soundtrack', 'ost', 'theme', 'mashup', 'playlist']);
const HI_MUSIC_NOUNS = new Set(['gaane', 'gaana', 'gana', 'gane', 'gaano']);
const KEEP_MUSIC_WORDS = new Set(['songs', 'song', 'album', 'albums', 'playlist', 'mashup', 'hits', 'hit', 'tracks', 'track', 'video', 'videos', 'music', 'best', 'top', 'latest', 'new', 'old', 'sad', 'romantic', 'superhit', 'popular']);
const HI_ADJ = { naye: 'new', naya: 'new', purane: 'old', purana: 'old', acche: 'best', achhe: 'best' };
const MUSIC_TAIL_RE = /^(.+?) (?:ke|ka|ki) ((?:\S+ ){0,2}\S+)$/;
const MULTI_SPLIT_RE = /(?:\s*,\s*(?:and then|then|and|aur|phir|fir)\s+|\s+(?:and then|then|and|aur|phir|fir)\s+|,\s+)/;

function normalize(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?,]+$/, '')
    .trim();
}

const collapseDots = (text) => text.replace(/\s+dot\s+/g, '.').replace(/\s*\.\s*/g, '.');
const clampVolume = (n) => Math.max(0, Math.min(100, Math.round(Number(n))));

function siteFor(name) {
  const plain = normalize(name);
  if (!plain) return null;
  const dotted = collapseDots(plain);
  const key = dotted.replace(/\.com$/, '');
  if (Object.hasOwn(SITES, plain)) return SITES[plain];
  if (Object.hasOwn(SITES, key)) return SITES[key];
  if (DOMAIN_RE.test(dotted)) return { name: dotted, url: `https://${dotted}` };
  return null;
}

function searchUrl(where, query) {
  const q = encodeURIComponent(query);
  if (where === 'youtube') return `https://www.youtube.com/results?search_query=${q}`;
  if (where === 'spotify') return `https://open.spotify.com/search/${q}`;
  return `https://www.google.com/search?q=${q}`;
}

function stripWake(s, names) {
  const list = [...new Set([...(Array.isArray(names) ? names : [names]), 'buddy'].map(normalize).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  for (const name of list) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The speech writer puts commas and full stops where the person only paused: "Hey, Max. Volume down." A full stop
    // counts only before a space or the end, so "github.com" is left alone.
    const sep = '(?:[\\s,!?:;-]|\\.(?=\\s|$))+';
    const re = new RegExp(`^(?:(?:hey|hi|hello|ok|okay)${sep})?${escaped}(?:${sep}|$)`, 'i');
    if (re.test(s)) return s.replace(re, '').trim();
  }
  return s.replace(misheardName(s, list), '').trim();
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/**
 * The speech writer's spellings of "Hey Max" ("Emax,", "B-Mex,", "Heymax.", "Hey Macs,"): the start of `s` (one or two words,
 * letters only, joined) when a comma, full stop, "!" or "?" follows it and it is within two edits of "hey" + the name, the
 * name or "buddy" (one edit when it has only three letters: "Mom," is not "Max,"). Never without the mark ("Make a note").
 * A RegExp that matches that start and what follows it, or one that matches nothing.
 */
function misheardName(s, names) {
  const nothing = /(?!)/;
  const head = /^(?:(?:hey|hi|hello|ok|okay)[\s,.!?]+)?([a-z]+(?:[-\s]+[a-z]+)?)\s*[,.!?]+(?:\s+|$)/.exec(s);
  if (!head) return nothing;
  const heard = head[1].replace(/[^a-z]/g, '');
  if (heard.length < 3) return nothing;
  const allowed = heard.length < 4 ? 1 : 2;
  const targets = names.flatMap((name) => { const plain = name.replace(/[^a-z]/g, ''); return plain ? [plain, `hey${plain}`] : []; });
  if (!targets.some((target) => editDistance(heard, target) <= allowed)) return nothing;
  return new RegExp(`^${head[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
}

function cleanTarget(raw) {
  return raw.trim()
    .replace(/^the(?:\s+|$)/, '')
    .replace(/\s+(?:app|application|website|site|(?:web )?browser)$/, '') // "open chrome browser" is Chrome
    .replace(/^(?:app|website|site)$/, '')
    .trim();
}

function validTarget(target) {
  if (!target || BAD_TARGETS.has(target)) return false;
  if (target.includes(',') || target.includes('&')) return false;
  if (DOMAIN_RE.test(collapseDots(target))) return true;
  const words = target.split(/\s+/);
  if (words.length > 4) return false;
  return !words.some((w) => CONNECTORS.has(w) || LOC_WORDS.has(w) || QUESTION_WORDS.has(w));
}

/** Whether the words are something to look up, not a question, not about "this", not a task with it. */
function searchQueryOk(query) {
  const words = query.split(/\s+/);
  if (SEARCH_HI_START.has(words[0]) || (words[0] === 'kar' && words[1] === 'ke')) return false;
  // "how to tie a tie" is a fine thing to look up; any other question word is a question for the AI.
  const rest = words[0] === 'how' && words[1] === 'to' ? words.slice(2) : words;
  if (rest.some((w) => SEARCH_QUESTION_WORDS.has(w) || SEARCH_BACK_WORDS.has(w))) return false;
  return !SEARCH_THEN_TASK_RE.test(query);
}

function validQuery(query, checkPersonal) {
  const q = query.trim();
  if (!q || EMPTY_QUERY_RE.test(q) || DEICTIC_QUERIES.has(q)) return false;
  const words = q.split(/\s+/);
  if (words.length > 12) return false;
  if (checkPersonal && words.some((w) => PERSONAL_WORDS.has(w))) return false;
  return true;
}

function targetResult(kind, raw) {
  const target = cleanTarget(raw);
  return validTarget(target) ? { kind, target } : null;
}

function cleanPhrase(text, names = []) {
  let s = stripWake(normalize(text), names);
  while (LEAD_POLITE.test(s)) s = s.replace(LEAD_POLITE, '').trim();
  while (TRAIL_FILLER.test(s)) s = s.replace(TRAIL_FILLER, '').trim();
  return s;
}

// "What time is it", "kitne baje hain", "what's the date", "aaj kaun sa din hai": answered from the clock, never by the AI.
// Anchored whole: "what time is it in Tokyo" or "what time does the meeting start" are for the AI.
const NOW_TAIL = '(?: (?:right|now|right now|today|abhi|please))?';
const NOW_PATTERNS = [
  ['time', new RegExp(`^(?:what(?:'s| is|s)? (?:the )?(?:current )?time(?: is it)?|what time is it|tell me the (?:current )?time|(?:the )?current time|(?:abhi )?(?:ka )?time (?:kya (?:hua|ho raha) hai|kya hua|kya hai|kitna hua hai|batao|bata do|bataiye)|(?:abhi )?kitne baje(?: hain| hai| hue hain)?|samay (?:kya hua hai|kya hai|batao))${NOW_TAIL}$`)],
  ['date', new RegExp(`^(?:what(?:'s| is|s)? (?:the |today's |todays )(?:date|current date)(?: today)?|what is todays date|(?:today's|todays) date|tell me the date|aaj (?:kya date hai|ki date kya hai|ki date batao|kitni tareekh hai|kya tareekh hai|ki tareekh kya hai)|(?:aaj ki )?(?:date|tareekh) (?:batao|bata do|kya hai|kya hai aaj))${NOW_TAIL}$`)],
  ['day', new RegExp(`^(?:what day is it|which day is it|what(?:'s| is|s)? the day|what(?:'s| is|s)? today|which day is today|tell me the day|aaj (?:kaun ?sa|kon ?sa|kya) din hai|aaj kaun ?sa din|(?:aaj ka )?din batao)${NOW_TAIL}$`)],
];

/** { kind: 'now', what: 'time' | 'date' | 'day' } when the words ask the time or the date; else null. */
function matchNow(s) {
  const t = s.replace(/[‘’]/g, "'");
  for (const [what, re] of NOW_PATTERNS) if (re.test(t)) return { kind: 'now', what };
  return null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The answer to a { kind: 'now' } command for `date` (this computer's local time): "It's 4:35 PM.", "It's Thursday, 18 December." */
function nowAnswer(what, date = new Date()) {
  if (what === 'time') {
    const h = date.getHours();
    return `It's ${h % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}.`;
  }
  const day = WEEKDAYS[date.getDay()];
  if (what === 'day') return `It's ${day}.`;
  return `It's ${day}, ${date.getDate()} ${MONTHS[date.getMonth()]}.`;
}

function matchVolume(s) {
  // The everyday words: "louder", "a bit quieter", "turn it up". Only the whole phrase counts ("the music is louder than before" is not a command).
  const MORE = '(?:(?:a bit|a little bit|a little|bit|much|even|way|thoda|zara) )?';
  if (new RegExp(`^(?:${MORE}louder|turn it up(?: a bit| a little)?)$`).test(s)) return { kind: 'volume', change: 'up' };
  if (new RegExp(`^(?:${MORE}(?:quieter|softer)|turn it down(?: a bit| a little)?)$`).test(s)) return { kind: 'volume', change: 'down' };
  if (/^(?:volume up|turn up (?:the )?volume|turn (?:the )?volume up|(?:increase|raise) (?:the )?volume|(?:volume|awaaz|aawaz|awaz|sound) (?:badhao|badha do|tez karo|zyada karo|up|increase))$/.test(s)) {
    return { kind: 'volume', change: 'up' };
  }
  if (/^(?:volume down|turn down (?:the )?volume|turn (?:the )?volume down|(?:decrease|lower) (?:the )?volume|(?:volume|awaaz|aawaz|awaz|sound) (?:down|kam karo|ghatao|dheere karo|decrease|lower))$/.test(s)) {
    return { kind: 'volume', change: 'down' };
  }
  if (/^(?:mute(?: karo)?|chup|silent)$/.test(s)) return { kind: 'volume', change: 'mute' };
  if (s === 'unmute') return { kind: 'volume', change: 'unmute' };
  const set = s.match(/^(?:set (?:the )?volume to|volume) (\d+)(?:\s*(?:%|percent))?$/);
  if (set) return { kind: 'volume', change: 'set', level: clampVolume(set[1]) };
  return null;
}

function matchMedia(s) {
  if (/^(?:pause(?: it)?|(?:pause|stop) (?:the )?(?:music|song)|(?:music|gaana|gana) (?:band karo|band kar do|roko|rok do)|roko)$/.test(s)) {
    return { kind: 'media', change: 'pause' };
  }
  if (/^(?:resume(?: (?:the )?(?:music|song))?|play(?: (?:the )?music)?|(?:gaana|gana|gaane|gane|music) (?:chalao|chalu karo|bajao|lagao|sunao|play karo))$/.test(s)) {
    return { kind: 'media', change: 'play' };
  }
  if (/^(?:next(?: song| track| karo)?|skip(?: this| song| track| the song| this song)?|agla (?:gaana|gana))$/.test(s)) {
    return { kind: 'media', change: 'next' };
  }
  if (/^(?:previous(?: song| track)?|last song|pichla (?:gaana|gana)|go back a song)$/.test(s)) {
    return { kind: 'media', change: 'previous' };
  }
  return null;
}

function matchYoutube(s) {
  let m = s.match(/^(play) (.+?)(?: (?:song|video|gaana|gana))? (?:on|in|from) youtube$/)
    || s.match(/^(search for|search) (.+?) (?:on|in|from) youtube$/)
    || s.match(/^(?:open|launch|start) (?:the )?youtube (?:and|then|aur) (play|search for|search|chalao) (.+)$/);
  if (m) return { query: m[2], play: isPlayVerb(m[1]) };

  m = s.match(/^search youtube for (.+)$/);
  if (m) return { query: m[1], play: false };

  m = s.match(new RegExp(`^youtube (?:pe|par|me|mein) (.+?) (search karo|dhundo|dikhao|${HI_PLAY})$`))
    || s.match(new RegExp(`^youtube (?:kholo|khol do|open karo) (?:aur|and|phir|fir) (.+?) (search karo|${HI_PLAY})$`))
    || s.match(new RegExp(`^(.+?) youtube (?:pe|par|me|mein) (${HI_PLAY})$`));
  if (m) return { query: m[1], play: isPlayVerb(m[2]) };

  return null;
}

function matchSpotify(s) {
  let m = s.match(/^(play) (.+?) (?:on|in) spotify$/)
    || s.match(/^(search)(?: for)? (.+?) (?:on|in) spotify$/)
    || s.match(/^(?:open|launch|start) (?:the )?spotify (?:and|then|aur) (play|search for|search) (.+)$/);
  if (m) return { query: m[2], play: isPlayVerb(m[1]) };

  m = s.match(/^search spotify for (.+)$/);
  if (m) return { query: m[1], play: false };

  m = s.match(new RegExp(`^spotify (?:pe|par|me|mein) (.+?) (${HI_PLAY})$`));
  if (m) return { query: m[1], play: isPlayVerb(m[2]) };

  return null;
}

/**
 * "arijit singh ke gaane" -> "arijit singh", "arijit singh ka album" -> "arijit singh album": the ke/ka/ki and the Hindi
 * word for songs go, English "songs" and "album" stay (they help the search). `musical` says the words named music.
 */
function cleanPlayQuery(raw) {
  let q = raw.trim();
  while (/^(?:mujhe|mere liye|mere ko|hume|humein|ek|zara|thoda) /.test(q)) q = q.replace(/^(?:mujhe|mere liye|mere ko|hume|humein|ek|zara|thoda) /, '');
  q = q.replace(/ (?:ko|karo|kar do|kardo|kro)$/, '').trim();
  let musical = false;
  const tail = q.match(MUSIC_TAIL_RE);
  if (tail) {
    const words = tail[2].split(' ');
    const last = words.at(-1);
    if (HI_MUSIC_NOUNS.has(last) || KEEP_MUSIC_WORDS.has(last)) {
      const kept = words.flatMap((w) => {
        if (HI_MUSIC_NOUNS.has(w)) return [];
        if (Object.hasOwn(HI_ADJ, w)) return [HI_ADJ[w]];
        return KEEP_MUSIC_WORDS.has(w) ? [w] : [null];
      });
      if (!kept.includes(null)) {
        q = [tail[1], ...kept].join(' ');
        musical = true;
      }
    }
  }
  const hi = q.match(/^(.+?) (?:gaane|gaana|gana|gane|gaano)$/);
  if (hi) {
    q = hi[1];
    musical = true;
  }
  if (!musical && MUSICY_WORDS.has(q.split(' ').at(-1))) musical = true;
  return { query: q, musical };
}

/** Whether the words are one clear thing to play: not "this", a second ask, a task with it, or another app's content. */
function playQueryOk(query, strict = false) {
  if (!validQuery(query, false) || PLAY_SEQUENCE_RE.test(query)) return false;
  const words = query.split(/\s+/);
  if (words.some((w) => NOT_PLAY_WORDS.has(w)) || /(?:^| )(?:phone|video) call(?: |$)/.test(query)) return false;
  if (strict && words.some((w) => NOT_PLAY_WORDS_HINGLISH.has(w) || QUESTION_WORDS.has(w))) return false;
  const first = words[0] === 'the' && words.length > 1 ? words[1] : words[0];
  if (PLAY_FIRST_REJECT.has(first)) return false;
  if (words.every((w) => GENERIC_MUSIC.has(w) || w === 'the')) return false;
  if (PLAY_ROLE_RE.test(query) || PLAY_GAME_RE.test(query)) return false;
  if (PLAY_TASK_RE.test(query) || PLAY_THEN_TASK_RE.test(query) || PLAY_I_SENT_RE.test(query)) return false;
  if (words.some((w) => NON_MUSIC_WORDS.has(w)) && !words.some((w) => MUSICY_WORDS.has(w))) return false;
  if (words.some((w) => PLAY_LOC_WORDS.has(w)) || /(?:^| )(?:on|from|via|using|through) \S+(?: \S+)?$/.test(query)) return false;
  if (Object.hasOwn(BROWSERS, query) || siteFor(query)) return false; // "chrome chalao", "instagram chalao": opening it
  return true;
}

/**
 * Playing with no site named ("play arijit singh album", "arijit singh ke gaane chalao") and in a named browser
 * ("open chrome and play X", "safari mein X chalao"). YouTube unless Spotify is said. Never "this", a second ask or
 * another app's show ("play next episode on netflix").
 */
function matchPlay(s) {
  let browser = null;
  let rest = s;
  const lead = s.match(new RegExp(`^(?:(?:open|launch|start) (?:the )?(${BROWSER_ALT}) (?:and|then|aur|phir|fir)|(${BROWSER_ALT}) (?:kholo|khol do|open karo|open kar do) (?:and|then|aur|phir|fir)|(${BROWSER_ALT}) (?:me|mein|pe|par)) (.+)$`));
  if (lead) {
    browser = BROWSERS[lead[1] || lead[2] || lead[3]];
    rest = lead[4];
  } else {
    const trail = s.match(new RegExp(`^(play .+?) (?:in|on|using|via) (${BROWSER_ALT})$`))
      || s.match(new RegExp(`^(.+?) (${BROWSER_ALT}) (?:me|mein|pe|par) (${HI_PLAY})$`));
    if (trail) {
      browser = BROWSERS[trail[2]];
      rest = trail[3] ? `${trail[1]} ${trail[3]}` : trail[1];
    }
  }

  let body;
  let verb = 'play';
  const english = rest.match(/^play (.+)$/);
  const hinglish = english ? null : rest.match(new RegExp(`^(.+) (${HI_PLAY})$`));
  if (english) {
    if (ENGLISH_PLAY_NOT_FIRST.has(english[1].split(' ')[0])) return null; // "play store", "play back", "play chess"
    body = english[1];
  } else if (hinglish) [, body, verb] = hinglish;
  else return null;

  let where = 'youtube';
  const named = body.match(/^(.+?) (?:on|in|from) (youtube|spotify)$/)
    || body.match(/^(.+?) (youtube|spotify) (?:pe|par|me|mein)$/);
  const head = named ? null : body.match(/^(youtube|spotify) (?:pe|par|me|mein) (.+)$/);
  if (named) [, body, where] = named;
  else if (head) [, where, body] = head;
  if (where === 'spotify' && browser) return null;

  const { query, musical } = cleanPlayQuery(body);
  // Said in Hinglish, with no word for music and no site or browser named, it needs a closer look.
  const hindi = verb !== 'play';
  const said = Boolean(named || head || browser);
  if (!playQueryOk(query, hindi && !musical) || (hindi && query.split(' ').includes('me'))) return null;
  if (hindi && !musical && !said) {
    // "lagao", "sunao" and "bajao" are everywhere ("alarm lagao", "joke sunao"): a song only when music is named.
    if (SPOKEN_ASK_VERB_RE.test(verb) || query.split(' ').some((w) => NOT_A_SONG_WORDS.has(w))) return null;
    // "kesariya chalao" may be an app ("notes chalao"): the open is tried first and the song plays when there is no such app.
    if (CHALAO_VERB_RE.test(verb)) {
      const target = cleanTarget(query);
      return validTarget(target) && target.split(' ').length <= 3 ? { orPlayOpen: target } : { query, where, browser, play: true };
    }
  }
  return { query, where, browser, play: true };
}

/**
 * A website in a named browser: "open youtube on chrome", "open chrome and go to gmail", "chrome me youtube kholo".
 * Only a known site or a domain (an app "in chrome" is not a thing to open), so anything else still goes to the AI.
 */
function matchOpenIn(s) {
  const B = `(?:the )?(${BROWSER_ALT})(?: (?:web )?browser)?`;
  const OPEN = '(?:open up|open|launch|start|go to|take me to)';
  const KHOLO = '(?:kholo|khol do|open karo|open kar do|chalao)';
  const AND = '(?:and|then|aur|phir|fir)';
  const m = s.match(new RegExp(`^${OPEN} (.+?) (?:on|in|using|with|via) ${B}$`))
    || s.match(new RegExp(`^(.+?) ${B} (?:me|mein|pe|par) ${KHOLO}$`));
  const lead = m ? null : s.match(new RegExp(`^(?:(?:open|launch|start) ${B} ${AND}|${B} ${KHOLO} ${AND}|${B} (?:me|mein|pe|par)) (?:(?:open up|open|go to|take me to) (.+)|(.+) ${KHOLO})$`));
  let site;
  let browser;
  if (m) [, site, browser] = m;
  else if (lead) {
    browser = lead[1] || lead[2] || lead[3];
    site = lead[4] || lead[5];
  } else return null;
  const target = cleanTarget(site);
  return validTarget(target) && siteFor(target) ? { kind: 'open', target, browser: BROWSERS[browser] } : null;
}

// ---- Keys, scrolling, typing and clicking in the app in front (spec §10) ----
// Each of these is one act. Anything that reads like a task (a second ask, "to", a comma between two asks) is not
// matched here, so it goes to the AI as before.

const SCROLL_DIRS = {
  up: 'up', upar: 'up', oopar: 'up', ooper: 'up', upr: 'up',
  down: 'down', neeche: 'down', niche: 'down', neechey: 'down', nichey: 'down',
};
const SCROLL_GO = new Set(['scroll', 'go', 'jao', 'jaao', 'chalo']);
const SCROLL_SMALL = new Set(['bit', 'little', 'thoda', 'thodha', 'thora', 'zara', 'slightly']);
const SCROLL_BIG = new Set(['lot', 'bahut', 'bohot', 'zyada']);
const SCROLL_FILLER = new Set(['a', 'the', 'page', 'screen', 'karo', 'kar', 'do', 'kardo', 'kro', 'kr', 'time', 'times']);
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const SCROLL_DEFAULT = 2;
const SCROLL_SMALL_N = 1;
const SCROLL_BIG_N = 5;
const SCROLL_MAX = 10;
const DO_IT = '(?: karo| kar do| kardo| kro)?';
const MOD_ALIAS = { cmd: 'cmd', command: 'cmd', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift', fn: 'fn' };
const KEY_ALIAS = { return: 'enter', esc: 'escape', spacebar: 'space', del: 'delete' };
const KEY_FILLER = new Set(['the', 'key', 'plus']);
const CLICK_WORDS = new Set(['here', 'there', 'yaha', 'yahan', 'yahaan', 'is', 'par', 'pe', 'on', 'karo', 'kar', 'do', 'kardo', 'kro']);
const TYPE_FIRST_REJECT = new Set(['a', 'an', 'the', 'my', 'mera', 'meri', 'your', 'this', 'that', 'it', 'ye', 'yeh', 'isko', 'something', 'some', 'out']);
const TYPE_DESCRIBES = new Set([
  'reply', 'replies', 'message', 'messages', 'email', 'emails', 'answer', 'answers', 'note', 'notes', 'poem', 'bio', 'date', 'name', 'names',
  'address', 'addresses', 'password', 'passwords', 'number', 'numbers', 'what', 'how', 'why', 'who', 'kaun', 'kya', 'kaise', 'kyun',
]);
const NEXT_TAB_WORDS = new Set(['next', 'agla', 'agle']);

const keysCmd = (combo, browser = false) => (browser ? { kind: 'ui', act: 'keys', combo, browser: true } : { kind: 'ui', act: 'keys', combo });

function matchScroll(s) {
  const words = s.split(' ');
  if (words.length > 7) return null;
  let dir = null;
  let go = false;
  let small = false;
  let big = false;
  let count = null;
  for (const w of words) {
    if (Object.hasOwn(SCROLL_DIRS, w)) {
      if (dir) return null;
      dir = SCROLL_DIRS[w];
    } else if (SCROLL_GO.has(w)) go = true;
    else if (SCROLL_SMALL.has(w)) small = true;
    else if (SCROLL_BIG.has(w)) big = true;
    else if (/^\d{1,4}$/.test(w)) count = Number(w);
    else if (Object.hasOwn(NUMBER_WORDS, w)) count = NUMBER_WORDS[w];
    else if (!SCROLL_FILLER.has(w)) return null;
  }
  if (!dir || !(go || small || big)) return null;
  let amount = SCROLL_DEFAULT;
  if (count !== null) amount = count;
  else if (big) amount = SCROLL_BIG_N;
  else if (small) amount = SCROLL_SMALL_N;
  return { kind: 'ui', act: 'scroll', dir, amount: Math.max(1, Math.min(SCROLL_MAX, amount)) };
}

function matchTabsAndZoom(s) {
  const tab = s.match(new RegExp(`^(?:(?:go|switch|move) to )?(?:the )?(next|agla|agle|previous|prev|pichla|pichhla|pichle|pichhle) tab(?: (?:pe|par) jao)?${DO_IT}$`));
  if (tab) return keysCmd(NEXT_TAB_WORDS.has(tab[1]) ? 'ctrl+tab' : 'ctrl+shift+tab');
  if (new RegExp(`^zoom (?:in|badhao|badha do|zyada karo)${DO_IT}$`).test(s)) return keysCmd('cmd+=');
  if (new RegExp(`^zoom (?:out|kam karo|kam kar do|ghatao|ghata do)${DO_IT}$`).test(s)) return keysCmd('cmd+-');
  return null;
}

function validFindQuery(query) {
  if (!validQuery(query, true) || query.includes(',') || query.includes('&')) return false;
  const words = query.split(/\s+/);
  return words.length <= 6 && !words.some((w) => CONNECTORS.has(w));
}

function matchBrowser(s) {
  if (/^(?:go back|back|navigate back|page back|(?:peeche|pichhe|piche|wapas|back) (?:jao|karo|chalo))$/.test(s)) return keysCmd('cmd+[', true);
  if (/^(?:go forward|navigate forward|page forward|aage (?:jao|karo|chalo))$/.test(s)) return keysCmd('cmd+]', true);
  if (new RegExp(`^(?:(?:reload|refresh)(?: (?:the |this )?page)?|page (?:reload|refresh))${DO_IT}$`).test(s)) return keysCmd('cmd+r', true);
  if (/^(?:open )?(?:a )?new tab(?: kholo| khol do| open karo| open kar do| karo)?$|^(?:ek )?naya tab(?: kholo| khol do| open karo| open kar do)?$/.test(s)) return keysCmd('cmd+t', true);
  // Only when the page is named, or the words are quoted: a bare "find X" is a request for the AI ("find me a flight").
  const find = s.match(/^find (.+?) (?:on|in) (?:this |the )?page$/)
    || s.match(/^search for (.+?) (?:on|in) (?:this |the )?page$/)
    || s.match(/^(?:page|is page) (?:pe|par|me|mein) (.+?) (?:dhundo|dhundh|khojo|find karo|search karo)$/)
    || s.match(/^find (["“'‘].+["”'’])$/);
  if (find) find[1] = find[1].replace(/^["“'‘]|["”'’]$/g, '');
  if (find && validFindQuery(find[1].trim())) return { kind: 'ui', act: 'find', query: find[1].trim(), browser: true };
  return null;
}

function matchUndo(s) {
  return new RegExp(`^undo(?: that| it| this)?${DO_IT}$`).test(s) ? keysCmd('cmd+z') : null;
}

/** "cmd t", "command+t", "shift cmd 4", "page down", "arrow up" -> "cmd+t"; null when any word is not a key. */
function parseCombo(text) {
  let words = text.split(/[\s+]+/).filter((w) => w && !KEY_FILLER.has(w) && w !== 'arrow');
  if (words.length >= 2 && words.at(-2) === 'page' && (words.at(-1) === 'up' || words.at(-1) === 'down')) {
    words = [...words.slice(0, -2), `page${words.at(-1)}`];
  }
  if (!words.length || words.length > 5) return null;
  const key = words.at(-1);
  const mods = [];
  for (const w of words.slice(0, -1)) {
    if (!Object.hasOwn(MOD_ALIAS, w)) return null;
    if (!mods.includes(MOD_ALIAS[w])) mods.push(MOD_ALIAS[w]);
  }
  if (Object.hasOwn(MOD_ALIAS, key)) return null;
  const name = Object.hasOwn(KEY_ALIAS, key) ? KEY_ALIAS[key] : key;
  if (!KEY_NAMES.includes(name) || !mods.every((m) => KEY_MODIFIERS.includes(m))) return null;
  return { combo: [...mods, name].join('+'), mods, key: name };
}

/** Lock, log out and force quit are never pressed from an instant command. */
function refusedKey({ mods, key }) {
  if (key === 'q' && mods.includes('cmd') && (mods.includes('shift') || mods.includes('ctrl'))) return true;
  return key === 'escape' && mods.includes('cmd') && mods.includes('alt');
}

function matchPress(s) {
  const m = s.match(/^(?:press|hit|tap) (.+)$/)
    || s.match(/^(.+?) (?:dabao|daba do|dabado|press karo|press kar do)$/);
  const combo = m ? parseCombo(m[1]) : null;
  if (!combo) return null;
  return { ...keysCmd(combo.combo), pressed: true, ...(refusedKey(combo) ? { refused: true } : {}) };
}

function matchClick(s) {
  const words = s.split(' ');
  if (words.length > 6) return null;
  let click = false;
  let right = false;
  let double = false;
  for (const w of words) {
    if (/^double-?click$/.test(w)) { click = true; double = true; }
    else if (/^right-?click$/.test(w)) { click = true; right = true; }
    else if (w === 'click') click = true;
    else if (w === 'double') double = true;
    else if (w === 'right') right = true;
    else if (!CLICK_WORDS.has(w)) return null;
  }
  if (!click || (double && right)) return null;
  return { kind: 'ui', act: 'click', button: right ? 'right' : 'left', count: double ? 2 : 1 };
}

function matchAgain(s) {
  if (new RegExp(`^(?:(?:do it |do that )?again|once more|one more time|repeat(?: that| it)?|phir se|fir se|dobara|ek baar aur|ek aur baar|aur ek baar)${DO_IT}$`).test(s)) {
    return { kind: 'again', half: false };
  }
  if (new RegExp(`^(?:a little more|a bit more|little more|bit more|(?:thoda|thodi|zara|thora) aur)${DO_IT}$`).test(s)) {
    return { kind: 'again', half: true };
  }
  return null;
}

function matchUi(s) {
  return matchPress(s) || matchScroll(s) || matchTabsAndZoom(s) || matchBrowser(s) || matchUndo(s) || matchClick(s) || matchAgain(s);
}

/** "type hello", `type "see you at 5"`, "hello type karo": the words are kept as said (case and all). */
function parseType(text, names = []) {
  let s = stripWake(String(text ?? '').replace(/\s+/g, ' ').trim(), names);
  while (LEAD_POLITE_ANY_CASE.test(s)) s = s.replace(LEAD_POLITE_ANY_CASE, '').trim();
  const m = s.match(/^type (.+)$/i) || s.match(/^(.+?) type (?:karo|kar do|kardo|kro|kr do)$/i);
  if (!m) return null;
  let said = m[1].trim();
  if (said.length >= 3 && /^["“'‘].+["”'’]$/.test(said)) {
    said = said.slice(1, -1).trim();
    return said && said.length <= 200 ? { kind: 'ui', act: 'type', text: said } : null;
  }
  said = said.replace(/[.,]+$/, '').replace(/\s+(?:please|plz|pls|for me)$/i, '').trim();
  // Unquoted, only short, plain words: anything that describes what to type ("my email", "a reply") needs quotes.
  if (!said || said.length > 60 || /[,;&]|[.?!]\s+\S/.test(said)) return null;
  const words = said.split(' ');
  if (words.length > 6) return null;
  const lower = words.map((w) => w.toLowerCase());
  if (TYPE_FIRST_REJECT.has(lower[0]) || (words.length > 1 && /^[a-z0-9]$/.test(lower[0]))) return null;
  if (lower.some((w) => CONNECTORS.has(w) || TYPE_DESCRIBES.has(w))) return null;
  return { kind: 'ui', act: 'type', text: said };
}

function parseCleaned(s) {
  if (!s) return null;

  const clock = matchNow(s);
  if (clock) return clock;

  const vol = matchVolume(s);
  if (vol) return vol;

  const media = matchMedia(s);
  if (media) return media;

  const ui = matchUi(s);
  if (ui) return ui;

  for (const [where, matchFn] of [['youtube', matchYoutube], ['spotify', matchSpotify]]) {
    const found = matchFn(s);
    if (found) {
      let query = found.query.trim();
      if (found.play) {
        query = cleanPlayQuery(query).query;
        if (!playQueryOk(query)) return null;
      }
      return validQuery(query, false) ? { kind: 'search', where, query, play: found.play } : null;
    }
  }

  if (s === 'play store') return { kind: 'open', target: 'play store' };

  const openIn = matchOpenIn(s);
  if (openIn) return openIn;

  const play = matchPlay(s);
  if (play?.orPlayOpen) return { kind: 'open', target: play.orPlayOpen, orPlay: true };
  if (play) return { kind: 'search', where: play.where, query: play.query, play: true, ...(play.browser ? { browser: play.browser } : {}) };

  const quitSuffix = s.match(QUIT_SUFFIX_RE);
  if (quitSuffix) return targetResult('quit', quitSuffix[1]);

  const openSuffix = s.match(OPEN_SUFFIX_RE);
  if (openSuffix) return targetResult('open', openSuffix[1]);

  const plainHinglishSearch = s.match(/^(.+?) (?:search karo|dhundo)$/);
  const gg = s.match(/^google (?:pe|par) (.+?) (?:search karo|dhundo)$/)
    || s.match(/^(?:google search(?: for)?|search google for|google|look up|search for|search) (.+?)(?: on google)?$/)
    || s.match(/^(.+?) google karo$/)
    || plainHinglishSearch;
  if (gg) {
    const query = gg[1].trim();
    const hasGoogle = s.split(/\s+/).includes('google');
    if (gg === plainHinglishSearch && !hasGoogle && query.split(/\s+/).some((w) => HINGLISH_LOC_WORDS.has(w))) {
      return null;
    }
    return validQuery(query, !hasGoogle) && searchQueryOk(query) ? { kind: 'search', where: 'google', query } : null;
  }

  const quit = s.match(/^(?:quit|close|exit) (.+)$/);
  if (quit) return targetResult('quit', quit[1]);

  const open = s.match(/^open (.+?) karo$/)
    || s.match(/^(?:open up|open|launch|start|go to|take me to|show me) (.+)$/);
  if (open) return targetResult('open', open[1]);

  return null;
}

function parseQuick(text, names = []) {
  return parseCleaned(cleanPhrase(text, names)) || parseType(text, names);
}

/**
 * A whole request as the commands to run in order: one command ("open youtube" -> [that]), or a chain of two to four
 * ("open youtube and spotify", "open insta, then mute"). null when it is for the AI: nothing matched, a part is not a
 * plain command, a part is a key, scroll, click, type or "again" (those are one act on their own), or there are more than
 * four parts. A later part with no verb of its own takes the first part's "open". The platform runs the list in order and
 * leaves the whole request to the AI if it cannot run any one command in it.
 */
function parseCommands(text, names = []) {
  const s = cleanPhrase(text, names);
  if (!s) return null;
  const single = parseCleaned(s) || parseType(text, names);
  if (single) return [single];

  const parts = s.split(MULTI_SPLIT_RE).map((part) => part.trim());
  if (parts.length < 2 || parts.length > MAX_CHAIN || parts.some((part) => !part)) return null;
  const first = parseCleaned(parts[0]);
  if (!first || NOT_IN_A_CHAIN.has(first.kind)) return null;
  const commands = [first];
  for (const part of parts.slice(1)) {
    let cmd = parseCleaned(part);
    if (!cmd && first.kind === 'open') cmd = parseCleaned(`open ${part}`);
    if (!cmd || NOT_IN_A_CHAIN.has(cmd.kind)) return null;
    commands.push(cmd);
  }
  return commands;
}

// A chain of asks is for the AI when any one of them is one of these kinds.
const NOT_IN_A_CHAIN = new Set(['ui', 'again', 'now']);
const MAX_CHAIN = 4; // the most commands in one request
const AGAIN_MS = 15_000; // "again" repeats the last scroll, volume or media act this long after it

module.exports = {
  parseQuick, parseCommands, parseCleaned, nowAnswer, parseType, cleanPhrase, normalize, siteFor, searchUrl, clampVolume, SITES, MULTI_SPLIT_RE, NOT_IN_A_CHAIN, MAX_CHAIN, AGAIN_MS,
  KEY_NAMES, KEY_MODIFIERS,
};
})();
export const { parseQuick, parseCommands, parseCleaned, nowAnswer, parseType, cleanPhrase, normalize, siteFor, searchUrl, clampVolume, SITES, MULTI_SPLIT_RE, NOT_IN_A_CHAIN, MAX_CHAIN, AGAIN_MS, KEY_NAMES, KEY_MODIFIERS } = module.exports;
