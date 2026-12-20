/**
 * 261220 (backseat q6, memory angle): running notes for ONE share, so a long
 * session stays consistent after its lines scroll out of the verbatim window.
 *
 * The problem. A look sees the system prompt, MEMORY.md (real-life facts, not
 * the screen) and a verbatim window of 12 to 24 chat rows (RECENT_CAP,
 * anchored). At two to three lines a minute that window covers six to eight
 * minutes. When it re-anchors, everything older is gone: the names she used,
 * what the player told her at the start, which boss they already beat, the
 * joke she already made. The chat bridge summary does not help mid-share,
 * because it only folds when a share ends (foldIfDue in endBackseatSession).
 * So a ten minute share asked "what did I say I was trying to do?" had no way
 * to answer (offline: "I don't know about any bet", about a bet the player
 * had described at minute 0), and a frame seen again was named fresh.
 *
 * The design is the MemGPT shape (recursive summary of the evicted tail; see
 * docs/agents/backseat.md) scaled down to one share, with the stable facts
 * kept apart from the momentary ones:
 *   - scenes: the share's window titles over time. Deterministic, free. The
 *     stable "what are we watching" fact, and the answer to "what was that
 *     other game".
 *   - said: the player's own rows that left the window, VERBATIM (shortened).
 *     What the player told her is the thing they ask about later, and a
 *     summarizer that rewords it is how a wrong name or bet gets invented.
 *   - summary: short notes written by one text-only call over the rows that
 *     just left the window (new = f(old notes, evicted rows)): names in use
 *     (her guesses marked), what happened, and what she already said. Nothing
 *     is folded while it is still verbatim above, so a share that never
 *     outgrows the window makes no extra call and sends no extra text.
 *   - pending: her evicted lines the fold has not taken in yet, shown verbatim
 *     (shortened) so nothing is missing while the fold runs or after it fails.
 *
 * Cost. The block sits at the head of the message window, inside the cached
 * prefix, and changes only when the window re-anchors (a cache miss that
 * already happens), when a fold lands, or when the window title changes. The
 * fold is one text-only call of about 1k tokens per re-anchor (every 12 rows).
 *
 * Self-correction. The block says the screen right now wins over the notes,
 * and the fold keeps only the corrected name when a later line or the player
 * corrected one. A game switch does not erase the notes (the player may ask
 * about the other game); the title timeline marks which scene is current.
 *
 * Pure except runSessionFold, which takes the model call as a parameter.
 */
import type { ChatMessage } from '../../shared/ipc';

export interface NoteRow {
  ts: number;
  who: 'player' | 'you';
  text: string;
}

export interface SceneMark {
  at: number;
  label: string;
}

export interface SessionNotes {
  startedAt: number;
  scenes: SceneMark[];
  /** The player's evicted rows, verbatim, newest last (capped at SAID_MAX). */
  said: NoteRow[];
  /** Folded notes (the fold's own text), '' before the first fold lands. */
  summary: string;
  /** Her evicted rows not in `summary` yet (the player's go to `said` and here). */
  pending: NoteRow[];
  /** Newest row ts already taken; evictRows skips older rows. */
  takenThrough: number;
  /** A fold call is running (one at a time). */
  folding: boolean;
}

/** Window titles kept in the timeline. The first one is always kept. */
export const SCENES_MAX = 6;
/** Player rows kept verbatim. */
export const SAID_MAX = 10;
/** Characters a row keeps in the block (the fold sees the full text). */
export const ROW_CHARS = 200;
/** Pending rows kept at most; older ones are dropped if folds keep failing. */
export const PENDING_MAX = 24;
/** The fold's output cap. The notes are asked for in under 100 words. */
export const SESSION_FOLD_MAX_TOKENS = 360;
/** Longest summary kept (a fold that ignores the length is cut at a line). */
export const SUMMARY_MAX_CHARS = 900;

export function createSessionNotes(startedAt: number): SessionNotes {
  return { startedAt, scenes: [], said: [], summary: '', pending: [], takenThrough: startedAt - 1, folding: false };
}

