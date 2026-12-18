'use strict';

/**
 * What an agent step may do (docs/superpowers/specs/2026-10-18-computer-agent-design.md §5.2), and the reading of the
 * AI's reply to one step. A step is JSON: {"say": "...", "thought": "...", "risky": false, "action": {"type": ..., ...}}.
 * parseStep never throws: a reply it cannot use comes back as { ok: false, error }, with the reason in words the AI
 * reads on its next step. Android has a port (later), checked against the same cases.
 */

const { readJson } = require('../prompts');
const { gridError } = require('./grid');

const STEP_LIMITS = {
  say: 60, thought: 200, text: 4000, command: 1000, path: 1000, url: 2000, name: 200, combo: 40, question: 300,
  summary: 600, option: 200, menuItems: 6, waitMs: 3000,
};
const FILE_OPS = ['list', 'find', 'read', 'new_folder', 'copy', 'move', 'rename', 'trash', 'write'];
const SCROLL_DIRS = ['up', 'down', 'left', 'right'];
const ID = /^e\d{1,5}$/;

// Field kinds: text (cut to its limit), id (e12), bool, num (rounded), dir, op, point ({x, y}), list (menu path).
const ACTION_TYPES = {
  open_app: { fields: { name: 'text:name' } },
  open_url: { fields: { url: 'text:url' } },
  open_file: { fields: { path: 'text:path' } },
  open_settings: { fields: { page: 'text:name' } },
  menu: { fields: { path: 'list' } },
  keys: { fields: { combo: 'text:combo' } },
  type: { fields: { text: 'text:text' }, optional: { id: 'id' } },
  run: { fields: { command: 'text:command' } },
  files: { fields: { op: 'op', path: 'text:path' }, optional: { to: 'text:path', text: 'text:text' } },
  click: { fields: { id: 'id' } },
  set_value: { fields: { id: 'id', text: 'text:text' } },
  toggle: { fields: { id: 'id', on: 'bool' } },
  pick: { fields: { id: 'id', option: 'text:option' } },
  scroll: { fields: { dir: 'dir' }, optional: { id: 'id' } },
  focus: { fields: { id: 'id' } },
  click_at: { fields: { x: 'num', y: 'num' }, optional: { double: 'bool', right: 'bool' } },
  drag: { fields: { from: 'point', to: 'point' } },
  zoom: { fields: { x: 'num', y: 'num', w: 'num', h: 'num' } },
  look: { fields: {} },
  wait: { fields: { ms: 'num' } },
  handover: { fields: { why: 'text:question' } },
  ask_user: { fields: { question: 'text:question' } },
  done: { fields: { summary: 'text:summary' } },
  stuck: { fields: { reason: 'text:summary' } },
  // The phone's own (spec 2026-12-18 §4.3), at the end so the Mac's prompt stays what it was.
  swipe: { fields: { from: 'point', to: 'point' } },
  long_press: { fields: { id: 'id' } },
  back: { fields: {} },
  home: { fields: {} },
  recents: { fields: {} },
  notifications_shade: { fields: {} },
  quick_settings: { fields: {} },
};
const PHONE_ONLY = Object.freeze(['swipe', 'long_press', 'back', 'home', 'recents', 'notifications_shade', 'quick_settings']);
const GLOBAL_ACTIONS = Object.freeze(['back', 'home', 'recents', 'notifications_shade', 'quick_settings']);
// What each platform can do, in the order its prompt lists them. A step outside the list is refused ("This device cannot do X").
const MAC_ABILITIES = Object.freeze(Object.keys(ACTION_TYPES).filter((type) => !PHONE_ONLY.includes(type)));
const ABILITIES = Object.freeze({
  mac: MAC_ABILITIES,
  windows: Object.freeze(MAC_ABILITIES.filter((type) => type !== 'menu')),
  android: Object.freeze([
    'open_app', 'open_url', 'open_settings', 'type', 'click', 'long_press', 'set_value', 'toggle', 'pick', 'scroll', 'focus', 'click_at', 'swipe',
    'zoom', ...GLOBAL_ACTIONS, 'look', 'wait', 'handover', 'ask_user', 'done', 'stuck',
  ]),
});
// Actions only the version 2 prompt tells the AI about (version 1 keeps the prompt it always had).
const V2_ONLY = Object.freeze(['zoom']);
// After one of these the screen must be looked at again, so the steps after it are dropped (fast-agent spec §5.3.1).
const BATCH_ENDERS = Object.freeze(['open_app', 'open_url', 'open_file', 'open_settings', 'menu', 'look', 'zoom', 'wait', 'ask_user', 'handover', ...GLOBAL_ACTIONS]);
const MAX_BATCH = 5;

