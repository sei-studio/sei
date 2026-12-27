/**
 * Keep Talking and Nobody Explodes, expert mode (261115). Contract in
 * src/shared/ktaneIpc.ts, design in docs/design/ktane-companion-261115.md.
 *
 * A session is a flag on a character plus the bomb sheet. While it is on,
 * every chat and call turn for that character (chatService) carries:
 *   - the KTANE contract and the compact manual in the cached system prompt
 *     (ktaneStableFor -> buildSystemBlocks extraStable),
 *   - the bomb_notes tool (ktaneToolFor), answered by applyKtaneNotes,
 *   - the sheet plus a one-line voice cue after the cache breakpoint
 *     (ktaneTurnNote),
 *   - thinking where the provider can (ktaneLlmOptions, ktaneModel.ts), so the
 *     companion works the manual out silently instead of out loud on the call.
 * So the voice stack, memory, the credit wall and the persona are the call's
 * own; this file adds only the session, its analytics and its play row.
 *
 * Continuity: IN is the normal chat prompt. OUT is remember() (already on
 * every chat and call turn) plus ONE play row at the end choke point
 * (endKtaneSession) and the fold.
 */
import { randomUUID } from 'node:crypto';
import { getCharacter } from '../characterStore';
import { companionLanguageFor } from '../companionLanguage';
import { loadConfig } from '../configStore';
import { foldIfDue } from '../chat/continuity';
import * as chatStore from '../chat/chatStore';
import { playSummaryText } from '../chat/playSummary';
import { accountSwitchingError, beginSessionStart, trackScopedWrite } from '../profile/scopeBarrier';
import { loadAnalytics } from '../lazyAnalytics';
import { applyBombNotes, emptySheet, nextBomb, type BombNotesInput, type KtaneSheet, type KtaneSessionTotals } from '../../shared/ktaneSheet';
import { KTANE_ERR_SHARING, type KtaneEndReason, type KtaneState } from '../../shared/ktaneIpc';
import { setKtaneLive } from './ktaneLive';
import { ktaneCallShape, type KtaneCallShape } from './ktaneModel';
import type { ChatMessage } from '../../shared/ipc';
import type { LlmToolDef } from '../llm/types';
import {
  BOMB_NOTES_RESULT,
  BOMB_NOTES_TOOL,
  ktaneBystanderNote,
  ktaneStableBlock,
  ktaneTurnTail,
} from './ktanePrompts';

/** The game's name in the play row and the catalog. */
export const KTANE_GAME_NAME = 'Keep Talking and Nobody Explodes';

/**
 * No turn for this long ends the session ('idle'), timed to the last turn, so
 * a panel left open overnight is not an eight-hour bomb.
 */
export const KTANE_IDLE_MS = 20 * 60_000;
/**
 * The same after a hang-up (261227). A bomb played on a call is over with the
 * call, and until the session ends every chat turn carries the manual and thinks.
 */
export const KTANE_HANGUP_IDLE_MS = 3 * 60_000;

export interface KtaneDeps {
  pushState: (state: KtaneState) => void;
  pushChatMessage: (characterId: string, message: ChatMessage) => void;
  /** 261227: the player's screen is shared (Backseat). A bomb session does not start then. */
  isSharing?: () => boolean;
  /** 261227: the AI model the turns run on, for the panel's one-time notice. */
  activeModel?: () => Promise<{ kind: string; model: string }>;
}