/** Record the share's current window title. Returns true when the timeline changed. */
export function noteScene(n: SessionNotes, label: string | undefined | null, at: number): boolean {
  const l = (label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!l) return false;
  const last = n.scenes[n.scenes.length - 1];
  if (last && last.label === l) return false;
  n.scenes.push({ at, label: l });
  if (n.scenes.length > SCENES_MAX) n.scenes.splice(1, n.scenes.length - SCENES_MAX);
  return true;
}

/**
 * Rows that left the verbatim window. Only this share's own spoken rows count
 * (older chat is the bridge summary's job), each row once.
 */
export function evictRows(n: SessionNotes, rows: readonly ChatMessage[]): number {
  let added = 0;
  for (const m of rows) {
    if (m.role !== 'user' && m.role !== 'companion') continue;
    if (!Number.isFinite(m.ts) || m.ts <= n.takenThrough) continue;
    const text = (m.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const r: NoteRow = { ts: m.ts, who: m.role === 'user' ? 'player' : 'you', text };
    if (r.who === 'player') n.said.push(r);
    n.pending.push(r);
    n.takenThrough = m.ts;
    added++;
  }
  if (n.said.length > SAID_MAX) n.said.splice(0, n.said.length - SAID_MAX);
  if (n.pending.length > PENDING_MAX) n.pending.splice(0, n.pending.length - PENDING_MAX);
  return added;
}

/** Whole minutes since the share started, for the notes' time marks. */
export function minuteOf(n: SessionNotes, ts: number): number {
  return Math.max(0, Math.floor((ts - n.startedAt) / 60_000));
}

/** The tail line that lets the notes' minute marks be read against now. */
export function shareMinuteNote(n: SessionNotes, now: number): string {
  return `This is minute ${minuteOf(n, now)} of the screen share.`;
}

function sceneLine(n: SessionNotes): string {
  return n.scenes
    .map((sc, i) => `minute ${minuteOf(n, sc.at)}: "${sc.label}"${i === n.scenes.length - 1 ? ' (current)' : ''}`)
    .join('; ');
}

/** The window title showing when a row was said. */
function sceneAt(n: SessionNotes, ts: number): string {
  let label = '';
  for (const sc of n.scenes) if (sc.at <= ts) label = sc.label;
  return label;
}

function rowLine(n: SessionNotes, r: NoteRow, playerName: string, max = 0): string {
  const who = r.who === 'player' ? playerName || 'The player' : 'You';
  const text = max && r.text.length > max ? `${r.text.slice(0, max - 3).trimEnd()}...` : r.text;
  const scene = sceneAt(n, r.ts);
  return `minute ${minuteOf(n, r.ts)}${scene ? `, on "${scene}"` : ''}, ${who}: ${text}`;
}

/**
 * The block that leads the message window, or '' when it would add nothing
 * (no rows have left the window and the share has shown one title only).
 */
export function sessionNotesBlock(n: SessionNotes, playerName: string): string {
  const hasPast = !!n.summary || n.pending.length > 0 || n.said.length > 0;
  if (!hasPast && n.scenes.length < 2) return '';
  const who = playerName || 'the player';
  const parts: string[] = [
    `[Your notes from earlier in this screen share. The conversation shown after this starts later, so these ` +
      `notes are how you know what was said and seen before it. Keep using the same names, and do not make the ` +
      `same remark or joke again. If ${who} asks about earlier, answer from these notes. The screen right now ` +
      `wins over the notes: a different game, a new place, a death or a new round means the notes are about ` +
      `the past, and if the screen shows one of your earlier guesses was wrong, go with the screen.]`,
  ];
  if (n.scenes.length) parts.push(`Window titles during this share: ${sceneLine(n)}.`);
  if (n.said.length) {
    parts.push(`What ${who} said earlier, in their words:\n${n.said.map((r) => rowLine(n, r, playerName, ROW_CHARS)).join('\n')}`);
  }
  if (n.summary) parts.push(`Notes:\n${n.summary}`);
  const mine = n.pending.filter((r) => r.who === 'you');
  if (mine.length) {
    parts.push(
      `${n.summary ? 'Your lines not in the notes yet' : 'Your lines from earlier'}:\n` +
        mine.map((r) => rowLine(n, r, playerName, ROW_CHARS)).join('\n'),
    );
  }
  return parts.join('\n\n');
}

/**
 * Put the block at the head of a toMessages() result. The first message is
 * always a user turn there, so the block joins it as its own leading text
 * block (appendOnly shape) and the alternation is untouched.
 */
export function prependSessionNotes(
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>,
  block: string,
): void {
  if (!block) return;
  const first = messages[0];
  if (!first || first.role !== 'user') {
    messages.unshift({ role: 'user', content: [{ type: 'text', text: block }] });
    return;
  }
  const rest = typeof first.content === 'string' ? [{ type: 'text', text: first.content }] : (first.content as unknown[]);
  first.content = [{ type: 'text', text: `${block}\n\n` }, ...rest];
}

/** The fold request: a fixed system text and one user message. */
export function sessionFoldRequest(
  n: SessionNotes,
  args: { name: string; playerName: string; rows: readonly NoteRow[] },
): { system: string; user: string } {
  const who = args.playerName || 'the player';
  const system =
    `You keep short running notes for ${args.name}, a companion who is watching ${who}'s screen with them during ` +
    `a screen share and talking about it. Older lines of their conversation drop out of ${args.name}'s view, and ` +
    `these notes are all ${args.name} will have of them. Write in plain short lines, addressed to ${args.name} as ` +
    `"you". Write only what the lines say. Never add a detail that is not in them.`;
  const user = [
    `Notes so far:\n${n.summary || '(none yet)'}`,
    `Lines that just dropped out of view, oldest first, with the window that was showing:\n` +
      args.rows.map((r) => rowLine(n, r, args.playerName)).join('\n'),
    `Rewrite the notes so they also cover these lines. Keep what still matters from the old notes. Use three ` +
      `parts and at most 100 words in total. ${who}'s own words are kept separately, so do not copy them; use ` +
      `them only to get names and events right.\n` +
      `Names: at most 4 lines. Who or what was called what, by whom, and in which game. Add "your guess" when ` +
      `the name came only from you reading the screen. When a later line or ${who} corrected a name, keep only ` +
      `the corrected one. Leave out things that were never given a name.\n` +
      `Happened: at most 5 lines, oldest first, each starting with its minute and game as the lines show them. ` +
      `Merge small events into one line.\n` +
      `Already said: ONE line listing the remarks, jokes and questions you already made, two or three words ` +
      `each, separated by commas, so you do not repeat them.\n` +
      `Write the notes only, with no heading or comment before or after them.`,
  ].join('\n\n');
  return { system, user };
}

/** Clean the fold's text into the stored summary ('' when unusable). */
export function cleanFoldText(text: string, cutOff = false): string {
  let t = (text ?? '').replace(/\r/g, '').trim();
  t = t.replace(/^```\w*\n?/, '').replace(/\n?```$/, '').trim();
  // A fold stopped by its token cap ends mid-line; that line is dropped.
  if (cutOff && t.includes('\n')) t = t.slice(0, t.lastIndexOf('\n')).trim();
  if (t.length > SUMMARY_MAX_CHARS) {
    const cut = t.slice(0, SUMMARY_MAX_CHARS);
    const nl = cut.lastIndexOf('\n');
    t = (nl > SUMMARY_MAX_CHARS / 2 ? cut.slice(0, nl) : cut).trim();
  }
  return t;
}

/** Whether a fold should start now. */
export function foldDue(n: SessionNotes): boolean {
  return !n.folding && n.pending.length > 0;
}

/**
 * Fold the pending rows into the summary with one text-only call. Rows that
 * arrive while it runs stay pending for the next fold. A failed or empty fold
 * leaves everything pending (still shown verbatim). Returns true when the
 * summary changed.
 */
export async function runSessionFold(
  n: SessionNotes,
  args: { name: string; playerName: string },
  call: (req: { system: string; user: string; maxTokens: number }) => Promise<{ text: string; cutOff?: boolean }>,
): Promise<boolean> {
  if (!foldDue(n)) return false;
  n.folding = true;
  const rows = n.pending.slice();
  try {
    const req = sessionFoldRequest(n, { ...args, rows });
    const out = await call({ ...req, maxTokens: SESSION_FOLD_MAX_TOKENS });
    const text = cleanFoldText(out.text, out.cutOff === true);
    if (!text) return false;
    n.summary = text;
    const last = rows[rows.length - 1];
    n.pending = n.pending.filter((r) => r.ts > last.ts);
    return true;
  } catch {
    return false;
  } finally {
    n.folding = false;
  }
}