// The AI's own flag can only raise risk, so any truthy value counts (except the words for no).
const isRisky = (v) => Boolean(v) && !(typeof v === 'string' && ['false', 'no', '0'].includes(v.trim().toLowerCase()));
const cut = (value, max) => String(value).trim().slice(0, max);
const isNum = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

/** One field read by its kind: { value } or { error }. */
function readField(name, kind, raw) {
  const [base, limit] = kind.split(':');
  if (base === 'text') {
    if (typeof raw !== 'string' || !raw.trim()) return { error: `"${name}" must be text` };
    return { value: cut(raw, STEP_LIMITS[limit]) };
  }
  if (base === 'id') return typeof raw === 'string' && ID.test(raw) ? { value: raw } : { error: `"${name}" must be an element id like e12` };
  if (base === 'bool') return typeof raw === 'boolean' ? { value: raw } : { error: `"${name}" must be true or false` };
  if (base === 'num') return isNum(raw) ? { value: Math.round(Number(raw)) } : { error: `"${name}" must be a number` };
  if (base === 'dir') return SCROLL_DIRS.includes(raw) ? { value: raw } : { error: `"dir" must be one of ${SCROLL_DIRS.join(', ')}` };
  if (base === 'op') return FILE_OPS.includes(raw) ? { value: raw } : { error: `"op" must be one of ${FILE_OPS.join(', ')}` };
  if (base === 'point') {
    if (!raw || !isNum(raw.x) || !isNum(raw.y)) return { error: `"${name}" must be {"x": number, "y": number}` };
    return { value: { x: Math.round(Number(raw.x)), y: Math.round(Number(raw.y)) } };
  }
  if (base === 'list') {
    const items = Array.isArray(raw) ? raw.filter((t) => typeof t === 'string' && t.trim()).map((t) => cut(t, STEP_LIMITS.name)) : [];
    if (!items.length || items.length > STEP_LIMITS.menuItems) return { error: `"path" must be 1 to ${STEP_LIMITS.menuItems} menu titles` };
    return { value: items };
  }
  return { error: `"${name}" is not known` };
}

function parseStep(text, { abilities = MAC_ABILITIES } = {}) {
  const j = readJson(String(text || '').trim());
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, error: 'Reply with one JSON object only.' };
  const a = j.action;
  if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.type !== 'string') {
    return { ok: false, error: 'The reply needs an "action" with a "type".' };
  }
  const spec = Object.hasOwn(ACTION_TYPES, a.type) ? ACTION_TYPES[a.type] : null;
  if (!spec) return { ok: false, error: `There is no action "${cut(a.type, 40)}".` };
  if (!abilities.includes(a.type)) return { ok: false, error: `This device cannot do "${a.type}".` };
  const action = { type: a.type };
  for (const [name, kind] of Object.entries(spec.fields)) {
    const r = readField(name, kind, a[name]);
    if (r.error) return { ok: false, error: `${a.type}: ${r.error}.` };
    action[name] = r.value;
  }
  for (const [name, kind] of Object.entries(spec.optional || {})) {
    if (a[name] === undefined || a[name] === null || a[name] === '') continue;
    const r = readField(name, kind, a[name]);
    if (r.error) return { ok: false, error: `${a.type}: ${r.error}.` };
    action[name] = r.value;
  }
  if (action.type === 'wait') action.ms = Math.max(0, Math.min(action.ms, STEP_LIMITS.waitMs));
  if (action.type === 'zoom' && (action.x < 0 || action.y < 0 || action.w < 1 || action.h < 1)) {
    return { ok: false, error: 'zoom: "x" and "y" must be 0 or more, "w" and "h" above 0.' };
  }
  return {
    ok: true,
    say: typeof j.say === 'string' ? cut(j.say, STEP_LIMITS.say) : '',
    thought: typeof j.thought === 'string' ? cut(j.thought, STEP_LIMITS.thought) : '',
    risky: isRisky(j.risky),
    action,
  };
}

