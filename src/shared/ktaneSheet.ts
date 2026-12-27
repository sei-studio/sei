/**
 * KTANE bomb sheet (261115): what the expert companion has written down about
 * the bomb in front of the player. The companion fills it through its own
 * bomb_notes() tool (src/main/ktane/ktanePrompts.ts); the app never parses the
 * player's words into it. It rides every turn as a short note at the end of
 * the prompt, because a voice call only sends the last few transcript rows and
 * a long bomb outlives them (serial number, batteries, Memory stages).
 *
 * Pure and shared: main applies tool calls with it, the renderer shows the
 * same object in the panel, and the eval harness uses it unchanged.
 */

export interface KtaneIndicator {
  label: string;
  /** null = the player named it but not whether its light is on. */
  lit: boolean | null;
}

export interface KtaneSheet {
  /** Bomb number in this session (1-based). */
  bomb: number;
  serial: string | null;
  batteries: number | null;
  /** null = not asked yet; [] = the player said there are none. */
  indicators: KtaneIndicator[] | null;
  ports: string[] | null;
  strikes: number;
  /** The module being worked on now (free text, the companion's own name for it). */
  module: string | null;
  /** Stage notes for the current module (Memory stages, wire counts, Simon flashes). */
  memo: string | null;
  /** Modules finished on this bomb, in order. */
  solved: string[];
  /** How this bomb ended, or null while it is running. Its facts are only for the panel then. */
  ended: 'defused' | 'exploded' | null;
  /**
   * This bomb began with a fact noted after the last one ended, not with
   * bomb: 'new'. Set until the next bomb_notes() call: a 'new' or an outcome
   * that arrives right behind the fact is a late word about the change of
   * bombs, not about this one.
   */
  autoStarted?: true;
}

export interface KtaneSessionTotals {
  bombs: number;
  defused: number;
  exploded: number;
  modulesSolved: number;
  strikes: number;
}

export function emptySheet(bomb = 1): KtaneSheet {
  return { bomb, serial: null, batteries: null, indicators: null, ports: null, strikes: 0, module: null, memo: null, solved: [], ended: null };
}

/** The bomb_notes() input, as the model sends it (every field optional). */
export interface BombNotesInput {
  serial?: unknown;
  batteries?: unknown;
  indicators?: unknown;
  ports?: unknown;
  strikes?: unknown;
  module?: unknown;
  memo?: unknown;
  solved?: unknown;
  bomb?: unknown;
}

export type BombOutcome = 'new' | 'defused' | 'exploded';

export interface ApplyResult {
  sheet: KtaneSheet;
  /** What changed, for the tool_result and analytics (field names only). */
  changed: string[];
  /** A bomb ended or a new one began in this call. Said once per bomb. */
  outcome: BombOutcome | null;
  /** The finished bomb's outcome was changed after it was reported. */
  corrected: 'defused' | 'exploded' | null;
  /** A module was marked solved in this call. */
  solvedModule: string | null;
}

const MAX_TEXT = 240;
// The memo also carries a maze route traced square by square.
const MAX_MEMO = 600;

function cleanText(v: unknown, max = MAX_TEXT): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

function cleanInt(v: unknown, lo: number, hi: number): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  const i = Math.round(n);
  return i < lo || i > hi ? null : i;
}

/** The unmodified game's indicator labels (EDGEWORK in ktaneManual.ts). */
const INDICATOR_LABELS = new Set(['SND', 'CLR', 'CAR', 'IND', 'FRQ', 'SIG', 'NSA', 'MSA', 'TRN', 'BOB', 'FRK']);
const UNLIT_WORDS = new Set(['UNLIT', 'OFF', 'NOT', "ISN'T", 'ISNT', 'DARK', 'FALSE']);
const LIT_WORDS = new Set(['LIT', 'ON', 'TRUE', 'BRIGHT', 'GLOWING']);

/**
 * The indicators named in a piece of text, with their lights: "lit FRK, unlit
 * CAR", "FRK (lit) CAR not lit", "FRK: on". A word before the first label
 * belongs to the labels after it, otherwise to the label before it. A light
 * nobody mentioned stays null: the button rules turn on it, so "unknown" must
 * never read as "unlit".
 */
