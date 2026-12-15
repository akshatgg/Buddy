'use strict';

/**
 * Instant commands and website opening: common "open X", YouTube/Google searches, volume and quit run right away
 * without calling the AI, and known websites or domains open in the default browser when there is no Mac app.
 */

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
const TRAIL_FILLER = /(?:\s*,\s*|\s+)(?:please|plz|for me|now|jaldi|yaar|na|abhi)$/;
const BAD_TARGETS = new Set(['this', 'it', 'that', 'window', 'tab', 'the window', 'everything']);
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
const PLAY_VERBS = new Set(['play', 'chalao', 'lagao', 'bajao', 'play karo']);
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
    const re = new RegExp(`^(?:(?:hey|ok|okay)\\s+)?${escaped}(?:\\s*,\\s*|\\s+|$)`);
    if (re.test(s)) return s.replace(re, '').trim();
  }
  return s;
}

function cleanTarget(raw) {
  return raw.trim()
    .replace(/^the(?:\s+|$)/, '')
    .replace(/\s+(?:app|website|site)$/, '')
    .replace(/^(?:app|website|site)$/, '')
    .trim();
}

function validTarget(target) {
  if (!target || BAD_TARGETS.has(target)) return false;
  if (target.includes(',') || target.includes('&')) return false;
  if (DOMAIN_RE.test(collapseDots(target))) return true;
  const words = target.split(/\s+/);
  if (words.length > 4) return false;
  return !words.some((w) => CONNECTORS.has(w));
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
  if (/^(?:resume(?: (?:the )?(?:music|song))?|play(?: (?:the )?music)?|(?:gaana|gana|music) (?:chalao|chalu karo))$/.test(s)) {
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
  if (m) return { query: m[2], play: PLAY_VERBS.has(m[1]) };

  m = s.match(/^search youtube for (.+)$/);
  if (m) return { query: m[1], play: false };

  m = s.match(/^youtube (?:pe|par|me|mein) (.+?) (search karo|chalao|lagao|play karo|bajao|dhundo|dikhao)$/)
    || s.match(/^youtube (?:kholo|khol do|open karo) (?:aur|and|phir|fir) (.+?) (chalao|lagao|bajao|play karo|search karo)$/)
    || s.match(/^(.+?) youtube (?:pe|par|me|mein) (chalao|lagao|bajao|play karo)$/);
  if (m) return { query: m[1], play: PLAY_VERBS.has(m[2]) };

  return null;
}

function matchSpotify(s) {
  let m = s.match(/^(play) (.+?) (?:on|in) spotify$/)
    || s.match(/^(search)(?: for)? (.+?) (?:on|in) spotify$/)
    || s.match(/^(?:open|launch|start) (?:the )?spotify (?:and|then|aur) (play|search for|search) (.+)$/);
  if (m) return { query: m[2], play: PLAY_VERBS.has(m[1]) };

  m = s.match(/^search spotify for (.+)$/);
  if (m) return { query: m[1], play: false };

  m = s.match(/^spotify (?:pe|par|me|mein) (.+?) (chalao|lagao|bajao|play karo)$/);
  if (m) return { query: m[1], play: PLAY_VERBS.has(m[2]) };

  return null;
}

function parseCleaned(s) {
  if (!s) return null;

  const vol = matchVolume(s);
  if (vol) return vol;

  const media = matchMedia(s);
  if (media) return media;

  for (const [where, matchFn] of [['youtube', matchYoutube], ['spotify', matchSpotify]]) {
    const found = matchFn(s);
    if (found) {
      const query = found.query.trim();
      return validQuery(query, false) ? { kind: 'search', where, query, play: found.play } : null;
    }
  }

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
  return parseCleaned(cleanPhrase(text, names));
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

function createQuick({ apps = null, openUrl, osascript, fetchText = null, system = process.platform, buddyName = () => '' }) {
  async function openSite(site) {
    try {
      await openUrl(site.url);
      return '';
    } catch (err) {
      return err?.message || 'failed';
    }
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
        return (await openSite({ url }))
          ? { ok: false, line: "I couldn't open YouTube." }
          : { ok: true, event };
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

  function resolveCmd(cmd) {
    if (!cmd) return null;
    if (cmd.kind === 'search') return trySearch(cmd);
    if (cmd.kind === 'open') return tryOpen(cmd.target);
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
      const s = cleanPhrase(text, [buddyName()]);
      if (!s) return null;
      const single = parseCleaned(s);
      if (single) return resolveCmd(single);

      const parts = s.split(MULTI_SPLIT_RE).map((p) => p.trim());
      if (parts.length < 2 || parts.length > 4 || parts.some((p) => !p)) return null;

      const firstCmd = parseCleaned(parts[0]);
      const firstRun = resolveCmd(firstCmd);
      if (!firstRun) return null;

      const runners = [firstRun];
      for (let i = 1; i < parts.length; i += 1) {
        let cmd = parseCleaned(parts[i]);
        if (!cmd && firstCmd.kind === 'open') cmd = parseCleaned(`open ${parts[i]}`);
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
    },
    site(name) {
      const s = siteFor(name);
      return s ? { name: s.name, url: s.url } : null;
    },
    openSite,
  };
}

module.exports = { createQuick, parseQuick, siteFor, searchUrl, SITES };
