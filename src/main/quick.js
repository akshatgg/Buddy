'use strict';

/**
 * Instant commands and website opening: common "open X", YouTube/Google searches, volume and quit run right away
 * without calling the AI, and known websites or domains open in the default browser when there is no Mac app.
 */

const { riskOf, isPasswordApp, KEY_NAMES, KEY_MODIFIERS } = require('../../shared/agent/safety');
const { ROLE_NAMES } = require('./agent/mac-hands');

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
const PROTECTED_QUIT = new Set(['Buddy', 'Finder']);
const DEICTIC_QUERIES = new Set([
  'this', 'that', 'it', 'the', 'this song', 'that song', 'the song', 'this video', 'that video', 'the video',
  'ye', 'yeh', 'ye gaana', 'yeh gaana', 'is gaane ko',
]);
// Hinglish "play" verbs ("X chalao", "X ka gaana bajao", "X sunao"); the English one is a leading "play".
const HI_PLAY = 'chalao|chala do|chalado|bajao|baja do|bajado|lagao|laga do|lagado|sunao|suna do|sunado|play karo|play kar do|play kardo|play kro';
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
const YT_VIDEO_RE = /"videoRenderer":\{"videoId":"([\w-]{11})"/;
const MEDIA_SPEC = {
  pause: { verb: 'pause', event: '✅ Paused' },
  play: { verb: 'play', event: '✅ Playing' },
  next: { verb: 'next track', event: '✅ Next song' },
  previous: { verb: 'previous track', event: '✅ Previous song' },
};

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
    const re = new RegExp(`^(?:(?:hey|ok|okay)\\s+)?${escaped}(?:\\s*,\\s*|\\s+|$)`, 'i');
    if (re.test(s)) return s.replace(re, '').trim();
  }
  return s;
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