function readIndicators(text: string): KtaneIndicator[] {
  const out: KtaneIndicator[] = [];
  const words = text.toUpperCase().replace(/[\u2018\u2019]/g, "'").match(/[A-Z][A-Z']*/g) ?? [];
  let before: boolean | null = null;
  let leads: boolean | null = null; // does the light come before its label here?
  let negated = false;
  for (const w of words) {
    if (INDICATOR_LABELS.has(w)) {
      leads ??= before !== null;
      out.push({ label: w, lit: leads ? before : null });
      negated = false;
      continue;
    }
    const unlit = UNLIT_WORDS.has(w);
    if (!unlit && !LIT_WORDS.has(w)) continue;
    // "not lit": the "lit" after a "not" says nothing new.
    const lit = !unlit && !negated;
    negated = unlit && w !== 'UNLIT' && w !== 'OFF';
    const last = out[out.length - 1];
    if (last && leads === false) last.lit = lit;
    else before = lit;
  }
  return out;
}

/** The tool's `lit` field: a boolean, or the same thing as a word. */
function readLit(v: unknown, label: string): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') return null;
  if (/^\s*(yes|no)\b/i.test(v)) return /yes/i.test(v);
  return readIndicators(`${v} ${label}`)[0]?.lit ?? null;
}

/** The tool's {label, lit}, or text in any shape (readIndicators). null = nothing usable was sent. */
function cleanIndicators(v: unknown): KtaneIndicator[] | null {
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list)) return null;
  if (!list.length) return [];
  const out: KtaneIndicator[] = [];
  let saidNone = false;
  for (const item of list.slice(0, 12)) {
    if (item && typeof item === 'object') {
      const o = item as { label?: unknown; lit?: unknown };
      const [read] = readIndicators(typeof o.label === 'string' ? o.label : '');
      if (!read) continue;
      const lit = readLit(o.lit, read.label);
      out.push({ label: read.label, lit: lit ?? read.lit });
    } else if (typeof item === 'string') {
      const read = readIndicators(item);
      if (!read.length && /\b(none|no|zero)\b/i.test(item)) saidNone = true;
      out.push(...read);
    }
  }
  return out.length || saidNone ? out : null;
}

/**
 * Letters and digits only. The letter O is read as a zero: the unmodified game
 * never puts an O in a serial number, and a zero is often said as "oh" (which
 * can also arrive as the word).
 */
function cleanSerial(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  return v.toUpperCase().replace(/\b(OH|ZERO)\b/g, '0').replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').slice(0, 12) || null;
}

function cleanPorts(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v
    .map((p) => cleanText(p, 24))
    .filter((p): p is string => !!p)
    .slice(0, 12);
}

/** Nothing is written on it: a bomb nobody has described yet. */
function isUntouched(s: KtaneSheet): boolean {
  return s.serial === null && s.batteries === null && s.indicators === null && s.ports === null && s.strikes === 0 && !s.module && !s.memo && !s.solved.length;
}

/** The player started another bomb from the panel. An untouched sheet is already one. */
export function nextBomb(prev: KtaneSheet): KtaneSheet {
  return prev.ended === null && isUntouched(prev) ? prev : emptySheet(prev.bomb + 1);
}

/** A fact that can only be about a bomb in front of the player (strikes and solved can be a late word about the last one). */
function describesNewBomb(prev: KtaneSheet, input: BombNotesInput, serial: string | null, bomb: string | null): boolean {
  if (input.solved === true || input.solved === 'true' || (serial && serial === prev.serial)) return false;
  if (serial !== null) return true;
  // The ending said again with its facts ("defused, two batteries, one strike").
  if (bomb === 'defused' || bomb === 'exploded') return false;
  return (
    cleanInt(input.batteries, 0, 20) !== null ||
    cleanIndicators(input.indicators) !== null ||
    cleanPorts(input.ports) !== null ||
    cleanText(input.module, 40) !== null ||
    cleanText(input.memo, MAX_MEMO) !== null
  );
}

/** How many characters have to be changed, added or dropped to turn one into the other. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length];
}

/**
 * Two whole serial numbers with little in common: another bomb, though nobody
 * said the last one was over. One to three characters apart, or not six long,
 * is the same serial read or heard better.
 */
function isAnotherSerial(before: string | null, after: string | null): boolean {
  return before?.length === 6 && after?.length === 6 && editDistance(before, after) >= 4;
}

/** No bomb is described, played and over in less: until then an ending or a "new" is a late word about the last one. */
const BOMB_MIN_MS = 60_000;

/**
 * Apply one bomb_notes() call. Pure; never throws on bad input. `bombAgeMs` is
 * how long the bomb on the sheet has been the current one.
 *
 * When a bomb ends (261227): the sheet is marked and kept for the panel, and
 * the first fact after that starts a clean one, because the companion often
 * does not say bomb: 'new'. What still belongs to the finished bomb (its
 * outcome again, a last strike or solve, its own serial number) stays on it.
 */