/** The action in a few words, for the log the AI reads on its next step. */
function describe(action) {
  const q = (s) => `"${String(s).slice(0, 80)}"`;
  switch (action.type) {
    case 'open_app': return `open_app ${q(action.name)}`;
    case 'open_url': return `open_url ${q(action.url)}`;
    case 'open_file': return `open_file ${q(action.path)}`;
    case 'open_settings': return `open_settings ${q(action.page)}`;
    case 'menu': return `menu ${q(action.path.join(' > '))}`;
    case 'keys': return `keys ${q(action.combo)}`;
    case 'type': return `type ${q(action.text)}${action.id ? ` into ${action.id}` : ''}`;
    case 'run': return `run ${q(action.command)}`;
    case 'files': return `files ${action.op} ${q(action.path)}${action.to ? ` to ${q(action.to)}` : ''}`;
    case 'set_value': return `set_value ${action.id} ${q(action.text)}`;
    case 'toggle': return `toggle ${action.id} ${action.on ? 'on' : 'off'}`;
    case 'pick': return `pick ${action.id} ${q(action.option)}`;
    case 'scroll': return `scroll ${action.dir}${action.id ? ` in ${action.id}` : ''}`;
    case 'click_at': return `click_at ${action.x},${action.y}`;
    case 'drag': return `drag ${action.from.x},${action.from.y} to ${action.to.x},${action.to.y}`;
    case 'swipe': return `swipe ${action.from.x},${action.from.y} to ${action.to.x},${action.to.y}`;
    case 'zoom': return `zoom ${action.x},${action.y} ${action.w}x${action.h}`;
    case 'wait': return `wait ${action.ms} ms`;
    case 'handover': return `handover ${q(action.why)}`;
    case 'ask_user': return `ask_user ${q(action.question)}`;
    default: return action.id ? `${action.type} ${action.id}` : action.type;
  }
}