function matchVolume(s) {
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
const AGAIN_MS = 15_000;
const DO_IT = '(?: karo| kar do| kardo| kro)?';
const MOD_ALIAS = { cmd: 'cmd', command: 'cmd', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift', fn: 'fn' };
const KEY_ALIAS = { return: 'enter', esc: 'escape', spacebar: 'space', del: 'delete' };
const KEY_FILLER = new Set(['the', 'key', 'plus']);
const CLICK_WORDS = new Set(['here', 'there', 'yaha', 'yahan', 'yahaan', 'is', 'par', 'pe', 'on', 'karo', 'kar', 'do', 'kardo', 'kro']);
const BROWSER_NAME = /^(safari|google chrome|chrome|arc|firefox|microsoft edge|brave browser|opera|vivaldi|chromium|orion|zen|dia|comet|duckduckgo)\b/i;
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

  const play = matchPlay(s);
  if (play?.orPlayOpen) return { kind: 'open', target: play.orPlayOpen, orPlay: true };
  if (play) return { kind: 'search', where: play.where, query: play.query, play: true, ...(play.browser ? { browser: play.browser } : {}) };

  const quitSuffix = s.match(QUIT_SUFFIX_RE);
  if (quitSuffix) return targetResult('quit', quitSuffix[1]);

  const openSuffix = s.match(OPEN_SUFFIX_RE);
  if (openSuffix) return targetResult('open', openSuffix[1]);

  const plainHinglishSearch = s.match(/^(.+?) (?:search karo|dhundo)$/);
  const gg = s.match(/^google (?:pe|par) (.+?) (?:search karo|dhundo)$/)
    || s.match(/^(?:google search(?: for)?|google|look up|search for|search) (.+?)(?: on google)?$/)
    || s.match(/^(.+?) google karo$/)
    || plainHinglishSearch;
  if (gg) {
    const query = gg[1].trim();
    const hasGoogle = s.split(/\s+/).includes('google');
    if (gg === plainHinglishSearch && !hasGoogle && query.split(/\s+/).some((w) => HINGLISH_LOC_WORDS.has(w))) {
      return null;
    }
    return validQuery(query, !hasGoogle) ? { kind: 'search', where: 'google', query } : null;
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

function volumeScript(cmd) {
  if (cmd.change === 'up') return { script: 'set volume output volume ((output volume of (get volume settings)) + 12)', event: '✅ Volume up' };
  if (cmd.change === 'down') return { script: 'set volume output volume ((output volume of (get volume settings)) - 12)', event: '✅ Volume down' };
  if (cmd.change === 'mute') return { script: 'set volume with output muted', event: '✅ Muted' };
  if (cmd.change === 'unmute') return { script: 'set volume without output muted', event: '✅ Unmuted' };
  const level = clampVolume(cmd.level);
  return { script: `set volume output volume ${level}`, event: `✅ Volume set to ${level}` };
}

function mediaArgs(change) {
  const { verb } = MEDIA_SPEC[change];
  return [
    '-e', 'if application "Spotify" is running then',
    '-e', `tell application "Spotify" to ${verb}`,
    '-e', 'else if application "Music" is running then',
    '-e', `tell application "Music" to ${verb}`,
    '-e', 'end if',
  ];
}

// What a click at the pointer must not land on: a container only tells that the pointer is in the page or window, not
// what is under it, so the AI looks. (The AX tree is often partial, as in Chrome.)
const BIG_CONTAINERS = new Set(['AXWindow', 'AXWebArea', 'AXGroup', 'AXScrollArea', 'AXList', 'AXOutline', 'AXTable', 'AXSheet', 'AXSplitGroup', 'AXBrowser', 'AXApplication', '']);
const BIG_SUBROLES = new Set(['AXDialog', 'AXSystemDialog']);
const TEXT_ROLES = new Set(['textfield', 'textarea', 'searchfield', 'combobox']);
const axRole = (role) => ROLE_NAMES[role] || String(role || '').replace(/^AX/, '').toLowerCase();
const NOT_IN_A_CHAIN = new Set(['ui', 'again']);
const GO_ON = () => ({ ok: false, fallthrough: true }); // nothing was done: the AI takes the request
const CLICK_SAY = { 'left-1': '✅ Clicked', 'left-2': '✅ Double-clicked', 'right-1': '✅ Right-clicked', 'right-2': '✅ Right-clicked' };

const UI_KEY_SAY = {
  'ctrl+tab': '✅ Next tab', 'ctrl+shift+tab': '✅ Previous tab', 'cmd+=': '✅ Zoomed in', 'cmd+-': '✅ Zoomed out',
  'cmd+[': '✅ Went back', 'cmd+]': '✅ Went forward', 'cmd+r': '✅ Reloaded', 'cmd+t': '✅ New tab', 'cmd+z': '✅ Undone',
};

const uiSay = (cmd) => {
  if (cmd.act === 'scroll') return `✅ Scrolled ${cmd.dir}`;
  if (cmd.act === 'find') return `✅ Finding ${cmd.query}`;
  if (cmd.act === 'type') return '✅ Typed';
  if (cmd.act === 'click') return CLICK_SAY[`${cmd.button}-${cmd.count}`];
  return (!cmd.pressed && UI_KEY_SAY[cmd.combo]) || `✅ Pressed ${cmd.combo}`;
};

function uiActions(cmd) {
  if (cmd.act === 'scroll') return Array.from({ length: cmd.amount }, () => ({ type: 'scroll', dir: cmd.dir }));
  if (cmd.act === 'find') return [{ type: 'keys', combo: 'cmd+f' }, { type: 'type', text: cmd.query }];
  if (cmd.act === 'type') return [{ type: 'type', text: cmd.text }];
  return [{ type: 'keys', combo: cmd.combo }];
}

/** "again" repeats a scroll, a key press, the volume or a media key: never typing, a click or a search. */
const repeatable = (cmd) => (cmd.kind === 'ui' && ['scroll', 'keys'].includes(cmd.act)) || cmd.kind === 'volume' || cmd.kind === 'media';

function createQuick({
  apps = null, openUrl, osascript, execFile = null, fetchText = null, system = process.platform, buddyName = () => '',
  hands = null, click = null, hitTest = null, scroll = null, pointer = null, now = Date.now,
}) {
  let last = null; // the last instant act, in memory only: { cmd, at }

  async function openSite(site) {
    try {
      await openUrl(site.url);
      return '';
    } catch (err) {
      return err?.message || 'failed';
    }
  }

  /** The url in a named browser (`open -a`, run directly with the path and the url as arguments); the default browser when it is not there or will not. */
  async function openInBrowser(url, browserName) {
    const browser = browserName && execFile ? hasExactApp(browserName) : null;
    if (browser) {
      try {
        await execFile('/usr/bin/open', ['-a', browser.path, url]);
        return { problem: '', browser: browser.name };
      } catch {
        // Fall back to the default browser.
      }
    }
    return { problem: await openSite({ url }), browser: null };
  }

  function hasExactApp(appName) {
    if (system === 'win32' || !apps) return null;
    const found = apps.find(appName);
    return found.kind === 'one' && found.app.name === appName ? found.app : null;
  }

  function runOpenApp(app) {
    return async () => {
      try {
        const problem = await apps.open(app.path);
        return problem ? { ok: false, line: `I couldn't open ${app.name}.` } : { ok: true, event: `✅ Opened ${app.name}` };
      } catch {
        return { ok: false, line: `I couldn't open ${app.name}.` };
      }
    };
  }

  function tryOpen(target) {
    const entry = siteFor(target);
    if (entry) {
      const desktopApp = entry.app ? hasExactApp(entry.app) : null;
      if (desktopApp) return runOpenApp(desktopApp);
      return async () => ((await openSite(entry)) ? { ok: false, line: `I couldn't open ${entry.name}.` } : { ok: true, event: `✅ Opened ${entry.name}` });
    }
    if (system === 'win32' || !apps) return null;
    const found = apps.find(target);
    return found.kind === 'one' ? runOpenApp(found.app) : null;
  }

  function tryQuit(target) {
    if (system === 'win32' || !apps) return null;
    if (target === 'buddy' || target === 'finder') return async () => ({ ok: false, line: "I can't close that one." });
    const found = apps.find(target);
    if (found.kind !== 'one') return null;
    const appName = found.app.name;
    if (PROTECTED_QUIT.has(appName)) return async () => ({ ok: false, line: "I can't close that one." });
    return async () => {
      try {
        await osascript([
          '-e', 'on run argv',
          '-e', 'if application (item 1 of argv) is running then tell application (item 1 of argv) to quit',
          '-e', 'end run',
          appName,
        ]);
        return { ok: true, event: `✅ Closed ${appName}` };
      } catch {
        return { ok: false, line: `I couldn't close ${appName}.` };
      }
    };
  }

  function runOsascript(args, event) {
    return async () => {
      try {
        await osascript(args);
        return { ok: true, event };
      } catch {
        return { ok: false, line: "I couldn't do that." };
      }
    };
  }

  function trySearch(cmd) {
    if (cmd.where === 'youtube') {
      const resultsUrl = searchUrl('youtube', cmd.query);
      return async () => {
        let url = resultsUrl;
        let event = `✅ Searched YouTube for ${cmd.query}`;
        if (cmd.play && fetchText) {
          try {
            const html = await fetchText(resultsUrl, { timeoutMs: 2500 });
            const match = String(html ?? '').match(YT_VIDEO_RE);
            if (match) {
              url = `https://www.youtube.com/watch?v=${match[1]}`;
              event = `✅ Playing ${cmd.query} on YouTube`;
            }
          } catch {
            // Fall back to the search results page when YouTube cannot be fetched.
          }
        }
        const opened = await openInBrowser(url, cmd.browser);
        if (opened.problem) return { ok: false, line: "I couldn't open YouTube." };
        return { ok: true, event: opened.browser ? `${event} in ${opened.browser}` : event };
      };
    }
    if (cmd.where === 'spotify') {
      const url = hasExactApp('Spotify')
        ? `spotify:search:${encodeURIComponent(cmd.query)}`
        : searchUrl('spotify', cmd.query);
      return async () => ((await openSite({ url }))
        ? { ok: false, line: "I couldn't open Spotify." }
        : { ok: true, event: `✅ Searched Spotify for ${cmd.query}` });
    }
    const url = searchUrl('google', cmd.query);
    return async () => ((await openSite({ url }))
      ? { ok: false, line: "I couldn't open Google." }
      : { ok: true, event: `✅ Searched Google for ${cmd.query}` });
  }

  async function lookAtFront() {
    try {
      const obs = await hands.observe();
      return obs?.app?.pid ? obs : null;
    } catch {
      return null; // no permission to look, or no app: the AI can say so
    }
  }

  function uiFailure(r, first) {
    if (r.code === 'needs_approval' && first) return GO_ON(); // the AI asks the person
    return { ok: false, line: r.note || "I couldn't do that." };
  }

  const inside = (p, f) => Boolean(f) && p.x >= f.x && p.x < f.x + f.width && p.y >= f.y && p.y < f.y + f.height;
  const validPoint = (p) => Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y);
  const done = (cmd) => ({ ok: true, ui: true, event: uiSay(cmd) });

  /** Typing goes into the focused field only: with the cursor nowhere in particular, the request is the AI's. */
  const inTextField = (obs) => TEXT_ROLES.has((obs.elements || []).find((e) => e.id === obs.focused)?.role);

  /** Scrolling where the pointer is, when it is inside the front window (its first element); else the hands scroll its centre. */
  async function scrollAtPointer(cmd, obs) {
    const p = pointer?.();
    if (!scroll || !validPoint(p) || !inside(p, obs.elements?.[0]?.frame)) return null;
    if (isPasswordApp(obs.app)) return { ok: false, line: "I don't touch password apps." };
    try {
      for (let i = 0; i < cmd.amount; i += 1) await scroll({ x: p.x, y: p.y, dir: cmd.dir });
    } catch {
      return { ok: false, line: "I couldn't scroll." };
    }
    return done(cmd);
  }

  function runKeysAndText(cmd) {
    return async () => {
      const obs = await lookAtFront();
      if (!obs) return GO_ON();
      if (cmd.browser && !BROWSER_NAME.test(obs.app.name || '')) return GO_ON();
      if (cmd.act === 'type' && !inTextField(obs)) return GO_ON();
      if (cmd.act === 'scroll') {
        const at = await scrollAtPointer(cmd, obs);
        if (at) return at;
      }
      const acts = uiActions(cmd);
      for (let i = 0; i < acts.length; i += 1) {
        const r = await hands.act(acts[i], obs);
        if (!r.ok) return uiFailure(r, i === 0);
      }
      return done(cmd);
    };
  }

  /**
   * A click where the mouse pointer is. What is really there is asked of the helper (a hit test, not the partial tree
   * read earlier), and it goes on only for the front app's own, plain control that is safe by name and by its parents'
   * names. A page, a window or another container, a password field, another app, or a risky name: the AI looks and asks.
   */
  function runClick(cmd) {
    return async () => {
      if (!click || !hitTest || !pointer) return GO_ON();
      const obs = await lookAtFront();
      if (!obs) return GO_ON();
      if (isPasswordApp(obs.app)) return { ok: false, line: "I don't touch password apps." };
      const p = pointer();
      if (!validPoint(p)) return GO_ON();
      let hit;
      try {
        hit = await hitTest({ x: p.x, y: p.y });
      } catch {
        return GO_ON();
      }
      if (!hit || hit.pid !== obs.app.pid || hit.secure === true) return GO_ON();
      if (BIG_CONTAINERS.has(hit.role || '') || BIG_SUBROLES.has(hit.subrole || '')) return GO_ON();
      const base = await hands.riskContext({ type: 'wait' }, obs);
      const things = [{ role: hit.role, subrole: hit.subrole, name: hit.name }, ...(hit.ancestors || []).slice(0, 4)];
      for (const t of things) {
        const target = { role: axRole(t.role), subrole: t.subrole || '', name: t.name || '', description: '' };
        const r = riskOf({ type: 'click_at', x: p.x, y: p.y }, { ...base, target });
        if (r.risk !== 'safe') return GO_ON(); // "never" too: the AI says why
      }
      const args = { x: p.x, y: p.y, right: cmd.button === 'right', count: cmd.count };
      if (cmd.button === 'left' && cmd.count === 1) args.pid = obs.app.pid; // Accessibility first
      try {
        await click(args);
      } catch {
        return { ok: false, line: "I couldn't click." };
      }
      return done(cmd);
    };
  }

  function tryUi(cmd) {
    if (!hands || system === 'win32') return null;
    if (cmd.refused) return async () => ({ ok: false, line: "I won't press that key." });
    return cmd.act === 'click' ? runClick(cmd) : runKeysAndText(cmd);
  }

  /** "again" within 15 s of the last instant act; "a little more" is half a scroll. Nothing to repeat: the AI takes it. */
  function tryAgain(cmd) {
    if (!last || now() - last.at > AGAIN_MS) return null;
    let prev = last.cmd;
    if (cmd.half) {
      if (prev.act !== 'scroll') return null;
      prev = { ...prev, amount: Math.max(1, Math.ceil(prev.amount / 2)) };
    }
    return resolveCmd(prev);
  }

  /** The runner for a command, which also remembers it for "again" when it worked (and forgets the last one when it is not repeatable). */
  function resolveCmd(cmd) {
    const run = resolveOne(cmd);
    if (!run || cmd.kind === 'again') return run;
    return async () => {
      const res = await run();
      last = res.ok && repeatable(cmd) ? { cmd, at: now() } : null; // a fall-through or a failure leaves nothing to repeat
      return res;
    };
  }

  function resolveOne(cmd) {
    if (!cmd) return null;
    if (cmd.kind === 'again') return tryAgain(cmd);
    if (cmd.kind === 'ui') return tryUi(cmd);
    if (cmd.kind === 'search') return trySearch(cmd);
    if (cmd.kind === 'open') {
      const run = tryOpen(cmd.target);
      if (run || !cmd.orPlay) return run;
      // "kesariya chalao": no app of that name (a few to choose from might be one: the AI asks) means a song.
      if (system !== 'win32' && apps && apps.find(cmd.target).kind !== 'none') return null;
      return trySearch({ where: 'youtube', query: cmd.target, play: true });
    }
    if (cmd.kind === 'volume') {
      if (system === 'win32') return null;
      const { script, event } = volumeScript(cmd);
      return runOsascript(['-e', script], event);
    }
    if (cmd.kind === 'media') {
      if (system === 'win32') return null;
      return runOsascript(mediaArgs(cmd.change), MEDIA_SPEC[cmd.change].event);
    }
    if (cmd.kind === 'quit') return tryQuit(cmd.target);
    return null;
  }

  return {
    try(text) {
      const run = tryText(text);
      if (!run) last = null; // something that was not instant: "again" no longer means the last scroll
      return run;
    },
    /** Whether the words are "undo" as a command (not "press cmd+z"), so that the chat can undo Buddy's own text instead. */
    isUndo(text) {
      const cmd = parseQuick(text, [buddyName()]);
      return cmd?.kind === 'ui' && cmd.combo === 'cmd+z' && !cmd.pressed;
    },
    /** A message that was not tried as an instant command (it has a selection): "again" no longer means the last act. */
    forget() {
      last = null;
    },
    site(name) {
      const s = siteFor(name);
      return s ? { name: s.name, url: s.url } : null;
    },
    openSite,
  };

  function tryText(text) {
    const names = [buddyName()];
    const s = cleanPhrase(text, names);
    if (!s) return null;
    const single = parseCleaned(s) || parseType(text, names);
    if (single) return resolveCmd(single);

    const parts = s.split(MULTI_SPLIT_RE).map((p) => p.trim());
    if (parts.length < 2 || parts.length > 4 || parts.some((p) => !p)) return null;

    // A chain of two asks is a task for the AI, unless every part is an open, search, volume, media or quit.
    const firstCmd = parseCleaned(parts[0]);
    if (!firstCmd || NOT_IN_A_CHAIN.has(firstCmd.kind)) return null;
    const firstRun = resolveCmd(firstCmd);
    if (!firstRun) return null;

    const runners = [firstRun];
    for (let i = 1; i < parts.length; i += 1) {
      let cmd = parseCleaned(parts[i]);
      if (!cmd && firstCmd.kind === 'open') cmd = parseCleaned(`open ${parts[i]}`);
      if (!cmd || NOT_IN_A_CHAIN.has(cmd.kind)) return null;
      const run = resolveCmd(cmd);
      if (!run) return null;
      runners.push(run);
    }

    return async () => {
      const events = [];
      for (const run of runners) {
        const res = await run();
        if (!res.ok) return { ok: false, line: res.line };
        events.push(res.event);
      }
      return { ok: true, event: events.join('\n') };
    };
  }
}

module.exports = { createQuick, parseQuick, siteFor, searchUrl, SITES };