interface Session {
  characterId: string;
  /** Her name, as the other companions on a call know her. */
  name: string;
  /** Whether her model works things out before it speaks (ktaneModel.ts). */
  modelThinks: boolean;
  startedAt: number;
  lastActivityAt: number;
  sheet: KtaneSheet;
  /** When the current bomb started (for ktane_bomb_ended). */
  bombStartedAt: number;
  totals: KtaneSessionTotals;
  /** The call this was played on hung up and nobody has called again. */
  hungUp: boolean;
  turns: number;
  voiceTurns: number;
  failedTurns: number;
  lastErrorClass: string | null;
  silentTurns: number;
  notesCalls: number;
  /** ms from the player's line to the first spoken/sent line, per answered turn. */
  firstLineMs: number[];
  thinkingTurns: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const sessions = new Map<string, Session>();
let deps: KtaneDeps | null = null;

export function initKtaneService(d: KtaneDeps): void {
  deps = d;
}

function stateOf(s: Session, active = true): KtaneState {
  return {
    characterId: s.characterId,
    active,
    startedAt: s.startedAt,
    sheet: { ...s.sheet, solved: [...s.sheet.solved], indicators: s.sheet.indicators ? [...s.sheet.indicators] : null },
    totals: { ...s.totals },
    modelThinks: s.modelThinks,
  };
}

function push(s: Session, active = true): void {
  try {
    deps?.pushState(stateOf(s, active));
  } catch {
    /* renderer gone */
  }
}

function capture(event: string, props: Record<string, unknown>): void {
  void loadAnalytics()
    .then((a) => a.capture(event, props))
    .catch(() => {
      /* analytics is never load-bearing */
    });
}

function armIdle(s: Session): void {
  if (s.idleTimer) clearTimeout(s.idleTimer);
  s.idleTimer = setTimeout(() => void endKtaneSession(s.characterId, 'idle'), s.hungUp ? KTANE_HANGUP_IDLE_MS : KTANE_IDLE_MS);
  (s.idleTimer as { unref?: () => void }).unref?.();
}

// ── Queries chatService makes on every turn ─────────────────────────────────

export function isKtaneActive(characterId: string): boolean {
  return sessions.has(characterId);
}

export function getKtaneState(characterId: string): KtaneState | null {
  const s = sessions.get(characterId);
  return s ? stateOf(s) : null;
}

/** The cached-region block (contract + manual), or undefined with no session. */
export function ktaneStableFor(characterId: string): string | undefined {
  return sessions.has(characterId) ? ktaneStableBlock() : undefined;
}

/** The expert among the other companions on this call, by name (a call turn knows its peers by name). */
function expertAmong(peers: readonly string[] | undefined): Session | undefined {
  if (!peers?.length) return undefined;
  for (const s of sessions.values()) if (peers.includes(s.name)) return s;
  return undefined;
}

/**
 * The per-turn note (uncached tail): the expert's own bomb notes, or for
 * someone else on the same call who has the manual (261227). '' otherwise.
 */
export function ktaneTurnNote(characterId: string, peers?: readonly string[]): string {
  const s = sessions.get(characterId);
  if (s) return ktaneTurnTail(s.sheet);
  const expert = expertAmong(peers);
  return expert ? ktaneBystanderNote(expert.name) : '';
}

/** A bomb is running (not over and waiting for the next) with this companion or with someone on the call with her. */
export function isBombOnCall(characterId: string, peers?: readonly string[]): boolean {
  const s = sessions.get(characterId) ?? expertAmong(peers);
  return s !== undefined && s.sheet.ended === null;
}

export function ktaneToolFor(characterId: string): LlmToolDef | null {
  return sessions.has(characterId) ? (BOMB_NOTES_TOOL as unknown as LlmToolDef) : null;
}

/**
 * How the player's turn is sent while a session is on (ktaneModel.ts). null =
 * no session. Also keeps the panel honest when the player switches models.
 */
export function ktaneLlmOptions(characterId: string, llm: { kind: string; model: string }): KtaneCallShape | null {
  const s = sessions.get(characterId);
  if (!s) return null;
  const shape = ktaneCallShape(llm);
  if (s.modelThinks !== shape.thinks) {
    s.modelThinks = shape.thinks;
    push(s);
  }
  return shape;
}

function noteBombStarted(s: Session): void {
  s.totals.bombs += 1;
  s.bombStartedAt = Date.now();
}

/** Apply one bomb_notes() call; returns the tool_result text. */
export function applyKtaneNotes(characterId: string, input: unknown): string {
  const s = sessions.get(characterId);
  if (!s) return 'There is no bomb session right now; nothing was noted.';
  const r = applyBombNotes(s.sheet, (input ?? {}) as BombNotesInput, Date.now() - s.bombStartedAt);
  s.notesCalls += 1;
  s.lastActivityAt = Date.now();
  const prev = s.sheet;
  s.sheet = r.sheet;
  // A new bomb starts from no strikes.
  const strikesBefore = r.outcome === 'new' ? 0 : prev.strikes;
  if (r.sheet.strikes > strikesBefore) s.totals.strikes += r.sheet.strikes - strikesBefore;
  if (r.solvedModule) s.totals.modulesSolved += 1;
  if (r.outcome === 'defused' || r.outcome === 'exploded') {
    if (r.outcome === 'defused') s.totals.defused += 1;
    else s.totals.exploded += 1;
    capture('ktane_bomb_ended', {
      character_id: characterId,
      outcome: r.outcome,
      bomb: prev.bomb,
      modules_solved: r.sheet.solved.length,
      strikes: r.sheet.strikes,
      bomb_ms: Date.now() - s.bombStartedAt,
    });
  } else if (r.outcome === 'new') {
    noteBombStarted(s);
  } else if (r.corrected) {
    // Already reported; only the counts for the panel and the session follow.
    s.totals.defused += r.corrected === 'defused' ? 1 : -1;
    s.totals.exploded += r.corrected === 'exploded' ? 1 : -1;
  }
  push(s);
  return BOMB_NOTES_RESULT;
}

/** Every bomb_notes call in a response (turn kinds that run no tool loop). */
export function applyKtaneNotesFromContent(characterId: string, content: ReadonlyArray<{ type?: string; name?: string; input?: unknown }>): void {
  if (!sessions.has(characterId)) return;
  for (const b of content) if (b.type === 'tool_use' && b.name === BOMB_NOTES_TOOL.name) applyKtaneNotes(characterId, b.input);
}

/**
 * One player turn finished (chatService, player turns only). `firstLineMs` is
 * the player's line to the first companion line; null = nothing was said.
 */
export function noteKtaneTurn(
  characterId: string,
  t: { voice: boolean; firstLineMs: number | null; thinking: boolean; errorClass?: string | null },
): void {
  const s = sessions.get(characterId);
  if (!s) return;
  s.turns += 1;
  if (t.voice) s.voiceTurns += 1;
  if (t.thinking) s.thinkingTurns += 1;
  s.lastActivityAt = Date.now();
  armIdle(s);
  if (t.errorClass) {
    s.failedTurns += 1;
    s.lastErrorClass = t.errorClass;
  } else if (t.firstLineMs === null) {
    s.silentTurns += 1;
  } else {
    s.firstLineMs.push(t.firstLineMs);
    // Funnel: the first answered turn of a session, and how long it took.
    if (s.firstLineMs.length === 1) {
      capture('ktane_first_reply', { character_id: characterId, first_line_ms: t.firstLineMs, voice: t.voice });
    }
  }
}

/**
 * A call with this companion opened or ended (ipc.ts, voice:call-state). The
 * only thing that moves the shorter idle window: a turn does not say that a
 * call is open, because one she was still thinking about finishes after the
 * player has hung up.
 */
export function noteKtaneCallState(characterId: string, open: boolean): void {
  const s = sessions.get(characterId);
  if (!s) return;
  s.hungUp = !open;
  armIdle(s);
}

/**
 * The window closed, reloaded or crashed (index.ts, sweepVoiceCalls): the call
 * and the panel went with it, and no hang-up report comes. Counts as a hang-up
 * for every session; a new call or opening the panel again undoes it.
 */
export function noteKtaneWindowGone(): void {
  for (const id of [...sessions.keys()]) noteKtaneCallState(id, false);
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/** The panel was opened (funnel step before a start). */
export function noteKtanePanelOpened(characterId: string): void {
  const s = sessions.get(characterId);
  if (s) noteKtaneCallState(characterId, true);
  capture('ktane_panel_opened', { character_id: characterId, live: s !== undefined });
}

export async function startKtaneSession(characterId: string, opts: { onCall?: boolean } = {}): Promise<KtaneState> {
  const existing = sessions.get(characterId);
  if (existing) return stateOf(existing);
  // 260926: no session may start across an account switch (scopeBarrier).
  const guard = beginSessionStart();
  const character = await getCharacter(characterId);
  if (!character) throw new Error('Character not found');
  if (!guard.stillValid()) throw accountSwitchingError();
  // Best effort: a turn corrects it (ktaneLlmOptions).
  const model = await deps?.activeModel?.().catch(() => null);
  if (!guard.stillValid()) throw accountSwitchingError();
  if (sessions.has(characterId)) return stateOf(sessions.get(characterId)!);
  if (deps?.isSharing?.()) throw new Error(KTANE_ERR_SHARING);
  const now = Date.now();
  // 261227: one player, one bomb, one expert.
  for (const id of [...sessions.keys()]) void endKtaneSession(id, 'replaced');
  const s: Session = {
    characterId,
    name: character.name,
    modelThinks: model ? ktaneCallShape(model).thinks : true,
    startedAt: now,
    lastActivityAt: now,
    sheet: emptySheet(1),
    bombStartedAt: now,
    totals: { bombs: 1, defused: 0, exploded: 0, modulesSolved: 0, strikes: 0 },
    hungUp: false,
    turns: 0,
    voiceTurns: 0,
    failedTurns: 0,
    lastErrorClass: null,
    silentTurns: 0,
    notesCalls: 0,
    firstLineMs: [],
    thinkingTurns: 0,
    idleTimer: null,
  };
  sessions.set(characterId, s);
  setKtaneLive(characterId, true);
  armIdle(s);
  push(s);
  capture('ktane_session_started', { character_id: characterId, on_call: opts.onCall === true });
  return stateOf(s);
}

/** The player started another bomb from the panel. */
export function newKtaneBomb(characterId: string): KtaneState | null {
  const s = sessions.get(characterId);
  if (!s) return null;
  const next = nextBomb(s.sheet);
  if (next !== s.sheet) {
    s.sheet = next;
    noteBombStarted(s);
  }
  s.lastActivityAt = Date.now();
  armIdle(s);
  push(s);
  return stateOf(s);
}

function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

/** The single end choke point. Idempotent. */
export function endKtaneSession(characterId: string, reason: KtaneEndReason): Promise<void> {
  const s = sessions.get(characterId);
  if (!s) return Promise.resolve();
  sessions.delete(characterId);
  setKtaneLive(characterId, false);
  if (s.idleTimer) clearTimeout(s.idleTimer);
  // An idle end counts the time actually played, not the idle tail.
  const endAt = reason === 'idle' ? s.lastActivityAt : Date.now();
  const durationMs = Math.max(0, endAt - s.startedAt);
  push(s, false);
  const p50 = percentile(s.firstLineMs, 50);
  const p90 = percentile(s.firstLineMs, 90);
  // duration_ms is the load-bearing key (analytics SESSION_EVENTS). Shape only.
  capture('ktane_session_ended', {
    character_id: characterId,
    duration_ms: durationMs,
    reason,
    bombs: s.totals.bombs,
    defused: s.totals.defused,
    exploded: s.totals.exploded,
    modules_solved: s.totals.modulesSolved,
    strikes: s.totals.strikes,
    turns: s.turns,
    voice_turns: s.voiceTurns,
    thinking_turns: s.thinkingTurns,
    notes_calls: s.notesCalls,
    silent_turns: s.silentTurns,
    failed_turns: s.failedTurns,
    ...(s.lastErrorClass ? { last_error_class: s.lastErrorClass } : {}),
    ...(p50 !== null ? { first_line_p50_ms: p50, first_line_p90_ms: p90 } : {}),
  });
  // 261107 (O2 reach): like chess and Draw!, no "next time" check runs here (a
  // call that went with the bomb runs its own); say so once per session.
  void import('../playerEndNextStep')
    .then((m) => m.reportNextStepNotRun({ characterId, surface: 'ktane', outcome: 'not_covered', endReason: reason, durationMs }, capture))
    .catch(() => {});
  // A deleted character has no thread to write to.
  if (!s.turns || reason === 'character_deleted') return Promise.resolve();
  return trackScopedWrite(writePlayRow(characterId, durationMs));
}

/** Continuity, OUT/short-term: one play row, then the fold. */
async function writePlayRow(characterId: string, durationMs: number): Promise<void> {
  try {
    const character = await getCharacter(characterId);
    // 261116: the companion's resolved language, as chess and Draw! do.
    const language = character && companionLanguageFor(character, await loadConfig()).language === 'zh' ? 'zh' : undefined;
    const row: ChatMessage = {
      id: randomUUID(),
      role: 'system',
      ts: Date.now(),
      text: playSummaryText(character?.name ?? 'your companion', KTANE_GAME_NAME, durationMs, language),
      event: { kind: 'play', game: KTANE_GAME_NAME, durationMs },
    };
    await chatStore.appendMessage(characterId, row);
    deps?.pushChatMessage(characterId, row);
    if (character) void foldIfDue(characterId, character.persona.expanded).catch(() => {});
  } catch (err) {
    console.warn(`[sei/ktane] play row failed: ${(err as Error).message}`);
  }
}

/** Account switch / app quit: end every session through the choke point. */
export function endAllKtane(reason: KtaneEndReason): Promise<void> {
  return Promise.all([...sessions.keys()].map((id) => endKtaneSession(id, reason))).then(() => undefined);
}

/** Tests only. */
export function __resetKtaneForTests(): void {
  for (const s of sessions.values()) {
    if (s.idleTimer) clearTimeout(s.idleTimer);
    setKtaneLive(s.characterId, false);
  }
  sessions.clear();
  deps = null;
}