const NO_STEPS = 'Reply with one JSON object per line, and nothing else.';
const CUT_OFF = 'A step was cut off or is not valid JSON.';
const PREFIX_BAD = Symbol('prefix');
const PREFIXED = 'Each step line must start with {, with no words before it.';
// A list marker or a fence in front of a step: "- ", "* ", "1. ", "2) ", "```json ".
const LEAD = /^(?:```[A-Za-z]*|[-*•]|\d{1,2}[.)])(?:\s+|(?=\{))/;

/** The reply without its <think>…</think> spans (a reasoning model's thoughts are never steps); an open one runs to the end. */
const withoutThink = (text) => text.replace(/<think>[\s\S]*?<\/think>/gi, ' ').replace(/<think>[\s\S]*$/i, '');

/** One step line read by parseStep, and for a grid AI checked to be on the grid. Same shape as parseStep's. */
function readStep(text, { abilities, grid }) {
  const step = parseStep(text, abilities ? { abilities } : undefined);
  if (step.ok && grid) {
    const why = gridError(step.action);
    if (why) return { ok: false, error: why };
  }
  return step;
}

/**
 * Reads a version 2 reply as it arrives, chunk by chunk (fast-agent spec §5.1, §12). `push(chunk)` and `end()` answer
 * the events found so far, in order: { step } (a valid step), { bad } (a JSON line that is not a valid step: it ends the
 * batch there) and { dropped: 1 } (a step line after the batch ended: past `max` steps, or after a bad line). Blank
 * lines, code fences and prose lines are skipped. A step may run over several lines: it is read when its braces close;
 * another line that opens with "{" cuts a broken one off.
 */
function createStepReader({ abilities, max = MAX_BATCH, grid = false } = {}) {
  let tail = ''; // the last line, until its end arrives
  let open = ''; // a step that has not closed yet
  let depth = 0;
  let inString = false;
  let escaped = false;
  let taken = 0;
  let dead = false; // a bad line came: the batch is over
  let thinking = false; // inside a <think> span

  const scan = (text) => {
    for (const ch of text) {
      if (escaped) escaped = false;
      else if (inString) {
        if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
    }
  };
  const reset = () => { open = ''; depth = 0; inString = false; escaped = false; };

  function finish(text, out) {
    if (dead || taken >= max) { out.push({ dropped: 1 }); return; }
    const step = text === null ? { ok: false, error: CUT_OFF } : text === PREFIX_BAD ? { ok: false, error: PREFIXED } : readStep(text, { abilities, grid });
    if (step.ok) { taken += 1; out.push({ step }); return; }
    dead = true;
    out.push({ bad: step.error });
  }

  /** A line without what is inside <think>…</think> (the span may run over many lines). */
  function visible(raw) {
    let rest = raw;
    let out = '';
    for (;;) {
      if (thinking) {
        const close = rest.search(/<\/think>/i);
        if (close < 0) return out;
        rest = rest.slice(close + 8);
        thinking = false;
      }
      const openAt = rest.search(/<think>/i);
      if (openAt < 0) return out + rest;
      out += `${rest.slice(0, openAt)} `;
      rest = rest.slice(openAt + 7);
      thinking = true;
    }
  }

  function onLine(line, out) {
    if (open) {
      // Inside a string a line may start with "{": it is text, not a new step.
      if (line.trim().startsWith('{') && !inString) { // the broken step never closed: it is bad, and this line starts again
        reset();
        finish(null, out);
      } else {
        open += `\n${line}`;
        scan(`\n${line}`);
        if (depth <= 0) { const done = open; reset(); finish(done, out); }
        return;
      }
    }
    let text = visible(line).trim();
    for (let n = 0; n < 3 && !text.startsWith('{') && LEAD.test(text); n += 1) text = text.replace(LEAD, '');
    if (!text.startsWith('{')) {
      // Words before a step would hide it, and the steps after it would run without it: that is a bad line.
      if (/\{\s*"|"action"/.test(text)) { reset(); finish(PREFIX_BAD, out); }
      return; // a blank line, a fence or prose
    }
    reset();
    scan(text);
    if (depth <= 0) finish(text, out);
    else open = text;
  }

  return {
    push(chunk) {
      const out = [];
      tail += String(chunk);
      const lines = tail.split('\n');
      tail = lines.pop();
      for (const l of lines) onLine(l, out);
      return out;
    },
    end() {
      const out = [];
      if (tail) { const l = tail; tail = ''; onLine(l, out); }
      if (open) { reset(); finish(null, out); }
      return out;
    },
  };
}

/**
 * The AI's whole reply as steps (version 2): the whole text as one JSON object first (a version 1 reply, or one step
 * written over several lines), else line by line (createStepReader). Answers { steps, dropped, error }: the valid steps
 * in order (at most `max`), how many step lines were dropped, and why the batch ended early (a bad JSON line), or null.
 * Never throws.
 */
function parseSteps(rawText, { abilities, max = MAX_BATCH, grid = false } = {}) {
  const text = withoutThink(String(rawText || ''));
  const whole = readJson(text.trim());
  if (whole && typeof whole === 'object' && !Array.isArray(whole)) {
    const step = readStep(String(text).trim(), { abilities, grid });
    return step.ok ? { steps: [step], dropped: 0, error: null } : { steps: [], dropped: 0, error: step.error };
  }
  const reader = createStepReader({ abilities, max, grid });
  const events = [...reader.push(`${text}\n`), ...reader.end()];
  const steps = events.filter((e) => e.step).map((e) => e.step);
  const bad = events.find((e) => e.bad);
  const dropped = events.filter((e) => e.dropped).length;
  const error = bad ? bad.bad : (steps.length ? null : NO_STEPS);
  return { steps, dropped, error };
}

module.exports = { ACTION_TYPES, FILE_OPS, SCROLL_DIRS, STEP_LIMITS, ABILITIES, MAC_ABILITIES, PHONE_ONLY, GLOBAL_ACTIONS, V2_ONLY, BATCH_ENDERS, MAX_BATCH, NO_STEPS, parseStep, parseSteps, createStepReader, describe };