export function applyBombNotes(prev: KtaneSheet, input: BombNotesInput, bombAgeMs = 0): ApplyResult {
  let sheet: KtaneSheet = { ...prev, solved: [...prev.solved] };
  delete sheet.autoStarted;
  const changed: string[] = [];
  let outcome: BombOutcome | null = null;
  let corrected: ApplyResult['corrected'] = null;
  let solvedModule: string | null = null;

  const bomb = typeof input.bomb === 'string' ? input.bomb.toLowerCase() : null;
  const serial = cleanSerial(input.serial);
  const justStarted = prev.autoStarted === true && bombAgeMs < BOMB_MIN_MS;
  if (bomb === 'new') {
    // The serial number she already wrote down is this bomb, said again.
    const same = prev.ended === null && serial !== null && serial === prev.serial;
    const late = same || (justStarted && !serial);
    if (!late && nextBomb(prev) !== prev) {
      // A fresh bomb: everything about the old one is gone.
      outcome = 'new';
      sheet = emptySheet(prev.bomb + 1);
      changed.push('bomb');
    }
  } else if (
    prev.ended !== null
      ? describesNewBomb(prev, input, serial, bomb)
      : bomb === null && bombAgeMs >= BOMB_MIN_MS && isAnotherSerial(prev.serial, serial)
  ) {
    outcome = 'new';
    sheet = { ...emptySheet(prev.bomb + 1), autoStarted: true };
    changed.push('bomb');
  } else if (bomb === 'defused' || bomb === 'exploded') {
    const late = prev.ended === null && (justStarted || (prev.bomb > 1 && isUntouched(prev)));
    if (!late && prev.ended !== bomb) {
      if (prev.ended === null) outcome = bomb;
      else corrected = bomb;
      sheet.ended = bomb;
      changed.push('bomb');
    }
  }

  if (serial) {
    sheet.serial = serial;
    changed.push('serial');
  }
  const batteries = cleanInt(input.batteries, 0, 20);
  if (batteries !== null) {
    sheet.batteries = batteries;
    changed.push('batteries');
  }
  const indicators = cleanIndicators(input.indicators);
  if (indicators) {
    sheet.indicators = indicators;
    changed.push('indicators');
  }
  const ports = cleanPorts(input.ports);
  if (ports) {
    sheet.ports = ports;
    changed.push('ports');
  }
  const strikes = cleanInt(input.strikes, 0, 9);
  if (strikes !== null) {
    sheet.strikes = strikes;
    changed.push('strikes');
  }
  const module = cleanText(input.module, 40);
  if (module && module.toLowerCase() !== (sheet.module ?? '').toLowerCase()) {
    // Moving to another module drops the old module's stage notes.
    sheet.module = module.toLowerCase();
    sheet.memo = null;
    changed.push('module');
  }
  if (input.memo !== undefined) {
    sheet.memo = cleanText(input.memo, MAX_MEMO);
    changed.push('memo');
  }
  if (input.solved === true || input.solved === 'true') {
    solvedModule = sheet.module ?? 'module';
    sheet.solved.push(solvedModule);
    sheet.module = null;
    sheet.memo = null;
    changed.push('solved');
  }
  return { sheet, changed, outcome, corrected, solvedModule };
}

function yesNoUnknown<T>(v: T | null, render: (v: T) => string): string {
  return v === null ? 'not asked yet' : render(v);
}

/** The per-turn note: the companion's own notes, read back to it. */
export function renderSheetNote(s: KtaneSheet): string {
  if (s.ended) {
    return (
      `[your bomb notes, bomb ${s.bomb} is over: ${s.ended}] What you wrote about it no longer counts. ` +
      `The next bomb has its own serial number, batteries, indicators and ports, and starts with no strikes, so ask for them again.`
    );
  }
  const lines = [
    `[your bomb notes, bomb ${s.bomb}] serial: ${s.serial ?? 'not asked yet'}. batteries: ${yesNoUnknown(s.batteries, String)}. ` +
      `indicators: ${yesNoUnknown(s.indicators, (l) => (l.length ? l.map((i) => (i.lit === null ? `${i.label} (lit or unlit not known)` : `${i.lit ? 'lit' : 'unlit'} ${i.label}`)).join(', ') : 'none'))}. ` +
      `ports: ${yesNoUnknown(s.ports, (p) => (p.length ? p.join(', ') : 'none'))}. strikes: ${s.strikes}.`,
    `working on: ${s.module ?? 'nothing yet'}${s.memo ? `. your notes: ${s.memo}` : ''}. solved: ${s.solved.length ? s.solved.join(', ') : 'none'}.`,
  ];
  return lines.join('\n');
}
