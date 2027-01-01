/**
 * Fleet Battle minigame service (main process, internal id BATTLESHIP):
 * authoritative game state + the character's own turns.
 *
 * Two 10x10 grids per character (player + character), five ships each. The
 * game opens in `preparing`: the player places their fleet (placeFleet) while
 * the character places its own with a `place_fleet` tool call, validated by the
 * rules; ships that are legal stand and only the rest is asked for again
 * (readFleet). The battle opens once both
 * fleets are ready; then the two take turns firing and the first to sink every
 * opposing ship wins. A turn is one shot or a salvo (BATTLESHIP_SHOTS_PER_TURN,
 * per game `shotsPerTurn`), and both are the same turn here: one call, all its
 * shots land together, at most one comment after them.
 *
 * The character plays for real (261127 rewrite, docs/agents/battleship.md):
 *   - every shot is its own choice, named in its `fire()` call ("B7", as the
 *     board labels cells) through the shared board-game turn runner
 *     (src/main/minigames/boardTurn.ts): persona, memory and chat history in
 *     the prompt like chess, tool results as real tool_result blocks;
 *   - the engine only enforces the rules. It never shoots or places ships for
 *     the character: a rejected call goes back as a tool error, a failed turn
 *     is retried (MOVE_ATTEMPTS), and after that the game stops in
 *     `aiTurnFailed` until the player presses Try again;
 *   - plain text it writes is table talk, spoken like chess, landing together
 *     with the shot.
 *
 * Turns run on one fsm.js priority queue per session, single-flight like
 * chess: P1 player chat, P2 the character's placement or shot. No idle
 * chatter. Each turn carries a token, so a shot from a stale turn can never
 * land during the player's turn.
 *
 * Mutually exclusive with Minecraft summon via deps.isSummoned.
 */

import { randomUUID } from 'node:crypto';
import type { CallLineOrder, ChatMessage, ChatSendResult, SpokenLineContext } from '../../shared/ipc';
import type {
  BATTLESHIPGameState,
  BATTLESHIPGrid,
  BATTLESHIPGameStatus,
  BATTLESHIPPlacement,
  BATTLESHIPResult,
  BATTLESHIPShip,
  BATTLESHIPShipName,
  BATTLESHIPShotRecord,
} from '../../shared/battleshipIpc';
import {
  BATTLESHIP_ERR_MC_ACTIVE,
  BATTLESHIP_SHOTS_PER_TURN,
  BATTLESHIP_SHOT_GAP_MS,
  BATTLESHIP_TURN_GAP_MS,
  battleshipFirstTurnShots,
  BATTLESHIP_SHIP_NAMES,
  SHIP_SIZES,
  BATTLESHIP_COLS,
  BATTLESHIP_ROW_LETTERS,
  BATTLESHIP_ROWS,
  battleshipCellName,
  fleetProblem,
  parseBattleshipCell,
  placementCells,
  randomFleetPlacement,
} from '../../shared/battleshipIpc';
import { turnFailureNeedsSetup, type MinigameTurnFailure } from '../../shared/minigameTurn';
import { fleetGame } from '../../shared/quests/boards';
import { loadAnalytics } from '../lazyAnalytics';
import { getCharacter } from '../characterStore';
import { loadConfig } from '../configStore';
import { accountSwitchingError, beginSessionStart, trackScopedWrite } from '../profile/scopeBarrier';
import { isCallActive } from '../voice/callState';
import { foldIfDue } from '../chat/continuity';
import { REMEMBER_TOOL, clockNow } from '../chat/chatPrompts';
import { CHAT_ABORTED } from '../chat/chatService';
import * as chatStore from '../chat/chatStore';
import { raiseUsageLimitPopup } from '../chat/usageLimit';
import { companionLanguageFor } from '../companionLanguage';
import { playSummaryText } from '../chat/playSummary';
import { createPriorityQueue, Priority } from '../../bot/brain/fsm.js';
import type { LineCheckInput } from '../minigames/lineCheck';
import {
  runBoardTurn,
  canMove,
  runWithAttempts,
  TurnClock,
  sayComment,
  dropComment,
  alreadyMovedResult,
  chatReplyRule,
  TEACHING_LEAD,
  type TurnBlock,
  type TurnShape,
  gameNoteRule,
  gameNames,
  unansweredNote,
  type BoardToolUse,
  type BoardTurnArgs,
  type BoardTurnKind,
  type ToolOutcome,
} from '../minigames/boardTurn';

const ROWS = 10;
const COLS = 10;

/** User-facing and model-facing name (never the trademarked one). */
export const BATTLESHIP_GAME_NAME = 'Fleet Battle';
const BATTLESHIP_GAME_NAME_ZH = '舰队对战';

const MAX_HOPS = 4;
/** Room for a little private working-out, one line of talk and the tool call. */
const SHOT_MAX_TOKENS = 700;
/** Five ships of JSON, some private working-out and a line of talk. */
const PLACE_MAX_TOKENS = 1000;
const NO_IDLE_MS = 2_000_000_000;
/** How many of its own recent move lines the turn block shows it. */
const RECENT_LINES = 4;
/** How much longer than the landing itself lines and the play row wait for the board's report (untilShown). */
const BOARD_SLACK_MS = 1000;

const sessions = new Map<string, Session>();
let deps: BATTLESHIPDeps | null = null;
let providerOverride: BoardTurnArgs['provider'];
let sleepOverride: ((ms: number) => Promise<void>) | undefined;
let randomOverride: (() => number) | undefined;
let shotsPerTurnOverride: number | undefined;
let boardSlackOverride: number | undefined;

export interface BATTLESHIPDeps {
  pushState: (state: BATTLESHIPGameState) => void;
  pushChatMessage: (characterId: string, message: ChatMessage, speech?: SpokenLineContext) => void;
  /** True when the character has a live Minecraft session (mutually exclusive). */
  isSummoned: (characterId: string) => boolean;
}

export interface BATTLESHIPStartOpts {
  playerStarts?: boolean;
}

interface Queue {
  enqueue: (priority: number, event: string, data?: unknown) => void;
  dispose: () => void;
}

type AiTurnKind = 'place' | 'shot';

type Cell = { row: number; col: number };

interface Session {
  gameId: string;
  characterId: string;
  playerGrid: BATTLESHIPGrid;     // player's own ships (the character shoots here)
  aiGrid: BATTLESHIPGrid;          // the character's ships (hidden from the renderer)
  aiVisibleGrid: BATTLESHIPGrid;   // player's view of the character's board
  turn: 'player' | 'ai';
  status: BATTLESHIPGameStatus;
  playerStarts: boolean;
  /** Shots a side fires in one turn, fixed for this game (1 = classic). */
  shotsPerTurn: number;
  playerFleetPlaced: boolean;
  aiFleet: 'placing' | 'ready' | 'failed';
  aiThinking: boolean;
  result: BATTLESHIPResult | null;
  history: BATTLESHIPShotRecord[];
  /** Shots the player has seen land (boardShown), and when the board is done with all of them at the latest. */
  shotsSeen: number;
  boardBusyUntil: number;
  /** Lines and the play row waiting for the board (untilShown). */
  seenWaiters: Set<() => void>;
  /** An answer in the chat that is written and only waits for the board; settles once it is said or dropped. */
  heldAnswer: Promise<void> | null;
  /** The play row of an ended game, until it is in the chat; what is typed meanwhile waits for it. */
  row: Promise<void> | null;
  playerShots: number;
  aiShots: number;
  startedAt: number;
  battleStartedAt: number | null;
  lastActivityAt: number;
  turnCtrl: AbortController | null;
  /** The game-over reaction's LLM call (aborted when the session goes away). */
  reactionCtrl: AbortController | null;
  /** The comment on its last move, still being written (sayComment). */
  commentCtrl: AbortController | null;
  commentSeq: number;
  /** Bumped when the game ends: every turn begun before is stale. */
  turnSeq: number;
  /** Bumped per character turn (placement or shot). */
  moveToken: number;
  /** runBoardTurn `since` of that turn; Try again keeps it. */
  turnSince: number;
  /** The moveToken whose move is on the board (a retry never moves twice). */
  appliedToken: number;
  /** The character said a line with its previous move (turn-block nudge toward quiet moves). */
  talkedLastMove: boolean;
  /** The last few lines said with its moves, shown back to it so it does not repeat them. */
  recentLines: string[];
  aiTurnFailed: MinigameTurnFailure | null;
  creditQuiet: boolean;
  spoke: boolean;
  clock: string;
  gameLog: Array<{ ts: number; text: string }>;
  /** The player's name and the character's, for the move log and the chat facts. */
  names: { player: string; me: string };
  queue: Queue | null;
  /** Player lines waiting for ONE coalesced reply (id + text: the reply quotes them). */
  chatBuffer: Array<{ id: string; text: string; at: number; voiceCall: boolean; resolve: (r: ChatSendResult) => void; reject: (err: unknown) => void }>;
  /** Per-game variety nudge for the placement turn (placementLean). */
  placeLean: string;
  /** Ships of hers that already stand while her fleet is not whole yet (readFleet). */
  placeKept: BATTLESHIPPlacement[];
  /** Her legal shots of this turn while the turn is not whole yet (readShots). */
  fireKept: Cell[];
  /** Per-game opening-region nudge for the first shot (openingLean). */
  openingLean: string;
  firstMoveSent: boolean;
  stats: {
    llmMoves: number;
    retries: number;
    illegal: number;
    failedTurns: number;
    retryClicks: number;
    chatReplies: number;
    /** Comments on its own moves that were said / dropped because the board moved on. */
    comments: number;
    commentsDropped: number;
    /** Answers asked for twice (refused, empty or not readable), and those still missing after that. */
    asksAgain: number;
    answersLost: number;
    /** Model calls the provider refused, of every kind. */
    refusedCalls: number;
    /** Lines the check looked at, and those it called false (withheld, or asked for again). */
    linesChecked: number;
    linesFalse: number;
  };
}

export function initBATTLESHIPService(d: BATTLESHIPDeps): void {
  deps = d;
}

function requireDeps(): BATTLESHIPDeps {
  if (!deps) throw new Error('Fleet Battle service not initialized');
  return deps;
}

function emptyGrid(): BATTLESHIPGrid {
  return {
    cells: Array.from({ length: ROWS }, () => Array(COLS).fill('empty')),
    ships: [],
  };
}

function applyFleet(grid: BATTLESHIPGrid, fleet: ReadonlyArray<BATTLESHIPPlacement>): void {
  grid.ships = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) grid.cells[r][c] = 'empty';
  }
  for (const placement of fleet) {
    const cells = placementCells(placement);
    for (const cell of cells) grid.cells[cell.row][cell.col] = 'ship';
    grid.ships.push({ name: placement.name, size: SHIP_SIZES[placement.name], cells, sunk: false });
  }
}

function cloneGrid(grid: BATTLESHIPGrid): BATTLESHIPGrid {
  return {
    cells: grid.cells.map((row) => row.slice()),
    ships: grid.ships.map((sh) => ({ ...sh, cells: sh.cells.map((c) => ({ ...c })) })),
  };
}

function snapshot(s: Session): BATTLESHIPGameState {
  const aiVisible = cloneGrid(s.aiVisibleGrid);
  // The character's ships are revealed only once the game is over.
  aiVisible.ships = s.status === 'ended' ? cloneGrid(s.aiGrid).ships : [];
  return {
    gameId: s.gameId,
    characterId: s.characterId,
    status: s.status,
    playerGrid: cloneGrid(s.playerGrid),
    aiVisibleGrid: aiVisible,
    turn: s.turn,
    aiThinking: s.aiThinking,
    pendingAiMove: null,
    result: s.result,
    history: s.history.map((h) => ({ ...h })),
    shotsFired: s.playerShots + s.aiShots,
    playerShots: s.playerShots,
    aiShots: s.aiShots,
    shotsPerTurn: s.shotsPerTurn,
    shotsThisTurn: shotsThisTurn(s),
    playerStarts: s.playerStarts,
    playerFleetPlaced: s.playerFleetPlaced,
    aiFleet: s.aiFleet,
    aiTurnFailed: s.aiTurnFailed,
  };
}

function push(s: Session): BATTLESHIPGameState {
  const state = snapshot(s);
  // A dead window must never be able to throw into a turn.
  try {
    requireDeps().pushState(state);
  } catch { /* window gone; the next getState reconciles */ }
  return state;
}

function capture(event: string, props: Record<string, unknown>): void {
  void (async () => {
    try {
      const { capture: cap } = await loadAnalytics();
      cap(event, props);
    } catch { /* analytics is never load-bearing */ }
  })();
}

function captureError(characterId: string, cls: string): void {
  void (async () => {
    try {
      const { captureSurfaceError } = await loadAnalytics();
      captureSurfaceError('battleship', cls, characterId);
    } catch { /* analytics is never load-bearing */ }
  })();
}

// ── public api (wired to IPC handlers) ───────────────────────────────────────

/** A game is open with any companion. */
export const anyBATTLESHIP = (): boolean => [...sessions.values()].some((s) => s.status !== 'ended');

export function isBATTLESHIPActive(characterId: string): boolean {
  const s = sessions.get(characterId);
  return !!s && s.status !== 'ended';
}

export function getBATTLESHIPState(characterId: string): BATTLESHIPGameState | null {
  const s = sessions.get(characterId);
  if (s) void resumeWithNewModel(s);
  return s ? snapshot(s) : null;
}

/**
 * Her turn stopped because the model has no tool calls. The panel offers no Try
 * again for that; it asks for the state when it opens, so coming back from
 * Playtime with another model picked lets her play on.
 */
async function resumeWithNewModel(s: Session): Promise<void> {
  const stopped = (): boolean =>
    s.aiTurnFailed?.reason === 'no_tools' && sessions.get(s.characterId) === s && s.status !== 'ended' && !s.aiThinking;
  if (!stopped() || !(await canMove(providerOverride).catch(() => false)) || !stopped()) return;
  runTurnAgain(s);
}

export async function startBATTLESHIP(
  characterId: string,
  opts?: BATTLESHIPStartOpts & { rematch?: boolean },
): Promise<BATTLESHIPGameState> {
  const d = requireDeps();
  if (d.isSummoned(characterId)) {
    throw new Error(`${BATTLESHIP_ERR_MC_ACTIVE}: disconnect the Minecraft session to play ${BATTLESHIP_GAME_NAME}`);
  }
  // Read once per game, before the session checks so nothing awaits between
  // them and sessions.set (two starts at once made two games, one of them
  // never ended); a failed read only costs the names (the turn's own
  // config read still fails the turn, see the placement tests).
  const names = await gameNames(characterId);
  const existing = sessions.get(characterId);
  if (existing && existing.status !== 'ended') {
    return snapshot(existing);
  }
  const startGuard = beginSessionStart();
  // A new game over a finished one is a rematch, whichever button started it.
  const isRematch = opts?.rematch === true || !!existing;
  if (existing) dropSession(existing);

  const playerStarts = opts?.playerStarts ?? true;
  const rand = randomOverride ?? Math.random;
  const shotsPerTurn = shotsPerTurnOverride ?? BATTLESHIP_SHOTS_PER_TURN;
  const s: Session = {
    gameId: randomUUID(),
    characterId,
    playerGrid: emptyGrid(),
    aiGrid: emptyGrid(),
    aiVisibleGrid: emptyGrid(),
    turn: playerStarts ? 'player' : 'ai',
    status: 'preparing',
    playerStarts,
    shotsPerTurn,
    playerFleetPlaced: false,
    aiFleet: 'placing',
    aiThinking: false,
    result: null,
    history: [],
    shotsSeen: 0,
    boardBusyUntil: 0,
    seenWaiters: new Set(),
    heldAnswer: null,
    row: null,
    playerShots: 0,
    aiShots: 0,
    startedAt: Date.now(),
    battleStartedAt: null,
    lastActivityAt: Date.now(),
    turnCtrl: null,
    reactionCtrl: null,
    commentCtrl: null,
    commentSeq: 0,
    turnSeq: 0,
    moveToken: 0,
    turnSince: 0,
    appliedToken: 0,
    talkedLastMove: false,
    recentLines: [],
    aiTurnFailed: null,
    creditQuiet: false,
    spoke: false,
    clock: clockNow(),
    gameLog: [],
    names,
    queue: null,
    chatBuffer: [],
    placeLean: placementLean(rand),
    placeKept: [],
    fireKept: [],
    openingLean: openingLean(rand, shotsPerTurn),
    firstMoveSent: false,
    stats: { llmMoves: 0, retries: 0, illegal: 0, failedTurns: 0, retryClicks: 0, chatReplies: 0, comments: 0, commentsDropped: 0, asksAgain: 0, answersLost: 0, refusedCalls: 0, linesChecked: 0, linesFalse: 0 },
  };
  s.queue = createPriorityQueue({
    idleFallbackMs: NO_IDLE_MS,
    onDispatch: (event: string, data: unknown) => dispatch(s, event, data as { token?: number } | undefined),
    logger: console,
  }) as unknown as Queue;

  if (!startGuard.stillValid()) {
    s.queue.dispose();
    throw accountSwitchingError();
  }
  sessions.set(characterId, s);
  push(s);

  capture('battleship_game_started', {
    character_id: characterId,
    player_starts: playerStarts,
    rematch: isRematch,
    shots_per_turn: shotsPerTurn,
  });

  // The character places its own fleet while the player places theirs.
  enqueueAiTurn(s);
  return snapshot(s);
}

/**
 * Confirm the player's own fleet. `ships` is the fleet the renderer drew (all
 * five ships); `null` means "place it randomly" (the player's Random button).
 * The battle opens once the character's fleet is ready too.
 */
export async function placeFleet(
  characterId: string,
  ships: BATTLESHIPPlacement[] | null,
): Promise<BATTLESHIPGameState> {
  const s = sessions.get(characterId);
  if (!s || s.status !== 'preparing' || s.playerFleetPlaced) {
    throw new Error(`no ${BATTLESHIP_GAME_NAME} game is waiting for your ships`);
  }
  const fleet = ships ?? randomFleetPlacement();
  const problem = fleetProblem(fleet);
  if (problem) throw new Error(`invalid ${BATTLESHIP_GAME_NAME} fleet: ${problem}`);

  applyFleet(s.playerGrid, fleet);
  s.playerFleetPlaced = true;
  s.lastActivityAt = Date.now();
  capture('battleship_fleet_placed', {
    character_id: s.characterId,
    by: 'player',
    random: ships === null,
    ms_since_start: Date.now() - s.startedAt,
  });
  maybeBeginBattle(s);
  push(s);
  return snapshot(s);
}

/** The player's whole turn: exactly the shots it has (shotsThisTurn), in firing order. */
export async function playerMove(
  characterId: string,
  cells: ReadonlyArray<Cell>,
): Promise<{ ok: boolean; error?: string; state: BATTLESHIPGameState }> {
  const s = sessions.get(characterId);
  if (!s || s.status !== 'active') {
    throw new Error(`no active ${BATTLESHIP_GAME_NAME} game`);
  }
  if (s.aiThinking || s.turn !== 'player') {
    return { ok: false, error: 'not your turn', state: snapshot(s) };
  }
  if (cells.some(({ row, col }) => !Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= ROWS || col < 0 || col >= COLS)) {
    return { ok: false, error: 'out of bounds', state: snapshot(s) };
  }
  if (cells.some(({ row, col }) => s.aiVisibleGrid.cells[row][col] !== 'empty')) {
    return { ok: false, error: 'already fired there', state: snapshot(s) };
  }
  if (new Set(cells.map((c) => battleshipCellName(c.row, c.col))).size !== shotsThisTurn(s) || cells.length !== shotsThisTurn(s)) {
    return { ok: false, error: `this turn has ${shotsThisTurn(s)} shot(s), each at its own cell`, state: snapshot(s) };
  }
  dropComment(s); // about the board before these shots
  landShots(s, 'player', cells);
  noteFirstMove(s, 'player');
  if (allShipsSunk(s.aiGrid)) {
    endSession(s, { winner: 'player', reason: 'all-ships-sunk' });
    return { ok: true, state: snapshot(s) };
  }
  s.turn = 'ai';
  enqueueAiTurn(s);
  return { ok: true, state: snapshot(s) };
}

/** The board reports how many shots of the game it has shown. */
export function boardShown(characterId: string, gameId: string, shots: number): void {
  const s = sessions.get(characterId);
  if (!s || s.gameId !== gameId) return;
  s.shotsSeen = Math.max(s.shotsSeen, shots);
  if (s.shotsSeen >= s.history.length) s.boardBusyUntil = Date.now();
  for (const wake of [...s.seenWaiters]) wake();
}

/** Nobody is looking at this board any more, or it shows everything at once: nothing waits for it. */
function releaseBoard(s: Session): void {
  s.shotsSeen = Infinity;
  for (const wake of [...s.seenWaiters]) wake();
}

/** How far a line waits for the board: the shots fired by then, and when they are all down at the latest. */
type BoardMark = { shots: number; busyUntil: number };
const boardMark = (s: Session): BoardMark => ({ shots: s.history.length, busyUntil: s.boardBusyUntil });

/**
 * Until the board has shown every shot fired up to `mark`. With more than one shot a
 * turn they land one by one there (useShotPlayback), and a chat line or the
 * play row that came at once would tell how they end. A board that never
 * reports (closed, another screen, a hidden window) holds nothing longer than
 * the landing takes plus BOARD_SLACK_MS.
 */
function untilShown(s: Session, mark: BoardMark = boardMark(s)): Promise<void> {
  const seen = (): boolean => s.shotsSeen >= mark.shots;
  if (s.shotsPerTurn === 1 || seen()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      s.seenWaiters.delete(wake);
      resolve();
    };
    const wake = (): void => { if (seen()) done(); };
    const timer = setTimeout(done, Math.max(0, mark.busyUntil + (boardSlackOverride ?? BOARD_SLACK_MS) - Date.now()));
    s.seenWaiters.add(wake);
  });
}

/** runBoardTurn's `hold`; the classic game shows a shot as it lands and has none. */
const holdFor = (s: Session): { hold?: () => Promise<void> } => (salvo(s) ? { hold: () => untilShown(s) } : {});

/** Give up. Allowed during placement too (the game simply ends). */
export async function resign(characterId: string): Promise<BATTLESHIPGameState> {
  const s = sessions.get(characterId);
  if (!s || s.status === 'ended') throw new Error(`no ${BATTLESHIP_GAME_NAME} game to resign`);
  endSession(s, { winner: 'ai', reason: 'resign' });
  return snapshot(s);
}

/** New game against the same character; the other side fires first this time. */
export async function rematch(characterId: string): Promise<BATTLESHIPGameState> {
  const old = sessions.get(characterId);
  if (old && old.status !== 'ended') throw new Error('no finished game to rematch');
  // Nothing here any more: the app closed the game itself (a persona refusal,
  // say) while the panel still shows its end. Rematch is then a new game.
  return startBATTLESHIP(characterId, { ...(old ? { playerStarts: !old.playerStarts } : {}), rematch: true });
}

/** Try again after a failed character turn (placement or shot). */
export async function retryAiTurn(characterId: string): Promise<BATTLESHIPGameState> {
  const s = sessions.get(characterId);
  if (!s || s.status === 'ended') throw new Error(`no ${BATTLESHIP_GAME_NAME} game`);
  if (!s.aiTurnFailed || s.aiThinking || !aiTurnKind(s)) return snapshot(s);
  s.stats.retryClicks++;
  capture('battleship_turn_retry', {
    character_id: s.characterId,
    reason: s.aiTurnFailed.reason,
    turn_kind: aiTurnKind(s),
  });
  runTurnAgain(s);
  return snapshot(s);
}

function runTurnAgain(s: Session): void {
  s.creditQuiet = false;
  if (s.aiFleet === 'failed') s.aiFleet = 'placing';
  enqueueAiTurn(s, s.turnSince);
}

export async function endBATTLESHIP(characterId: string): Promise<void> {
  const s = sessions.get(characterId);
  if (!s) return;
  if (s.status !== 'ended') {
    endSession(s, { winner: null, reason: 'abandoned' }, { silent: true });
  }
  dropSession(s);
}

/**
 * Chat while a game is open (routed from chat:send). Persists the player's
 * line, queues ONE reply turn (consecutive sends coalesce) and resolves once
 * it ran. Null when there is no live game, so normal chat takes it. While the
 * shots that ended a game still land on the board, the line waits for the play
 * row first: the normal chat then knows how it ended, and the row stands above
 * the line on screen and in the history.
 */
export async function handlePlayerChat(args: {
  characterId: string;
  text: string;
  replyTo?: ChatMessage['replyTo'];
  voiceCall?: boolean;
  /** Typed in the composer: on a call the line stays in the chat (ChatMessage.typed). */
  typed?: boolean;
  /** T871: with 'after' the line is in her transcript already (CallLineOrder). */
  order?: CallLineOrder;
}, saidAt = Date.now()): Promise<ChatSendResult | null> {
  const s = sessions.get(args.characterId);
  if (s?.row) {
    await s.row;
    return handlePlayerChat(args, saidAt); // a rematch may be on by now
  }
  if (!s || s.status === 'ended' || !s.queue) return null;
  const userMsg: ChatMessage = {
    id: randomUUID(),
    role: 'user',
    text: args.text,
    ts: Date.now(),
    ...(args.replyTo ? { replyTo: args.replyTo } : {}),
    ...(args.voiceCall ? { voice: true } : {}),
    ...(args.voiceCall && args.typed ? { typed: true } : {}),
  };
  // Whatever they say comes first: she answers it instead of finishing a
  // comment on her last move.
  dropComment(s);
  if (args.order?.asked !== 'after') await chatStore.appendMessage(s.characterId, userMsg);
  s.lastActivityAt = Date.now();
  s.spoke = true;
  return await new Promise<ChatSendResult>((resolve, reject) => {
    s.chatBuffer.push({ id: userMsg.id, text: args.text, at: saidAt, voiceCall: args.voiceCall === true, resolve, reject });
    if (!s.queue) {
      flushChatBuffer(s);
      return;
    }
    s.queue.enqueue(Priority.P1_CHAT, 'sei:chat_received', { playerSpoke: true });
  });
}

// ── turn flow ────────────────────────────────────────────────────────────────

/** What the character owes right now, or null when it is not its turn. */
function aiTurnKind(s: Session): AiTurnKind | null {
  if (s.status === 'preparing' && s.aiFleet !== 'ready') return 'place';
  if (s.status === 'active' && s.turn === 'ai') return 'shot';
  return null;
}

function maybeBeginBattle(s: Session): void {
  if (s.status !== 'preparing' || !s.playerFleetPlaced || s.aiFleet !== 'ready') return;
  s.status = 'active';
  s.battleStartedAt = Date.now();
  s.turn = s.playerStarts ? 'player' : 'ai';
  s.gameLog.push({
    ts: Date.now(),
    text: `(game) Both fleets are placed. The battle starts; ${s.playerStarts ? s.names.player : s.names.me} fires first.`,
  });
  if (s.turn === 'ai') enqueueAiTurn(s);
}

function enqueueAiTurn(s: Session, since = Date.now()): void {
  if (!aiTurnKind(s) || s.aiThinking) return;
  s.aiThinking = true;
  s.aiTurnFailed = null;
  const token = ++s.moveToken;
  s.turnSince = since;
  push(s);
  s.queue?.enqueue(Priority.P2_MOVEMENT, 'sei:your_move', { token });
}

async function dispatch(s: Session, event: string, data: { token?: number } | undefined): Promise<void> {
  if (s.status === 'ended') {
    flushChatBuffer(s);
    return;
  }
  if (event === 'sei:your_move') await dispatchAiTurn(s, data?.token ?? -1);
  else if (event === 'sei:chat_received') await dispatchChat(s);
  // sei:idle never does anything here: no idle chatter at the board.
}

function aiTurnLive(s: Session, token: number, seq: number, kind: AiTurnKind): boolean {
  return (
    sessions.get(s.characterId) === s &&
    s.turnSeq === seq &&
    s.moveToken === token &&
    aiTurnKind(s) === kind
  );
}

async function dispatchAiTurn(s: Session, token: number): Promise<void> {
  const seq = s.turnSeq;
  const kind = aiTurnKind(s);
  if (!kind || !aiTurnLive(s, token, seq, kind)) return;
  const voiceCall = isCallActive(s.characterId);
  const live = (): boolean => aiTurnLive(s, token, seq, kind);
  const clock = new TurnClock();
  const outcome = await runWithAttempts({
    clock,
    isLive: live,
    onUsageLimit: (err) => raiseUsageLimitPopup(err, 'battleship', s.characterId),
    onAttemptError: (i, err, cls) => {
      console.error(`[sei/battleship] ${kind} turn failed (attempt ${i + 1}, ${cls}): ${describeErr(err)}`);
      captureError(s.characterId, `${kind === 'place' ? 'place' : 'move'}_turn_${cls}`);
    },
    sleep: sleepOverride,
    attempt: async (_i, retryNote) => {
      if (s.appliedToken === token) return alreadyMovedResult();
      try {
        const r = await runBoardTurn({
          surface: 'battleship',
          characterId: s.characterId,
          kind: kind === 'place' ? 'place' : 'move',
          since: s.turnSince,
          contract: (shape) => contractBlock(s, shape),
          turnBlock: turnBlock(s, kind === 'place' ? 'place' : 'move', retryNote),
          gameLog: s.gameLog,
          clock: s.clock,
          tools: toolsFor(s),
          turnClock: clock,
          voiceCall,
          maxHops: MAX_HOPS,
          maxTokens: kind === 'place' ? PLACE_MAX_TOKENS : SHOT_MAX_TOKENS,
          isStale: () => !live(),
          onTool: (tu) => (kind === 'place' ? onPlaceTool(s, tu, live) : onFireTool(s, tu, live)),
          moveTool: kind === 'place' ? 'place_fleet' : 'fire',
          noMoveNudge:
            kind === 'place'
              ? 'Your fleet is not placed yet. Call place_fleet() now.'
              : s.shotsPerTurn === 1
                ? 'You have not fired yet. Call fire() with the cell now.'
                : 'You have not fired yet. Call fire() with your cells now.',
          registerAbort: (ctrl, done) => registerAbort(s, ctrl, done),
          pushChatMessage: requireDeps().pushChatMessage,
          ...holdFor(s),
          onUnread: (what) => noteUnread(s, what),
          check: (line) => checkInput(s, line, null),
          onChecked: (wrong) => noteChecked(s, wrong),
          onRefused: () => { s.stats.refusedCalls++; },
          provider: providerOverride,
        });
        if (r.spoken.length) s.spoke = true;
        return r;
      } catch (err) {
        // The move landed and something after it threw: the turn is done.
        if (s.appliedToken === token && live()) return alreadyMovedResult();
        throw err;
      }
    },
  });

  if (outcome.kind === 'aborted') {
    if (s.moveToken === token && s.status !== 'ended' && s.aiThinking) {
      s.aiThinking = false;
      // Aborted while the turn still stands (nothing superseded it): offer
      // Try again rather than leave the game waiting on nobody.
      if (live()) {
        if (kind === 'place') s.aiFleet = 'failed';
        s.aiTurnFailed = { reason: 'no_move', attempts: 1 };
      }
      push(s);
    }
    return;
  }
  s.stats.illegal += outcome.illegal;
  if (outcome.kind === 'moved') {
    s.stats.llmMoves++;
    s.stats.retries += outcome.attempts - 1;
    s.talkedLastMove = outcome.result.spoken.length > 0;
    for (const m of outcome.result.spoken) s.recentLines.push(m.text);
    s.recentLines = s.recentLines.slice(-RECENT_LINES);
    s.aiThinking = false;
    if (kind === 'place') {
      s.aiFleet = 'ready';
      maybeBeginBattle(s);
      push(s);
      sayOpening(s);
    } else if (allShipsSunk(s.playerGrid)) {
      endSession(s, { winner: 'ai', reason: 'all-ships-sunk' });
    } else {
      s.turn = 'player';
      push(s);
      const comment = outcome.result.comment;
      if (comment) sayComment(s, comment, () => s.status === 'active' && sessions.get(s.characterId) === s, RECENT_LINES);
    }
    return;
  }
  // Every attempt failed: stop in a clear state. Never an engine move.
  s.stats.retries += outcome.failure.attempts - 1;
  s.stats.failedTurns++;
  if (outcome.failure.reason === 'credit_wall') s.creditQuiet = true;
  if (kind === 'place') s.aiFleet = 'failed';
  s.aiThinking = false;
  s.aiTurnFailed = outcome.failure;
  push(s);
  console.error(
    `[sei/battleship] character could not finish its ${kind}: ${outcome.failure.reason} after ${outcome.failure.attempts} attempt(s)`,
  );
  capture('battleship_turn_failed', {
    character_id: s.characterId,
    turn_kind: kind,
    reason: outcome.failure.reason,
    attempts: outcome.failure.attempts,
    error_class: outcome.errorClass ?? 'none',
    shot_number: s.aiShots + 1,
  });
}

/** The character's place_fleet() call: validated, never completed for it. */
async function onPlaceTool(s: Session, tu: BoardToolUse, live: () => boolean): Promise<ToolOutcome> {
  if (tu.name !== 'place_fleet') {
    return {
      note: `The battle has not started yet; "${tu.name}" does nothing now. Place your ships with place_fleet().`,
      isError: true,
    };
  }
  if (!live()) return { note: 'The game has moved on; this does nothing now.', isError: true };
  const { kept, problems } = readFleet(tu.input, s.placeKept);
  s.placeKept = kept;
  // A whole legal fleet counts, whatever else was in the list.
  if (fleetProblem(kept)) {
    return { note: [...problems, fleetRestText(kept)].join(' '), isError: true, illegal: true };
  }
  applyFleet(s.aiGrid, kept);
  s.placeKept = [];
  s.appliedToken = s.moveToken; // live() held: this is the turn's token
  // aiFleet turns 'ready' (and the battle may open) only once the runner
  // returns: changing it here made the turn's own stale check fire.
  // No cells here: the log rides every turn's thread, chat replies included,
  // and Haiku 5.5 read its own positions out to the player from it ("the
  // battleship's around C5 to C8", 261128 eval). Move turns show its board.
  // By name like every other log line: the closing note says "you" for the
  // player, so a "you" meaning her here gave the thread two frames (T573).
  s.gameLog.push({ ts: Date.now(), text: `(game) ${s.names.me} placed ${s.names.me}'s fleet.` });
  capture('battleship_fleet_placed', {
    character_id: s.characterId,
    by: 'ai',
    ms_since_start: Date.now() - s.startedAt,
  });
  return {
    note: s.playerFleetPlaced
      ? 'Your fleet is placed. Both fleets are ready and the battle begins.'
      : 'Your fleet is placed. Waiting for them to place theirs.',
    moved: true,
  };
}

/** The character's fire() call: rules only, never a substitute cell. */
async function onFireTool(s: Session, tu: BoardToolUse, live: () => boolean): Promise<ToolOutcome> {
  if (tu.name !== 'fire') {
    return { note: `The tool "${tu.name}" does nothing during the battle. Use fire() to shoot.`, isError: true };
  }
  let cells: Cell[];
  if (s.shotsPerTurn === 1) {
    const raw = (tu.input as { cell?: unknown } | undefined)?.cell;
    const cell = parseBattleshipCell(raw);
    if (!cell) {
      return {
        note: `"${String(raw)}" is not a cell. Name it by row letter A to J and column 1 to 10, like B7. Call fire() again.`,
        isError: true,
        illegal: true,
      };
    }
    const here = s.playerGrid.cells[cell.row][cell.col];
    if (fired(here)) {
      return {
        note: `You already fired at ${battleshipCellName(cell.row, cell.col)} (it was a ${here === 'miss' ? 'miss' : 'hit'}). Pick a cell you have not fired at and call fire() again.`,
        isError: true,
        illegal: true,
      };
    }
    cells = [cell];
  } else {
    const want = shotsThisTurn(s);
    const read = readShots(tu.input, s.fireKept, s.playerGrid, want);
    if (live()) s.fireKept = read.kept;
    // A whole turn of legal cells counts, whatever else was in the list.
    if (read.kept.length !== want) {
      return { note: [...read.problems, shotsRestText(read.kept, want)].join(' '), isError: true, illegal: true };
    }
    cells = read.kept;
  }
  if (!live()) return { note: 'It is not your turn any more; this does nothing.', isError: true };
  const talk = (tu.input as { talk?: unknown } | undefined)?.talk === true;
  return {
    note: '',
    moved: true,
    apply: () => {
      if (!live() || cells.some((c) => fired(s.playerGrid.cells[c.row][c.col]))) return null;
      const shots = landShots(s, 'ai', cells);
      s.fireKept = [];
      s.appliedToken = s.moveToken; // live() held: this is the turn's token
      noteFirstMove(s, 'ai');
      // The shots show at once; the turn passes when the runner returns, right
      // after this, see dispatchAiTurn.
      push(s);
      const last = allShipsSunk(s.playerGrid);
      // By name (T573): "you sank their destroyer" sat right above the
      // reaction facts, where "you" is the player.
      const P = s.names.player;
      const note = shots
        .map((shot) => {
          const name = battleshipCellName(shot.row, shot.col);
          return shot.sunkShip ? `${name}: hit, and it sank ${P}'s ${shot.sunkShip}.` : shot.hit ? `${name}: hit.` : `${name}: miss.`;
        })
        .join(' ');
      return {
        note: `${note}${last ? ` That was ${P}'s last ship.` : ''} ${s.shotsPerTurn === 1 ? 'Your shot is' : 'Your shots are'} done for this turn.`,
        // She asked for a word, or a ship went down. The last ship ends the
        // game, and the game-over turn speaks then.
        reaction: (talk || shots.some((x) => x.sunkShip)) && !last ? shotReactionText(s) : undefined,
      };
    },
  };
}

/**
 * Read a fire() call of a turn with more than one shot onto the shots that
 * already stand: every legal cell stays hers, every other entry comes back
 * with its reason, and only the missing ones are asked for again (the same way
 * her fleet is, readFleet). Nothing is ever picked or left out for her: with
 * more cells than shots the call does not count. A call that is a whole turn
 * by itself replaces what stood, she may change her mind.
 */
export function readShots(
  input: unknown,
  standing: ReadonlyArray<Cell>,
  grid: BATTLESHIPGrid,
  want: number,
): { kept: Cell[]; problems: string[] } {
  const raw = (input as { cells?: unknown } | undefined)?.cells ?? (input as { cell?: unknown } | undefined)?.cell;
  const list: unknown[] = typeof raw === 'string' ? raw.split(/[\s,]+/).filter(Boolean) : Array.isArray(raw) ? raw : [];
  const problems: string[] = [];
  if (list.length === 0) problems.push('Send "cells" as a list of cells.');
  const has = (cells: ReadonlyArray<Cell>, c: Cell): boolean => cells.some((o) => o.row === c.row && o.col === c.col);
  const named: Cell[] = [];
  for (const x of list) {
    const cell = parseBattleshipCell(x);
    if (!cell) {
      problems.push(`"${String(x)}" is not a cell (row letter A to J and column 1 to 10, like B7).`);
      continue;
    }
    const name = battleshipCellName(cell.row, cell.col);
    const here = grid.cells[cell.row][cell.col];
    if (fired(here)) problems.push(`You already fired at ${name} (it was a ${here === 'miss' ? 'miss' : 'hit'}).`);
    else if (has(named, cell)) problems.push(`${name} is in the list more than once, and one shot is enough for a cell.`);
    else named.push(cell);
  }
  if (named.length === want) return { kept: named, problems };
  const fresh = named.filter((c) => !has(standing, c));
  if (named.length && !fresh.length) problems.push(`${cellList(named)} already ${named.length === 1 ? 'stands' : 'stand'} for this turn.`);
  const all = [...standing, ...fresh];
  if (all.length > want) {
    problems.push(`That is ${all.length} cells for ${want} shots.`);
    return { kept: [...standing], problems };
  }
  return { kept: all, problems };
}

const cellList = (cells: ReadonlyArray<Cell>): string => {
  const names = cells.map((c) => battleshipCellName(c.row, c.col));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
};

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];
const inWords = (k: number): string => NUMBER_WORDS[k] ?? String(k);
const cellsToName = (k: number): string =>
  k === 1 ? 'one cell you have not fired at' : `${inWords(k)} different cells you have not fired at`;

/** What is still missing of her turn: which of her shots stand, and how many are left to pick. */
function shotsRestText(kept: ReadonlyArray<Cell>, want: number): string {
  if (!kept.length) return `Call fire() again with ${cellsToName(want)}.`;
  const left = want - kept.length;
  return (
    `${kept.length === 1 ? 'This shot of yours stands' : 'These shots of yours stand'}: ${cellList(kept)}. ` +
    `${left === 1 ? 'One is' : `${cap(inWords(left))} are`} still to pick, so call fire() again with only ${cellsToName(left)}.`
  );
}

/** Whose hits the next shot of one side can follow, with the cells to try. */
function nextShotText(grid: BATTLESHIPGrid, who: string, has: string, whose: string): string {
  const runs = hitRuns(grid);
  if (runs.length === 0) return `${who} ${has} no hit to follow on ${whose} board, so it is a search.`;
  const cells = [...new Set(runs.flatMap((r) => r.next))];
  if (cells.length === 0) return `${who} ${has} a hit on ${whose} board.`;
  const list = cells.length === 1 ? cells[0] : `${cells.slice(0, -1).join(', ')} and ${cells[cells.length - 1]}`;
  return `${who} ${has} a hit to follow on ${whose} board, and the cells to try are ${list}.`;
}

/**
 * Her moment to talk, right after her shot has landed (T829): when she asked
 * for it with fire({ talk: true }), and whenever a ship went down (T568). The
 * last two shots, both fleets counted by the app and what the next shot of
 * each side can follow, then one line.
 *
 * Before, a shot carried a `say`, written with nothing but the shot turn's
 * table and never the result. Of 97 such lines in two paid sets of games 10
 * were wrong and 16 odd, nearly all about whose hit or whose ship it was; of
 * the 13 lines said after a sink, facts first, none.
 *
 * Whose hunt is whose is said outright, hers first and the player's last. With
 * the player's next shot first and hers right before the line, she handed the
 * player her own ("One left, the submarine. Find it.").
 *
 * The tip is offered only when her own shot missed: right after her own hit
 * she gave the player tips for following it up, on a board the player never
 * shoots at.
 */
export function shotReactionText(s: Pick<Session, 'names' | 'playerGrid' | 'aiGrid' | 'history'> & Rule): string {
  const P = s.names.player;
  const what = (turn: ReadonlyArray<BATTLESHIPShotRecord>, whose: string, one: string): string =>
    `fired ${turn
      .map((h) => `at ${battleshipCellName(h.row, h.col)} and ${h.sunkShip ? `sank ${whose} ${h.sunkShip}` : h.hit ? `hit ${one}` : 'missed'}`)
      .join('; ')}`;
  const theirs = lastTurn(s.history, 'player');
  const mine = lastTurn(s.history, 'ai');
  const shots = [
    ...(theirs.length ? [`${cap(P)} ${what(theirs, 'your', 'one of your ships')}.`] : []),
    ...(mine.length ? [`${theirs.length ? 'Then you' : 'You'} ${what(mine, `${P}'s`, `a ship of ${P}'s`)}.`] : []),
  ];
  return [
    `What just happened: ${shots.join(' ')}`,
    'What you see on the table now:',
    `- ${scoreText(s)}`,
    `- Your ships: ${afloatText(s.aiGrid)}. ${sunkText(s.aiGrid, cap(P))}.`,
    `- ${cap(P)}'s ships: ${afloatText(s.playerGrid)}. ${sunkText(s.playerGrid, 'You')}.`,
    `- ${cap(P)}'s open hits, on a ship of yours that still floats: ${openHitRuns(s.aiGrid).join('; ') || 'none'}.`,
    `- Your open hits, on a ship of ${P}'s that still floats: ${openHitRuns(s.playerGrid).join('; ') || 'none'}.`,
    `- ${cap(P)}'s ships are yours to find, never ${P}'s: ${nextShotText(s.playerGrid, 'you', 'have', `${P}'s`)}`,
    `- Your ships are ${P}'s to find, and the next ${turnWord(s)} is ${P}'s: ${nextShotText(s.aiGrid, P, 'has', 'your')}`,
    'This is a moment you can say one short line about, in your own voice and your own words: how you feel about what ' +
      'just happened, or the way you would react.' +
      (mine.some((h) => h.hit) ? '' : ` While you are teaching it can be a tip for ${P}'s next shot, and that is about ${P}'s hits, never about your own.`) +
      ' No counting, the screen shows the numbers.',
  ].join('\n');
}

/**
 * Read a place_fleet() call onto the ships that already stand: the ships that
 * are legal stay where she put them, and every other one comes back with its
 * reason. A ship she sends again moves. Of two ships that cross, the one that
 * stood first stays. Nothing is ever moved or placed for her (T829: with one
 * reason a call and all five to send again, a new clash came in for the old
 * one, up to 12 calls for one fleet).
 */
function readFleet(
  input: unknown,
  standing: ReadonlyArray<BATTLESHIPPlacement>,
): { kept: BATTLESHIPPlacement[]; problems: string[] } {
  const ships = (input as { ships?: unknown } | undefined)?.ships;
  if (!Array.isArray(ships)) return { kept: [...standing], problems: ['Send "ships" as a list of your ships.'] };
  const entries = ships.map((raw) => {
    const e = raw as { ship?: unknown; cells?: unknown } | null;
    return { name: String(e?.ship ?? '').trim().toLowerCase() as BATTLESHIPShipName, cells: e?.cells };
  });
  const kept = standing.filter((p) => !entries.some((e) => e.name === p.name));
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { name, cells } of entries) {
    if (!BATTLESHIP_SHIP_NAMES.includes(name)) {
      problems.push(`"${name}" is not one of your ships (${BATTLESHIP_SHIP_NAMES.join(', ')}).`);
      continue;
    }
    if (seen.has(name)) {
      problems.push(`The ${name} is in the list more than once.`);
      const at = kept.findIndex((p) => p.name === name);
      if (at >= 0) kept.splice(at, 1);
      continue;
    }
    seen.add(name);
    const p = placementFromCells(name, cells);
    if (typeof p === 'string') {
      problems.push(p);
      continue;
    }
    const mine = placementCells(p);
    const clash = kept
      .flatMap((o) => placementCells(o).map((c) => ({ ...c, name: o.name })))
      .find((o) => mine.some((c) => c.row === o.row && c.col === o.col));
    if (clash) {
      problems.push(`The ${name} and the ${clash.name} overlap at ${battleshipCellName(clash.row, clash.col)}.`);
      continue;
    }
    kept.push(p);
  }
  return { kept, problems };
}

/** One ship from the cells she named for it, or the plain reason it cannot lie there. */
function placementFromCells(name: BATTLESHIPShipName, raw: unknown): BATTLESHIPPlacement | string {
  const list: unknown[] = typeof raw === 'string' ? raw.split(/[\s,]+/).filter(Boolean) : Array.isArray(raw) ? raw : [];
  const size = SHIP_SIZES[name];
  const cells: Array<{ row: number; col: number }> = [];
  for (const c of list) {
    const cell = parseBattleshipCell(c);
    if (!cell) return `The ${name}'s "${String(c)}" is not a cell on the board (rows A to J, columns 1 to 10).`;
    cells.push(cell);
  }
  if (cells.length !== size) return `The ${name} has ${size} cells, not ${cells.length}.`;
  cells.sort((a, b) => a.row - b.row || a.col - b.col);
  const p = { name, row: cells[0].row, col: cells[0].col, horizontal: cells[0].row === cells[1].row };
  if (!placementCells(p).every((c, i) => c.row === cells[i].row && c.col === cells[i].col)) {
    return `The ${name} does not lie straight on cells next to each other in one row or column.`;
  }
  return p;
}

/**
 * While some of her ships stand: where they are, which are still to place, and
 * all the free room for those (every row and column with enough free cells in a
 * line), never a spot picked for her.
 */
function fleetRestText(kept: ReadonlyArray<BATTLESHIPPlacement>): string {
  const rest = BATTLESHIP_SHIP_NAMES.filter((n) => !kept.some((p) => p.name === n));
  if (!kept.length) return 'Call place_fleet() again with all five ships.';
  const stand = kept.map((p) => {
    const c = placementCells(p);
    const end = c[c.length - 1];
    return `${p.name} ${battleshipCellName(p.row, p.col)} to ${battleshipCellName(end.row, end.col)}`;
  });
  const room = rest.map((n) => `Free room for the ${n} (${SHIP_SIZES[n]} cells): ${freeRoomText(kept, SHIP_SIZES[n])}.`);
  const names = rest.map((n) => `the ${n}`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `These ships stand where you put them: ${stand.join(', ')}. ${room.join(' ')} Call place_fleet() again with only ${list}.`;
}

/** Every stretch of at least `size` free cells in a line, by row and then by column. */
function freeRoomText(kept: ReadonlyArray<BATTLESHIPPlacement>, size: number): string {
  const taken = new Set(kept.flatMap((p) => placementCells(p).map((c) => battleshipCellName(c.row, c.col))));
  const letter = (r: number): string => BATTLESHIP_ROW_LETTERS[r];
  const stretches = (n: number, free: (i: number) => boolean, label: (i: number) => string): string => {
    const out: string[] = [];
    for (let from = 0; from < n; from++) {
      let to = from;
      while (to < n && free(to)) to++;
      if (to - from >= size) out.push(`${label(from)} to ${label(to - 1)}`);
      from = to;
    }
    return out.join(' and ');
  };
  const parts: string[] = [];
  for (let r = 0; r < BATTLESHIP_ROWS; r++) {
    const t = stretches(BATTLESHIP_COLS, (c) => !taken.has(battleshipCellName(r, c)), (c) => String(c + 1));
    if (t) parts.push(`row ${letter(r)}: ${t}`);
  }
  for (let c = 0; c < BATTLESHIP_COLS; c++) {
    const t = stretches(BATTLESHIP_ROWS, (r) => !taken.has(battleshipCellName(r, c)), letter);
    if (t) parts.push(`column ${c + 1}: ${t}`);
  }
  return parts.join('; ');
}

/**
 * Her line once her fleet is down, before anyone has fired. A call of its own
 * that never sees the layout or the part of the board she was asked to lean
 * toward: said together with place_fleet(), the line was where her ships are
 * ("Bottom left, that is where mine are",
 * T829). Nothing waits for it, and it is dropped like any comment when the
 * player speaks, shoots, or her own turn starts.
 */
function sayOpening(s: Session): void {
  const live = (): boolean =>
    s.status !== 'ended' && sessions.get(s.characterId) === s && !s.aiThinking && s.playerShots + s.aiShots === 0;
  if (!live() || s.creditQuiet) return;
  const since = Date.now(); // her fleet is down
  sayComment(
    s,
    async (o) => {
      const r = await runBoardTurn({
        surface: 'battleship',
        characterId: s.characterId,
        kind: 'chat-reply',
        since,
        contract: (shape) => contractBlock(s, shape),
        turnBlock: { table: '', ask: openingAsk(s) },
        gameLog: s.gameLog,
        clock: s.clock,
        tools: toolsFor(s),
        voiceCall: isCallActive(s.characterId),
        maxHops: 1,
        maxTokens: SHOT_MAX_TOKENS,
        isStale: o.isStale,
        onTool: async () => ({ note: 'That does nothing now.', isError: true }),
        registerAbort: o.registerAbort,
        pushChatMessage: requireDeps().pushChatMessage,
        onUnread: (what) => noteUnread(s, what),
        onRefused: () => { s.stats.refusedCalls++; },
        provider: providerOverride,
      });
      return r.spoken;
    },
    live,
    RECENT_LINES,
  );
}

function openingAsk(s: Session): string {
  return (
    `Your ships are placed and hidden. The battle has not started yet and nobody has fired; ${s.playerStarts ? s.names.player : s.names.me} ` +
    'fires first. This is a moment to say one short line to them before the first shot, in your own voice: how you ' +
    'feel about the game ahead, or about playing it with them.'
  );
}

async function dispatchChat(s: Session): Promise<void> {
  const entries = s.chatBuffer.splice(0);
  if (entries.length === 0) return;
  const voiceCall = entries.some((e) => e.voiceCall) || isCallActive(s.characterId);
  let replies: ChatMessage[] = [];
  let failed: unknown = null;
  const seq = s.turnSeq;
  let over = (): void => {};
  // The answer waits for the shots it can know of (turnBlock below), not for
  // later ones. Given up meanwhile: it is still said, ahead of the play row
  // and her last line, because they asked for it.
  const known = boardMark(s);
  const hold = async (): Promise<boolean> => {
    const live = s.turnSeq === seq;
    if (live) s.heldAnswer = new Promise<void>((resolve) => { over = resolve; });
    await untilShown(s, known);
    return live && s.result?.reason === 'resign' && sessions.get(s.characterId) === s;
  };
  try {
    const r = await runBoardTurn({
      surface: 'battleship',
      characterId: s.characterId,
      kind: 'chat-reply',
      since: Math.max(...entries.map((e) => e.at)),
      contract: (shape) => contractBlock(s, shape),
      turnBlock: turnBlock(s, 'chat-reply', null, { playerLines: entries.map((e) => e.text) }),
      gameLog: s.gameLog,
      unansweredIds: entries.map((e) => e.id),
      clock: s.clock,
      tools: toolsFor(s),
      voiceCall,
      maxHops: 2,
      maxTokens: SHOT_MAX_TOKENS,
      isStale: () => s.turnSeq !== seq || sessions.get(s.characterId) !== s,
      onTool: async (tu) => ({
        note:
          tu.name === 'fire' || tu.name === 'place_fleet'
            ? `${tu.name}() does nothing on a chat reply; your turn is asked for on its own. Answer them now, or say nothing.`
            : `The tool "${tu.name}" does nothing on this turn. Answer them now, or say nothing.`,
        isError: true,
      }),
      registerAbort: (ctrl, done) => registerAbort(s, ctrl, done),
      pushChatMessage: requireDeps().pushChatMessage,
      ...(salvo(s) ? { hold } : {}),
      onUnread: (what) => noteUnread(s, what),
      check: (line) => checkInput(s, line, entries.map((e) => e.text)),
      onChecked: (wrong) => noteChecked(s, wrong),
      onRefused: () => { s.stats.refusedCalls++; },
      provider: providerOverride,
    });
    replies = r.spoken;
    if (replies.length && !r.lost) {
      s.spoke = true;
      s.stats.chatReplies++;
    }
  } catch (err) {
    if ((err as Error)?.message !== CHAT_ABORTED) {
      if ((await raiseUsageLimitPopup(err, 'battleship', s.characterId)) === 'depleted') s.creditQuiet = true;
      console.warn(`[sei/battleship] chat reply failed: ${describeErr(err)}`);
      failed = err;
      // A refused answer is counted where it was lost (noteUnread), like in the chat.
      if ((err as { refused?: boolean })?.refused !== true) void (async () => {
        try {
          const { surfaceErrorClass } = await loadAnalytics();
          captureError(s.characterId, `chat_turn_${surfaceErrorClass(err)}`);
        } catch { /* analytics is never load-bearing */ }
      })();
    }
  }
  s.heldAnswer = null;
  over();
  // A reply that failed for real rejects like a chat turn does, so the chat
  // says why (and offers the way back to Sei for a dead own key) instead of
  // leaving the line unanswered.
  if (failed !== null) {
    for (const e of entries) e.reject(failed);
    return;
  }
  for (const e of entries) e.resolve({ replies, streamed: true });
}

/**
 * Remove a session from the map (rematch, panel close, account switch, quit)
 * and abort its game-over reaction, which would otherwise keep talking about
 * a game that is gone.
 */
function dropSession(s: Session): void {
  dropComment(s);
  try { s.reactionCtrl?.abort(); } catch { /* already done */ }
  s.reactionCtrl = null;
  if (sessions.get(s.characterId) === s) sessions.delete(s.characterId);
  releaseBoard(s);
}

function registerAbort(s: Session, ctrl: AbortController, done: boolean): void {
  if (!done) s.turnCtrl = ctrl;
  else if (s.turnCtrl === ctrl) s.turnCtrl = null;
}

/** What the line check gets: a line about her last shot (`said` null), or an answer to what they said. */
function checkInput(s: Session, line: string, said: string[] | null): LineCheckInput {
  const { me, player } = s.names;
  return {
    game: 'Fleet Battle',
    me,
    player,
    rules: checkRules(me, player),
    table: checkTable(s, [...(said ?? []), line].join('\n')),
    ...(said ? { said } : { moment: lastShotsText(s) }),
    line,
  };
}

function noteChecked(s: Session, wrong: boolean): void {
  s.stats.linesChecked++;
  if (wrong) s.stats.linesFalse++;
}

function noteUnread(s: Session, what: 'asked_again' | 'lost'): void {
  if (what === 'lost') s.stats.answersLost++;
  else s.stats.asksAgain++;
}

function flushChatBuffer(s: Session): void {
  for (const e of s.chatBuffer.splice(0)) e.resolve({ replies: [], streamed: true });
}

function noteFirstMove(s: Session, by: 'player' | 'ai'): void {
  if (s.firstMoveSent) return;
  s.firstMoveSent = true;
  capture('battleship_first_move', {
    character_id: s.characterId,
    by,
    ms_since_start: Date.now() - s.startedAt,
  });
}

// ── analytics + continuity OUT ───────────────────────────────────────────────

function endSession(
  s: Session,
  result: BATTLESHIPResult,
  // `reason` overrides the analytics reason only ('account_switch', 'app_quit').
  opts?: { silent?: boolean; reason?: string },
): void {
  if (s.status === 'ended') return;
  // No key, a refused key or spent playtime: the reaction and the fold would
  // only fail again.
  const quiet = s.creditQuiet || turnFailureNeedsSetup(s.aiTurnFailed);
  const phase = s.status;
  s.turnSeq++;
  dropComment(s);
  try { s.turnCtrl?.abort(); } catch { /* already done */ }
  s.turnCtrl = null;
  s.aiThinking = false;
  s.status = 'ended';
  s.result = result;
  s.queue?.dispose();
  s.queue = null;
  flushChatBuffer(s);
  // Given up or left: the board shows the end at once.
  if (result.reason !== 'all-ships-sunk') releaseBoard(s);
  push(s);

  const durationMs = Date.now() - s.startedAt;
  capture('battleship_game_ended', {
    character_id: s.characterId,
    duration_ms: durationMs,
    shots: s.playerShots + s.aiShots,
    shots_per_turn: s.shotsPerTurn,
    player_moves: s.playerShots,
    llm_moves: s.stats.llmMoves,
    // Always 0, kept so a dashboard can assert it: the engine never moves.
    engine_moves: 0,
    retries: s.stats.retries,
    illegal_moves: s.stats.illegal,
    failed_turns: s.stats.failedTurns,
    retry_clicks: s.stats.retryClicks,
    chat_replies: s.stats.chatReplies,
    comments: s.stats.comments,
    comments_dropped: s.stats.commentsDropped,
    answers_asked_again: s.stats.asksAgain,
    answers_lost: s.stats.answersLost,
    refused_calls: s.stats.refusedCalls,
    lines_checked: s.stats.linesChecked,
    lines_false: s.stats.linesFalse,
    spoke: s.spoke,
    ended_in: phase,
    reason: opts?.reason ?? result.reason,
    outcome: result.reason === 'abandoned' ? 'abandoned' : result.winner ?? 'draw',
  });

  // No "next time" check at the end of a board game; say so, like chess.
  void (async () => {
    try {
      const { capture: cap } = await loadAnalytics();
      const { reportNextStepNotRun } = await import('../playerEndNextStep');
      reportNextStepNotRun(
        { characterId: s.characterId, surface: 'battleship', outcome: 'not_covered', endReason: opts?.reason ?? result.reason, durationMs },
        cap,
      );
    } catch { /* analytics is never load-bearing */ }
  })();

  // Only once both sides have made a move: opening the game, hearing her first
  // line and leaving is not a game they played, nor anything to remember.
  let row: Promise<void> = Promise.resolve();
  const answer = result.reason === 'resign' ? s.heldAnswer : null;
  const endedAt = Date.now();
  if (s.playerShots > 0 && s.aiShots > 0) {
    row = trackScopedWrite((async () => {
      let name = 'your companion';
      let personaExpanded: string | undefined;
      let zh = false;
      try {
        const c = await getCharacter(s.characterId);
        if (c?.name) name = c.name;
        personaExpanded = c?.persona?.expanded;
        if (c && companionLanguageFor(c, await loadConfig()).language === 'zh') zh = true;
      } catch { /* generic name */ }
      if (answer) await answer;
      const ev: ChatMessage = {
        id: randomUUID(),
        role: 'system',
        text: playSummaryText(name, zh ? BATTLESHIP_GAME_NAME_ZH : BATTLESHIP_GAME_NAME, durationMs, zh ? 'zh' : undefined),
        ts: answer ? Date.now() : endedAt,
        event: { kind: 'play', game: BATTLESHIP_GAME_NAME, durationMs, result: resultText(s, result), fleet: fleetGame(s.history, result.reason === 'all-ships-sunk' ? undefined : result.reason) },
      };
      try {
        // The history has it at once; only the screen waits for the board.
        await chatStore.appendMessage(s.characterId, ev);
        await untilShown(s);
        requireDeps().pushChatMessage(s.characterId, ev);
      } catch { /* best-effort */ }
      if (!quiet) void foldIfDue(s.characterId, personaExpanded).catch(() => {});
    })());
    s.row = row.catch(() => {}).then(() => { s.row = null; });
  }

  if (!opts?.silent && !quiet && result.reason !== 'abandoned') {
    // After a held answer, so she knows what she has just said.
    void (async () => {
      if (answer) await answer;
      await runGameOverTurn(s, row, endedAt);
    })().catch(() => {});
  }
}

/**
 * How the game ended, one sentence for the model on the play row (T829): with
 * only "You and Sui played Fleet Battle" she had nothing to go on when asked
 * "who won?" later, and a game-over line that failed took the result with it.
 * By name: the row's own "You" is the player.
 */
export function resultText(s: Pick<Session, 'names' | 'aiGrid' | 'playerGrid'>, result: BATTLESHIPResult): string {
  const { player, me } = s.names;
  if (result.reason === 'abandoned' || !result.winner) return 'Nobody won; the game was left before it was finished.';
  const [won, lost, grid] = result.winner === 'player' ? [player, me, s.playerGrid] : [me, player, s.aiGrid];
  if (result.reason === 'resign') return `${lost} gave up, so ${won} won.`;
  const left = grid.ships.filter((x) => !x.sunk).length;
  return `${won} won by sinking all five of ${lost}'s ships, with ${left} of ${won}'s own still afloat.`;
}

/** `row`: the play row on its way into the chat, which her line comes after. */
async function runGameOverTurn(s: Session, row: Promise<void>, endedAt: number): Promise<void> {
  const r = await runBoardTurn({
    surface: 'battleship',
    characterId: s.characterId,
    kind: 'game-over',
    since: endedAt,
    contract: (shape) => contractBlock(s, shape),
    turnBlock: s.result ? { table: '', ask: gameOverBlock(s, s.result, s.names.player) } : turnBlock(s, 'game-over', null),
    gameLog: s.gameLog,
    clock: s.clock,
    tools: toolsFor(s),
    voiceCall: isCallActive(s.characterId),
    maxHops: 2,
    maxTokens: SHOT_MAX_TOKENS,
    isStale: () => sessions.get(s.characterId) !== s,
    onTool: async (tu) => ({ note: `The game is over; "${tu.name}" does nothing now. Say your line, or nothing.`, isError: true }),
    registerAbort: (ctrl, done) => {
      if (!done) s.reactionCtrl = ctrl;
      else if (s.reactionCtrl === ctrl) s.reactionCtrl = null;
    },
    pushChatMessage: requireDeps().pushChatMessage,
    ...(salvo(s) ? { hold: () => untilShown(s).then(() => row) } : {}),
    onUnread: (what) => noteUnread(s, what),
    onRefused: () => { s.stats.refusedCalls++; },
    provider: providerOverride,
  });
  if (r.spoken.length) s.spoke = true;
}

// ── rules ────────────────────────────────────────────────────────────────────

function shipAt(grid: BATTLESHIPGrid, row: number, col: number): BATTLESHIPShip | null {
  for (const ship of grid.ships) {
    if (ship.cells.some((cell) => cell.row === row && cell.col === col)) return ship;
  }
  return null;
}

export function allShipsSunk(grid: BATTLESHIPGrid): boolean {
  return grid.ships.length > 0 && grid.ships.every((ship) => ship.sunk);
}

/** How many shots the side whose turn it is has now. */
function shotsThisTurn(s: Session): number {
  const first = s.playerShots + s.aiShots === 0;
  const open = (s.turn === 'ai' ? s.playerGrid : s.aiGrid).cells.flat().filter((c) => !fired(c)).length;
  return Math.min(first ? battleshipFirstTurnShots(s.shotsPerTurn) : s.shotsPerTurn, open);
}

/** The shots of one side's last turn, in order: nobody else fires inside a turn. */
function lastTurn(history: ReadonlyArray<BATTLESHIPShotRecord>, by: 'player' | 'ai'): BATTLESHIPShotRecord[] {
  let end = history.length;
  while (end > 0 && history[end - 1].by !== by) end--;
  let from = end;
  while (from > 0 && history[from - 1].by === by) from--;
  return history.slice(from, end);
}

/** What a turn is called in the facts: "shot" in the classic game. */
type Rule = { shotsPerTurn?: number };
const salvo = (s: Rule): boolean => (s.shotsPerTurn ?? 1) > 1;
const turnWord = (s: Rule): string => (salvo(s) ? 'turn' : 'shot');

/**
 * One turn's shots onto the board, one after the other. Once the last ship is
 * down the rest of them are not fired.
 */
function landShots(s: Session, by: 'player' | 'ai', cells: ReadonlyArray<Cell>): BATTLESHIPShotRecord[] {
  const target = by === 'player' ? s.aiGrid : s.playerGrid;
  const shots: BATTLESHIPShotRecord[] = [];
  for (const c of cells) {
    shots.push(applyShot(s, by, c.row, c.col));
    if (allShipsSunk(target)) break;
  }
  logTurn(s, by, shots);
  // A turn that comes while the last one is still landing on the board waits behind it.
  s.boardBusyUntil = Math.max(Date.now(), s.boardBusyUntil + BATTLESHIP_TURN_GAP_MS) + shots.length * BATTLESHIP_SHOT_GAP_MS;
  return shots;
}

/**
 * Fire at (row, col) on the target's board. The caller checked the cell was
 * not fired at before. Records the shot for the board.
 */
function applyShot(s: Session, by: 'player' | 'ai', row: number, col: number): BATTLESHIPShotRecord {
  const target = by === 'player' ? s.aiGrid : s.playerGrid;
  const view = by === 'player' ? s.aiVisibleGrid : null;
  if (by === 'player') s.playerShots++;
  else s.aiShots++;
  const ship = shipAt(target, row, col);
  let rec: BATTLESHIPShotRecord;
  if (ship) {
    target.cells[row][col] = 'hit';
    if (view) view.cells[row][col] = 'hit';
    if (ship.cells.every((c) => target.cells[c.row][c.col] === 'hit')) {
      ship.sunk = true;
      for (const c of ship.cells) {
        target.cells[c.row][c.col] = 'sunk';
        if (view) view.cells[c.row][c.col] = 'sunk';
      }
      rec = { by, row, col, hit: true, sunkShip: ship.name };
    } else {
      rec = { by, row, col, hit: true, sunkShip: null };
    }
  } else {
    target.cells[row][col] = 'miss';
    if (view) view.cells[row][col] = 'miss';
    rec = { by, row, col, hit: false, sunkShip: null };
  }
  s.history.push(rec);
  s.lastActivityAt = Date.now();
  return rec;
}

/** One line of the move log per turn. */
function logTurn(s: Session, by: 'player' | 'ai', shots: ReadonlyArray<BATTLESHIPShotRecord>): void {
  const shooter = by === 'ai' ? s.names.me : s.names.player;
  const targetName = by === 'ai' ? s.names.player : s.names.me;
  const what = (h: BATTLESHIPShotRecord): string => (h.sunkShip ? `hit and sank ${targetName}'s ${h.sunkShip}` : h.hit ? 'hit' : 'miss');
  const name = (h: BATTLESHIPShotRecord): string => battleshipCellName(h.row, h.col);
  const count = `${inWords(shots.length)} ${shots.length === 1 ? 'shot' : 'shots'}`;
  s.gameLog.push({
    ts: Date.now(),
    // Both sides by name: with "You fired at E4: hit." and "They fired at
    // F5: hit and sank your battleship." the model had to flip both pronouns
    // to talk to the player, and told them "they sank my destroyer, you sank
    // nothing" (3 of 4 characters, T567 probe) or tipped them toward E4, its
    // own hit on their board.
    // No cell for its own shots (the move turn lists them): with the cells
    // in the thread it told the player "your E4 hit is still floating" for
    // its own hit on the player's ships (T567 probe).
    text: salvo(s)
      ? by === 'ai'
        ? `(game) ${shooter} fired ${count} at ${targetName}'s ships: ${shots.map(what).join(', ')}.`
        : `(game) ${shooter} fired ${count} at ${targetName}'s board: ${shots.map((h) => `${name(h)} ${what(h)}`).join(', ')}.`
      : by === 'ai'
        ? `(game) ${shooter} fired at ${targetName}'s ships: ${what(shots[0])}.`
        : `(game) ${shooter} fired at ${name(shots[0])} on ${targetName}'s board: ${what(shots[0])}.`,
  });
}

// ── prompts ──────────────────────────────────────────────────────────────────

const FIRE_TOOL = {
  name: 'fire',
  description:
    'Fire one shot at their board on your turn. Name the cell as the board labels it: row letter A to J, ' +
    'then column 1 to 10, like "B7". A cell you already fired at is not allowed.',
  input_schema: {
    type: 'object' as const,
    properties: {
      cell: { type: 'string', description: 'The cell, like "B7" (row A-J, column 1-10).' },
      // No say field: a line written in the same call as the shot had no facts
      // in front of it and no result (T829). She talks after it lands.
      talk: {
        type: 'boolean',
        description:
          'Optional. True when you want to say something to them once this shot has landed. Leave it out on most shots.',
      },
    },
    required: ['cell'],
  },
};

/** The same tool for a turn of more than one shot: one call names them all. */
const salvoFireTool = (shots: number) => ({
  name: 'fire',
  description:
    `Fire your shots for this turn at their board, all in one call: ${inWords(shots)} different cells, or fewer when the ` +
    'turn says so. Name each cell as the board labels it: row letter A to J, then column 1 to 10, like "B7". A cell you ' +
    'already fired at is not allowed.',
  input_schema: {
    type: 'object' as const,
    properties: {
      cells: {
        type: 'array',
        items: { type: 'string' },
        // One at least: after a cell that did not count only the missing ones are sent.
        minItems: 1,
        maxItems: shots,
        description: 'One cell for each shot, each like "B7" (row A-J, column 1-10).',
      },
      talk: {
        type: 'boolean',
        description:
          'Optional. True when you want to say something to them once these shots have landed. Leave it out on most turns.',
      },
    },
    required: ['cells'],
  },
});

/**
 * She names every cell of a ship, and its row or column first. With a start
 * cell and "right" or "down" she had to work out where each ship ends, and
 * about half of her first layouts ran off the board or crossed (T829).
 */
const PLACE_FLEET_TOOL = {
  name: 'place_fleet',
  description:
    'Place all five of your ships on your own board before the battle, in one call. A ship lies straight in one row ' +
    'or one column, on cells next to each other; it never bends. For each ship name that row or column first, then ' +
    'every cell it covers, in order. No two ships share a cell. ' +
    'Sizes: carrier 5, battleship 4, cruiser 3, submarine 3, destroyer 2.',
  input_schema: {
    type: 'object' as const,
    properties: {
      ships: {
        type: 'array',
        // One at least: after a clash only the ships still to place are sent.
        minItems: 1,
        maxItems: 5,
        items: {
          type: 'object',
          properties: {
            ship: { type: 'string', enum: [...BATTLESHIP_SHIP_NAMES] },
            line: { type: 'string', description: 'The one row or column it lies in, like "row C" or "column 2".' },
            cells: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Every cell it covers in that row or column, in order, like ["C2","C3","C4"] in row C or ["C2","D2","E2"] in column 2.',
            },
          },
          required: ['ship', 'line', 'cells'],
        },
      },
    },
    required: ['ships'],
  },
};

/** One fixed array for every turn kind (tools lead the cache prefix). */
const CLASSIC_TOOLS = [FIRE_TOOL, PLACE_FLEET_TOOL, REMEMBER_TOOL];
function toolsFor(s: Session): ReadonlyArray<unknown> {
  return salvo(s) ? [salvoFireTool(s.shotsPerTurn), PLACE_FLEET_TOOL, REMEMBER_TOOL] : CLASSIC_TOOLS;
}

async function playerNameOf(): Promise<string> {
  const config = await loadConfig();
  return (config.preferred_name ?? '').trim() || 'the player';
}

function contractBlock(s: Session, shape: TurnShape): string {
  const playerName = s.names.player;
  const me = s.names.me;
  const many = salvo(s);
  const shots = inWords(s.shotsPerTurn);
  return [
    '# FLEET BATTLE',
    `You are playing a casual game of Fleet Battle against ${playerName} inside the Sei app.`,
    'The rules: each side has a 10x10 board, rows A to J from the top and columns 1 to 10 from the left, with five ' +
      'hidden ships: carrier (5 cells), battleship (4), cruiser (3), submarine (3) and destroyer (2). First each side ' +
      'places its own ships. ' +
      (many
        ? `Then you take turns firing at the other board, ${shots} shots a turn, each at its own cell. All ${shots} are chosen ` +
          `before the first one lands, and it stays ${shots} however many hit; only the side that starts has ` +
          `${inWords(battleshipFirstTurnShots(s.shotsPerTurn))} in the first turn of the game. Each shot is a hit or a miss, `
        : 'Then you take turns firing one shot at a cell on the other board, one shot per turn even ' +
          'after a hit; the shot is a hit or a miss, ') +
      'and a ship sinks once all its cells are hit. Sink all five of theirs ' +
      'before they sink yours to win. Ships can sit anywhere, so no part of the board is better than another. ' +
      // T573: Lyra taught "the cells around a sunk ship are empty", Sui "each
      // X is a separate ship", both wrong here.
      'Ships may touch, side by side or end to end, so the cells around a sunk ship can still hold another ' +
      'ship, and hits next to each other can be one ship or two. A hit cell stays a plain hit until every cell of ' +
      'that ship is hit; only then does the ship sink and get named.',
    'You make your own choices and you play to win. Before the battle, place your own fleet with place_fleet(). ' +
      (many
        ? `On your turn, call fire() once with ${shots} different cells you have not fired at. When you hit a ship, its other ` +
          'cells are next to that hit along a straight line, so follow it up until it sinks; you can try several of ' +
          'those cells in one turn. '
        : 'On your turn, call fire() with one cell you have not fired at. When you hit a ship, its other cells are next ' +
          'to that hit along a straight line, so follow it up until it sinks. ') +
      'That is how your turn happens; describing it does nothing.',
    // One sentence, not "work it out": see connect4's contract (T829).
    `On your turn (${many ? 'your shots' : 'a shot'}, or placing your fleet), plain text is private: nobody else sees it, and one short ` +
      'sentence about what matters on the board is plenty. When you want to say something out loud, set talk to true in ' +
      `fire(): your moment to say it comes right after the ${many ? 'shots have' : 'shot has'} landed.`,
    'Table talk: talk like yourself. Groan, gloat, needle them. One short line, the length of a text message. ' +
      'Talk when something happens: their shot hit or sank one of yours, or your shot hit or sank one of theirs. ' +
      (many
        ? 'It is one line for the whole turn, never one for each shot, and a quiet turn is the normal case, so leave talk ' +
          'out unless you have something to say. The board shows your shots by itself, so there is no need to name their ' +
          'cells, and never talk through your analysis. You speak after your shots have landed:'
        : 'A quiet shot is the normal case, so leave talk out unless you have something to say. The board shows your ' +
          'shot by itself, so there is no need to name its cell, and never talk through your analysis. You speak after ' +
          'your shot has landed:') +
      ` the app shows you what happened and you answer ${shape.answer ? 'with answer()' : 'in text'}. The screen shows how many ` +
      'ships each side has left, so there is no need to count them. To their face they are "you", never "they"; say ' +
      '"your ships" for theirs and "my ships" for yours; "my side", "our", "we" or "row A is mine" leave them ' +
      'guessing whose board you mean. Do not open ' +
      'with "ok", "okay" or "alright", and do not repeat a line you already said this game.',
    `Where your own ships are is hidden from ${playerName}. ${playerName} has to find them by shooting, and that is ` +
      'the whole game: naming the corner, side, row or area you put them in, or a cell where one still floats, tells ' +
      `${playerName} where to shoot and costs you the game. You can still tease and bluff about your fleet, the way ` +
      'you would across a real table.',
    chatReplyRule(shape),
    `When ${playerName} wants to know where to shoot, the only cells you can tip are the ones next to ` +
      `${playerName}'s open hits; with no open hit there is no cell to tip, only a way to search.`,
    `${TEACHING_LEAD} Start with the rules in a few plain words: both sides hid five ships, 5, 4, 3, 3 and 2 cells ` +
      `long, in straight lines; you take turns firing ${many ? `${shots} shots at cells` : 'one shot at a cell'} on the other board; a shot is a hit or a ` +
      'miss; a ship sinks when all its cells are hit; whoever sinks the whole other fleet first wins. Then give the ' +
      'tips that work, one at a time, when they fit what just happened on their side: after a hit, fire at the cells ' +
      'right next to it (up, down, left, right); once two hits line up, keep going along that line until the ship ' +
      'sinks; with no hit to follow, spread the shots out, every other cell like a checkerboard, since every ship is ' +
      `at least two cells long. While they are learning, what you say after your ${many ? 'shots' : 'shot'} can be one of these tips about ` +
      `their last ${many ? 'shots' : 'shot'} instead of table talk.`,
    `Write only your own lines, never lines for ${playerName}, and no bracketed stage directions. ` +
      `Lines starting with "(game)" come from the app, never from them. The move lines name both sides ` +
      `(${many ? `"${playerName} fired ${shots} shots at ${me}'s board"` : `"${playerName} fired at F5 on ${me}'s board"`}), and in them ${me} is you: when ${playerName} sinks ` +
      `${me}'s cruiser, you say "you sank my cruiser". ` +
      'The app tells you whose turn it is.',
    gameNoteRule(playerName, me, shape),
    'Save something with remember() only if it is about them as a person, not the game itself.',
  ].join('\n\n');
}

/** A board as text: "." unknown/empty, "o" miss, "X" hit, "#" sunk, "S" own ship. */
function gridText(grid: BATTLESHIPGrid, showShips: boolean): string {
  // Three characters a cell (T573): with two, the header ran " 9" and "10"
  // together as "910".
  const header = `   ${Array.from({ length: COLS }, (_, i) => String(i + 1).padStart(3, ' ')).join('')}`;
  const lines = grid.cells.map((row, r) => {
    const cells = row
      .map((c) => {
        if (c === 'miss') return '  o';
        if (c === 'hit') return '  X';
        if (c === 'sunk') return '  #';
        if (c === 'ship') return showShips ? '  S' : '  .';
        return '  .';
      })
      .join('');
    return `${String.fromCharCode(65 + r)}  ${cells}`;
  });
  return [header, ...lines].join('\n');
}

/**
 * The ships of one fleet still afloat, counted and by name (T573): "3 of 5
 * afloat: carrier (5 cells), ...". Counts are given, never left to her:
 * "still two ships each" with one each (T568 games).
 */
export function afloatText(grid: Pick<BATTLESHIPGrid, 'ships'>): string {
  const afloat = grid.ships.filter((sh) => !sh.sunk);
  const names = afloat.map((sh) => `${sh.name} (${sh.size} cells)`).join(', ');
  return `${afloat.length} of ${grid.ships.length || 5} afloat${names ? `: ${names}` : ''}`;
}

/** The ships of one fleet that sank, counted, with the row or column each lay in (T577): "Kai sank 2 of them: ...". */
export function sunkText(grid: Pick<BATTLESHIPGrid, 'ships'>, sinker: string): string {
  const sunk = grid.ships.filter((sh) => sh.sunk);
  return `${sinker} sank ${sunk.length ? `${sunk.length} of them: ${sunk.map(sunkShipText).join(', ')}` : 'none of them yet'}`;
}

/**
 * Who is ahead, and by what (T829). No line said it, and asked "who is
 * winning?" with four ships sunk against three Sui gave every number right
 * and then told the player "you're ahead".
 */
export function scoreText(s: Pick<Session, 'names' | 'playerGrid' | 'aiGrid'>): string {
  const P = s.names.player;
  const count = (g: BATTLESHIPGrid): number => g.ships.filter((sh) => sh.sunk).length;
  const mine = count(s.playerGrid);
  const theirs = count(s.aiGrid);
  const lead = mine === theirs ? 'It is even' : mine > theirs ? 'You are ahead' : `${cap(P)} is ahead`;
  const ships = (n: number): string => `${n} ship${n === 1 ? '' : 's'}`;
  return `${lead}: you sank ${ships(mine)} of ${P}'s, and ${P} sank ${ships(theirs)} of yours.`;
}

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;

/**
 * A ship's cells as the line a player sees on the board (T577): "B6 to D6,
 * down column 6" or "A1 to A5, across row A". A row is a letter, a column a
 * number.
 */
export function shipLineText(sh: Pick<BATTLESHIPShip, 'cells'>): string {
  const cells = [...sh.cells].sort((a, b) => a.row - b.row || a.col - b.col);
  if (cells.length === 0) return '';
  const f = cells[0];
  const l = cells[cells.length - 1];
  const across = cells.every((c) => c.row === f.row);
  return (
    `${battleshipCellName(f.row, f.col)} to ${battleshipCellName(l.row, l.col)}, ` +
    (across ? `across row ${String.fromCharCode(65 + f.row)}` : `down column ${f.col + 1}`)
  );
}

/** A sunk ship for the facts: "destroyer (A1 to A2, across row A)". Sunk ships are on show to both sides. */
function sunkShipText(sh: Pick<BATTLESHIPShip, 'name' | 'cells'>): string {
  const line = shipLineText(sh);
  return line ? `${sh.name} (${line})` : sh.name;
}

/** Cell names of a grid in row order, picked by state. */
function cellsWhere(grid: BATTLESHIPGrid, pick: (c: BATTLESHIPGrid['cells'][number][number]) => boolean): string[] {
  const out: string[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) if (pick(grid.cells[r][c])) out.push(battleshipCellName(r, c));
  }
  return out;
}

const fired = (c: string): boolean => c === 'hit' || c === 'miss' || c === 'sunk';

/**
 * The open hits on a grid as the runs a player sees ("E2 to E4, 3 hits in a
 * line across row E (the ends of the line not fired at yet: E1, E5)"), each
 * with the cells next to it not fired at. Move turns (her hits) and chat
 * facts (both sides) share it.
 */
export function openHitRuns(grid: BATTLESHIPGrid): string[] {
  return hitRuns(grid).map((r) => r.text);
}

/** The same runs, each with the cells a next shot can try: the open ends of a line, else every cell next to it. */
function hitRuns(grid: BATTLESHIPGrid): Array<{ text: string; next: string[] }> {
  // T573: grouped into the runs a player sees. Listed one by one, Haiku 5.5
  // fired across a two-hit line as often as along it, and its says named the
  // wrong direction ("three in a row going up and down" for E6-E8).
  const inside = (r: number, c: number): boolean => r >= 0 && r < ROWS && c >= 0 && c < COLS;
  const open = (r: number, c: number): boolean => inside(r, c) && !fired(grid.cells[r][c]);
  const name = ([r, c]: [number, number]): string => battleshipCellName(r, c);
  const around = (r: number, c: number): Array<[number, number]> => [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]];
  const seen = new Set<string>();
  const parts: Array<{ text: string; next: string[] }> = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (grid.cells[r][c] !== 'hit' || seen.has(`${r},${c}`)) continue;
      // The run of touching hits (up, down, left, right) this one is part of.
      const group: Array<[number, number]> = [];
      const stack: Array<[number, number]> = [[r, c]];
      seen.add(`${r},${c}`);
      while (stack.length) {
        const [cr, cc] = stack.pop()!;
        group.push([cr, cc]);
        for (const [nr, nc] of around(cr, cc)) {
          if (inside(nr, nc) && grid.cells[nr][nc] === 'hit' && !seen.has(`${nr},${nc}`)) {
            seen.add(`${nr},${nc}`);
            stack.push([nr, nc]);
          }
        }
      }
      group.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const near = new Set<string>();
      for (const [cr, cc] of group) for (const [nr, nc] of around(cr, cc)) if (open(nr, nc)) near.add(name([nr, nc]));
      const besideCells = [...near];
      const beside = besideCells.join(', ') || 'none';
      if (group.length === 1) {
        parts.push({ text: `${name(group[0])} alone (next to it, not fired at yet: ${beside})`, next: besideCells });
        continue;
      }
      const oneRow = group.every(([gr]) => gr === group[0][0]);
      const oneCol = group.every(([, gc]) => gc === group[0][1]);
      if (oneRow || oneCol) {
        const [fr, fc] = group[0];
        const [lr, lc] = group[group.length - 1];
        const ends: Array<[number, number]> = oneRow ? [[fr, fc - 1], [lr, lc + 1]] : [[fr - 1, fc], [lr + 1, lc]];
        const openEnds = ends.filter(([er, ec]) => open(er, ec)).map(name);
        const where = oneRow ? `in a line across row ${String.fromCharCode(65 + fr)}` : `in a line down column ${fc + 1}`;
        parts.push({
          next: openEnds.length ? openEnds : besideCells,
          text: `${name(group[0])} to ${name(group[group.length - 1])}, ${group.length} hits ${where} ` +
            (openEnds.length
              ? `(the ends of the line not fired at yet: ${openEnds.join(', ')})`
              : '(both ends of the line are already fired at or off the board, so these hits are more than one ' +
                `ship side by side; next to them, not fired at yet: ${beside})`),
        });
        continue;
      }
      parts.push({
        next: besideCells,
        text: `${group.map(name).join(', ')}, touching but not in one straight line, so more than one ship ` +
          `(next to them, not fired at yet: ${beside})`,
      });
    }
  }
  return parts;
}

/**
 * Move turns: where it may not shoot again, as a list (the shorter side:
 * the cells fired at, or past half the board the cells still open). Haiku
 * 5.5 re-fired old cells up to 48 times a game reading the grid alone.
 */
export function firedCellsText(grid: BATTLESHIPGrid): string {
  const done = cellsWhere(grid, fired);
  if (done.length === 0) return '';
  if (done.length <= (ROWS * COLS) / 2) return `Cells you already fired at (never again): ${done.join(', ')}.`;
  return `The only cells you have not fired at: ${cellsWhere(grid, (c) => !fired(c)).join(', ')}.`;
}

/**
 * Move turns: the cells not fired at where the smallest ship still afloat
 * has room, when misses, sunk ships and the edge box some cells in (T573).
 * Only what she can see on their board: a cell she has not fired at counts as
 * open whatever it holds. A strong player rules out the boxed-in cells at a
 * glance; Sui spent 58 shots in a row on misses hunting the last destroyer,
 * many of them single cells walled in by misses. '' when every cell not
 * fired at still has room.
 */
export function roomCellsText(grid: BATTLESHIPGrid, player: string): string {
  const afloat = grid.ships.filter((sh) => !sh.sunk);
  if (afloat.length === 0) return '';
  const smallest = afloat.reduce((a, b) => (b.size < a.size ? b : a));
  const L = smallest.size;
  const usable = (r: number, c: number): boolean =>
    r >= 0 && r < ROWS && c >= 0 && c < COLS && grid.cells[r][c] !== 'miss' && grid.cells[r][c] !== 'sunk';
  const hasRoom = (r: number, c: number): boolean => {
    for (const [dr, dc] of [[0, 1], [1, 0]] as const) {
      for (let start = -(L - 1); start <= 0; start++) {
        let ok = true;
        for (let k = 0; k < L && ok; k++) ok = usable(r + dr * (start + k), c + dc * (start + k));
        if (ok) return true;
      }
    }
    return false;
  };
  const open: string[] = [];
  const room: string[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (fired(grid.cells[r][c])) continue;
      open.push(battleshipCellName(r, c));
      if (hasRoom(r, c)) room.push(battleshipCellName(r, c));
    }
  }
  if (room.length === open.length) return '';
  return (
    `${cap(player)}'s smallest ship still afloat is the ${smallest.name} (${L} cells). The cells not fired at with room ` +
    `for it: ${room.join(', ') || 'none'}.`
  );
}

/** One shot's result in plain words: "a hit", "a miss", "it sank your cruiser". */
function shotText(h: BATTLESHIPShotRecord, whose: string): string {
  return h.sunkShip ? `it sank ${whose} ${h.sunkShip}` : h.hit ? 'a hit' : 'a miss';
}

/** How many shots back each side the note shows. */
const NOTE_SHOTS = 3;

/**
 * One side's shots counted, and the last few with their results. The counts
 * are T829: shot turns gave only the player's hits, and "two misses each" was
 * said four times to a player who had fired once.
 */
function shotsText(s: Pick<Session, 'history'> & Rule, by: 'player' | 'ai', P: string): string {
  const { history } = s;
  const shots = history.filter((h) => h.by === by);
  const who = by === 'ai' ? 'You' : cap(P);
  const whose = by === 'ai' ? `${P}'s` : 'your';
  if (shots.length === 0) return `${who} ${by === 'ai' ? 'have' : 'has'} not fired yet.`;
  const hits = shots.filter((h) => h.hit).length;
  // Her own shots without their cells: with them in the talk she tipped the
  // player toward her own hits (T567).
  const say = (h: BATTLESHIPShotRecord): string =>
    `${by === 'player' ? `${battleshipCellName(h.row, h.col)}, ` : ''}${shotText(h, whose)}`;
  const counts =
    `${who} fired ${n(shots.length, 'shot', 'shots')} at ${whose} fleet: ${n(hits, 'hit', 'hits')}, ` +
    `${n(shots.length - hits, 'miss', 'misses')}.`;
  if (salvo(s)) return `${counts} ${by === 'ai' ? 'Your' : `${cap(P)}'s`} last turn: ${lastTurn(history, by).map(say).join('; ')}.`;
  const [last, ...before] = shots.slice(-NOTE_SHOTS).reverse();
  return (
    `${counts} ${by === 'ai' ? 'Your' : `${cap(P)}'s`} last shot: ${say(last)}.` +
    (before.length ? ` Before that: ${before.map(say).join('; ')}.` : '')
  );
}

/**
 * The note's view of the table, one text for shot turns and chat replies.
 *
 * T829, measured on 18 real games: 27 wrong lines in 329, and in 23 of them
 * the right fact stood in her note with its owner swapped in what she said
 * ("two of mine sunk, my destroyer and my carrier" for the two of the
 * player's she had sunk). So the note is now seen from her chair in two parts
 * that never mix, her fleet and theirs: "you" is always her, as in the system
 * prompt, and the player is always named. Before, the facts were written in
 * the words her line is spoken in ("you" = the player, T573), and then with
 * both sides by name.
 * Counts and who is ahead are stated, never left to her to work out.
 */
export function tableText(
  s: Pick<Session, 'names' | 'playerGrid' | 'aiGrid' | 'history'> & Rule,
  mode: 'move' | 'chat',
): string {
  const P = s.names.player;
  const mineOpen = openHitRuns(s.playerGrid);
  const theirsOpen = openHitRuns(s.aiGrid);
  const lines = [
    'What you see on the table:',
    `- ${scoreText(s)}`,
    '',
    `YOUR FLEET, the one ${P} shoots at. ${cap(P)} cannot see where your ships are.`,
    `- Your ships: ${afloatText(s.aiGrid)}. ${sunkText(s.aiGrid, cap(P))}.`,
    `- ${shotsText(s, 'player', P)}`,
    `- ${cap(P)}'s open hits, on a ship of yours that still floats: ${theirsOpen.join('; ') || 'none'}.`,
  ];
  if (mode === 'chat') {
    // Every cell the player fired at with its result (T577: a bare list left
    // the results to memory, "you never fired at D6. that miss was at A6").
    const cells = (st: string): string => cellsWhere(s.aiGrid, (c) => c === st).join(', ') || 'none';
    if (s.history.some((h) => h.by === 'player')) {
      lines.push(`- All of ${P}'s shots: misses ${cells('miss')}; open hits ${cells('hit')}; cells of your sunk ships ${cells('sunk')}.`);
    }
  }
  lines.push(
    '',
    `${P.toUpperCase()}'S FLEET, the one you shoot at. You cannot see where the ships are.`,
    `- ${cap(P)}'s ships: ${afloatText(s.playerGrid)}. ${sunkText(s.playerGrid, 'You')}.`,
    `- ${shotsText(s, 'ai', P)}`,
    // Her open hits are X marks on the player's own board, and players ask
    // about them ("are the x's on e8 to h8 one ship?", T573).
    `- Your open hits, on a ship of ${P}'s that still floats: ${mineOpen.join('; ') || 'none'}.` +
      (mode === 'chat' && mineOpen.length ? ` They are on ${P}'s own board, where ${P} never shoots.` : ''),
  );
  if (mode === 'move') {
    lines.push(
      `The board with ${P}'s fleet ("." not fired at yet, "o" you missed, "X" your open hit, "#" a ship you sank):`,
      gridText(s.playerGrid, false),
    );
    const done = firedCellsText(s.playerGrid);
    if (done) lines.push(`- ${done}`);
    const room = roomCellsText(s.playerGrid, P);
    if (room) lines.push(`- ${room}`);
  }
  return lines.join('\n');
}

/**
 * The table as the line check reads it (lineCheck.ts): both sides by name, no
 * "you" anywhere, each board named after the one whose ships are on it. Her
 * hidden ships are not in it, so nothing she says about them can be judged.
 * `text` is what the player and she said: every cell named in it is looked up
 * on both boards, since most mix-ups are about a cell both of them fired at.
 */
export function checkTable(s: Pick<Session, 'names' | 'playerGrid' | 'aiGrid' | 'history' | 'turn' | 'status'> & Rule, text: string): string {
  const P = s.names.player;
  const M = s.names.me;
  const sunk = (g: BATTLESHIPGrid): number => g.ships.filter((x) => x.sunk).length;
  const byP = sunk(s.aiGrid);
  const byM = sunk(s.playerGrid);
  const board = (owner: string, shooter: string, by: 'player' | 'ai', g: BATTLESHIPGrid): string[] => {
    const shots = s.history.filter((h) => h.by === by);
    const hits = shots.filter((h) => h.hit).length;
    const cells = (st: string): string => cellsWhere(g, (c) => c === st).join(', ') || 'none';
    const last = shots.slice(-Math.max(NOTE_SHOTS, s.shotsPerTurn ?? 1)).reverse()
      .map((h) => `${battleshipCellName(h.row, h.col)} (${h.sunkShip ? `sank the ${h.sunkShip}` : h.hit ? 'a hit' : 'a miss'})`);
    return [
      `${owner.toUpperCase()}'S BOARD. ${cap(owner)}'s ships are here and only ${shooter} shoots here, so every hit here is ${shooter}'s hit on ${owner}'s ship.`,
      `- ${cap(owner)}'s ships: ${afloatText(g)}. ${sunkText(g, cap(shooter))}.`,
      `- ${cap(shooter)} fired ${n(shots.length, 'shot', 'shots')} here: ${n(hits, 'hit', 'hits')}, ${n(shots.length - hits, 'miss', 'misses')}.` +
        (last.length ? ` ${cap(shooter)}'s last shots, newest first: ${last.join(', ')}.` : ''),
      `- Every cell ${shooter} fired at here: misses ${cells('miss')}; hits on a ship that still floats ${cells('hit')}; cells of sunk ships ${cells('sunk')}.`,
      `- Hits ${shooter} can follow here: ${openHitRuns(g).join('; ') || 'none'}.`,
      `- Only ${shooter} looks for ships here.`,
    ];
  };
  const at = (r: number, c: number, by: 'player' | 'ai', who: string, owner: string, g: BATTLESHIPGrid): string => {
    const h = s.history.find((x) => x.by === by && x.row === r && x.col === c);
    if (!h) return `${who} has not fired there`;
    if (!h.hit) return `${who} fired there and missed`;
    const ship = shipAt(g, r, c);
    return ship?.sunk ? `${who} hit ${owner}'s ${ship.name} there, and it is sunk` : `${who} hit a ship of ${owner}'s there, and it still floats`;
  };
  const named = [...new Set([...text.matchAll(/(?<![A-Za-z0-9])([A-Ja-j])(10|[1-9])(?![A-Za-z0-9])/g)].map((m) => `${m[1].toUpperCase()}${m[2]}`))].slice(0, 8);
  return [
    `- ${cap(P)} sank ${n(byP, 'ship', 'ships')} of ${M}'s, and ${M} sank ${n(byM, 'ship', 'ships')} of ${P}'s: ${byP === byM ? 'it is even' : `${byP > byM ? P : M} is ahead`}.`,
    ...(s.status === 'active' ? [`- The next ${turnWord(s)} is ${s.turn === 'ai' ? M : P}'s.`] : []),
    '',
    ...board(M, P, 'player', s.aiGrid),
    '',
    ...board(P, M, 'ai', s.playerGrid),
    ...(named.length
      ? ['', 'THE CELLS THEY NAMED, on both boards', ...named.map((c) => {
          const [r, k] = [c.charCodeAt(0) - 65, Number(c.slice(1)) - 1];
          return `- ${c} on ${M}'s board: ${at(r, k, 'player', P, M, s.aiGrid)}. ${c} on ${P}'s board: ${at(r, k, 'ai', M, P, s.playerGrid)}.`;
        })]
      : []),
  ].join('\n');
}

/** What is false in this game besides a plain wrong fact, for the line check. */
export function checkRules(M: string, P: string): string {
  return (
    `${cap(P)} only ever shoots at ${M}'s board, and ${M} only ever at ${P}'s board. So the line is false when it tells ${P} to try, follow, finish or find ` +
    `something that is ${M}'s to hunt: a cell next to ${M}'s hits on ${P}'s board, the line ${M} is hitting, or a ship of ${P}'s own, the last one too. ` +
    `It is also false when it tells ${P} there is nothing to follow while the table lists a hit ${P} can follow.`
  );
}

/** The last turn of each side by name, for a line said right after hers. */
export function lastShotsText(s: Pick<Session, 'names' | 'history'>): string {
  const what = (turn: ReadonlyArray<BATTLESHIPShotRecord>, who: string, whose: string, then = ''): string[] =>
    turn.map(
      (h, i) =>
        `${i === 0 ? then : ''}${who} fired at ${battleshipCellName(h.row, h.col)} on ${whose}'s board and ` +
        (h.sunkShip ? `sank ${whose}'s ${h.sunkShip}.` : h.hit ? `hit a ship of ${whose}'s.` : 'missed.'),
    );
  const { player, me } = s.names;
  const theirs = lastTurn(s.history, 'player');
  return [...what(theirs, cap(player), me), ...what(lastTurn(s.history, 'ai'), me, player, theirs.length ? 'Then ' : '')].join(' ');
}

interface Region {
  label: string;
  rows: [number, number];
  cols: [number, number];
}

function regionLabel(where: string, rows: [number, number], cols: [number, number]): string {
  const L = (r: number): string => String.fromCharCode(65 + r);
  return `the ${where} (rows ${L(rows[0])} to ${L(rows[1])}, columns ${cols[0] + 1} to ${cols[1] + 1})`;
}

const PLACE_REGIONS: Region[] = [
  { label: regionLabel('top left', [0, 4], [0, 4]), rows: [0, 4], cols: [0, 4] },
  { label: regionLabel('top right', [0, 4], [5, 9]), rows: [0, 4], cols: [5, 9] },
  { label: regionLabel('bottom left', [5, 9], [0, 4]), rows: [5, 9], cols: [0, 4] },
  { label: regionLabel('bottom right', [5, 9], [5, 9]), rows: [5, 9], cols: [5, 9] },
  { label: regionLabel('middle', [2, 7], [2, 7]), rows: [2, 7], cols: [2, 7] },
];

/** The 3x3 blocks of their board an opening shot is nudged toward. */
const OPENING_REGIONS: Region[] = (() => {
  const bands: Array<[number, number]> = [
    [0, 2],
    [3, 6],
    [7, 9],
  ];
  const rowWords = ['top', 'middle', 'bottom'];
  const colWords = ['left', 'middle', 'right'];
  const out: Region[] = [];
  bands.forEach((rows, ri) =>
    bands.forEach((cols, ci) => {
      const where = ri === 1 && ci === 1 ? 'center' : `${rowWords[ri]} ${colWords[ci]}`;
      out.push({ label: regionLabel(where, rows, cols), rows, cols });
    }),
  );
  return out;
})();

function pickIndex(n: number, rand: () => number): number {
  return Math.min(n - 1, Math.max(0, Math.floor(rand() * n)));
}

/**
 * Placement turns: a per-game random part of the board and direction for her
 * two longest ships. The character still picks every cell itself, and nothing
 * checks that it went along; this only breaks the habit of the same layout
 * every game (carrier at A1 going right in 32 of 32 eval games). One area for
 * the whole fleet crowded it, so ships crossed; a looser one, for two or three
 * of them, brought the habit back (carrier across the top, battleship down the
 * right side, for every character, T829).
 */
export function placementLean(rand: () => number = Math.random): string {
  const pool = [...PLACE_REGIONS];
  const spot = (): string => {
    const [reg] = pool.splice(pickIndex(pool.length, rand), 1);
    return `runs ${rand() < 0.5 ? 'across' : 'down'} somewhere in ${reg.label}`;
  };
  return (
    `So they cannot guess your layout, this game your carrier ${spot()} and your battleship ${spot()}. ` +
    'The other three go wherever you like on the rest of the board, some across and some down.'
  );
}

/**
 * The first shot of a game: a per-game random region of their board (E5 was
 * the first shot in 30 of 30 eval games). The cell is still its own pick.
 */
export function openingLean(rand: () => number = Math.random, shotsPerTurn = 1): string {
  const reg = OPENING_REGIONS[pickIndex(OPENING_REGIONS.length, rand)];
  if (shotsPerTurn > 1) {
    return (
      `These are your first shots of the game. Pick one of the cells somewhere in ${reg.label} of their board, and the ` +
      'others wherever you like.'
    );
  }
  return `This is your first shot of the game. Pick a cell somewhere in ${reg.label} of their board.`;
}

function turnBlock(
  s: Session,
  kind: BoardTurnKind,
  retryNote: string | null,
  /** Chat-reply turns: the player's unanswered line(s), quoted at the end. */
  opts: { playerLines?: ReadonlyArray<string> } = {},
): TurnBlock {
  const playerLines = opts.playerLines ?? [];
  let table = '';
  const lines: string[] = [];
  // Its own ship cells ("S") only where it needs them. On a chat reply the
  // board shows only their shots on it: Haiku 5.5 told the player where its
  // ships were despite the rule (261128 eval).
  const showOwnShips = kind !== 'chat-reply' && kind !== 'game-over';
  if (s.status === 'preparing') {
    if (s.aiFleet === 'ready') {
      lines.push('Your fleet is placed. They are still placing theirs; the battle starts when they are done.');
      if (showOwnShips) lines.push(`Your board:\n${gridText(s.aiGrid, true)}`);
    } else {
      lines.push('The battle has not started. Each side is placing its ships.');
    }
  } else if (kind === 'chat-reply') {
    // No grids on a chat reply, only the table in words (tableText): the
    // grids came with move-turn words ("Their ships you sank: none yet.",
    // its own hits marked "X your hit"), and the model said them to the
    // player as is: "Your side has no sinks yet" right after the player sank
    // its destroyer, "you've got two hits lined up on F3 and F4" for its own
    // hits (T567 probe, 4 of 4 characters).
  } else {
    table = `${tableText(s, 'move')}\n`;
  }

  if (kind === 'place' && s.placeKept.length) {
    // A new try with some of her ships standing: they stay, so only the rest
    // is asked for. This says all the retry note would.
    lines.push(`Your fleet is not whole yet. ${fleetRestText(s.placeKept)}`);
  } else if (kind === 'place') {
    lines.push(
      'Place your fleet now: call place_fleet() with all five ships, each with its row or column and the cells it lies on. ' +
        'Choose the spots yourself; they stay hidden from them.',
    );
    lines.push(s.placeLean);
    if (retryNote) lines.push(retryNote);
  } else if (kind === 'move') {
    const want = shotsThisTurn(s);
    lines.push(
      salvo(s)
        ? `It is YOUR turn, ${s.names.me}, and you have ${inWords(want)} ${want === 1 ? 'shot' : 'shots'}.`
        : `It is YOUR shot, ${s.names.me}.`,
    );
    if (s.aiShots === 0) lines.push(s.openingLean);
    // Some of her shots stand from the try before: only the rest is asked for,
    // which says all the retry note would.
    if (s.fireKept.length) lines.push(`Your turn is not whole yet. ${shotsRestText(s.fireKept, want)}`);
    else if (retryNote) lines.push(retryNote);
    if (s.recentLines.length) {
      lines.push(`Your recent lines: ${s.recentLines.map((l) => `"${l}"`).join(' / ')}. Do not say these again or anything close to them.`);
    }
    if (s.talkedLastMove) {
      // Firm (T568): with "unless their shot really calls for one" it
      // talked on 3 of 4 shots and most wrong claims were in those lines.
      lines.push(`You talked with your last ${turnWord(s)}, so leave talk out this time.`);
    }
    lines.push(
      `If it helps, note in one short sentence what matters most on the board, then call fire() with ${cellsToName(want - s.fireKept.length)}. ` +
        `Set talk to true only when you want to say something after ${salvo(s) ? 'they land' : 'it lands'}.`,
    );
  } else if (kind === 'chat-reply') {
    if (s.status === 'active') {
      table = `${tableText(s, 'chat')}\n`;
      lines.push(s.turn === 'ai' ? `The next ${turnWord(s)} is yours.` : `The next ${turnWord(s)} is ${s.names.player}'s.`);
    }
    if (s.aiTurnFailed) {
      lines.push(
        `Your last try to ${s.status === 'preparing' ? 'place your fleet' : 'shoot'} did not work, so nothing more ` +
          'happens until they press Try again. If they ask, say it failed and they can press Try again.',
      );
    } else if (aiTurnKind(s)) {
      lines.push('Your own turn comes on its own right after this reply.');
    }
    lines.push(unansweredNote(playerLines, s.names));
  }
  return { table, ask: lines.join('\n') };
}

/**
 * The game-over turn: the result first and in so many words, no boards,
 * with the player named. With the result under both boards, Haiku 5.5 got it
 * backwards in 2 of 3 games; with a bare "YOU WON" it still told the player
 * "you won" in 3 of 5 scripted wins, so the line names who won and says which
 * side of the table the character is talking from.
 */
function gameOverBlock(s: Session, r: BATTLESHIPResult, player: string): string {
  const theirsSunk = s.playerGrid.ships.filter((sh) => sh.sunk).length;
  const mineAfloat = s.aiGrid.ships.filter((sh) => !sh.sunk).length;
  const Player = player.charAt(0).toUpperCase() + player.slice(1);
  const me = s.names.me;
  // In the names, then in the words to say: "You won and Ren lost" was read
  // out as "you won. i sank all five of yours" to the player who lost (T567).
  const result =
    r.reason === 'all-ships-sunk'
      ? r.winner === 'ai'
        ? `${me} (you) won and ${player} lost: you sank all five of ${player}'s ships while ${mineAfloat} of yours ` +
          `were still afloat. Said to ${player}, that is "I won" and "you lost", never "you won".`
        : `${Player} won and ${me} (you) lost: ${player} sank all five of your ships; you had sunk ${theirsSunk} of ` +
          `theirs. Said to ${player}, that is "you won" and "I lost".`
      : r.reason === 'resign'
        ? `${me} (you) won: ${player} gave up. Said to ${player}, that is "I won", never "you won".`
        : 'The game ended without a winner.';
  return [
    `The game is over. ${result} That is settled; the app checked it.`,
    'There is nothing to call now. Write only the line you say to them, in your own voice, or nothing.',
  ].join('\n');
}

function describeErr(err: unknown): string {
  const e = err as Error & { status?: number; cause?: Error };
  let out = `${e?.name ?? 'Error'}: ${e?.message}`;
  if (e?.status !== undefined) out += ` status=${e.status}`;
  for (let c = e?.cause; c; c = c.cause as Error | undefined) {
    out += ` <- ${c.name ?? 'Error'}: ${c.message}`;
  }
  return out;
}

// ── account switch + shutdown ────────────────────────────────────────────────

export function endAllBATTLESHIP(reason: string): void {
  for (const s of [...sessions.values()]) {
    if (s.status !== 'ended') {
      endSession(s, { winner: null, reason: 'abandoned' }, { silent: true, reason });
    }
    dropSession(s);
  }
}

export async function shutdownBATTLESHIP(): Promise<void> {
  endAllBATTLESHIP('app_quit');
  sessions.clear();
}

/** Test seams: the provider every turn uses, and the retry backoff sleep. */
export function __setBattleshipTestHooks(h: {
  provider?: BoardTurnArgs['provider'];
  sleep?: (ms: number) => Promise<void>;
  /** The per-game nudges' randomness (placementLean, openingLean). */
  random?: () => number;
  /** Shots per turn for games started from now on (default BATTLESHIP_SHOTS_PER_TURN). */
  shotsPerTurn?: number;
  /** Waiting for a board that never reports, past the landing itself. */
  boardSlackMs?: number;
}): void {
  providerOverride = h.provider;
  sleepOverride = h.sleep;
  randomOverride = h.random;
  shotsPerTurnOverride = h.shotsPerTurn;
  boardSlackOverride = h.boardSlackMs;
}

/** Test-only: drop every session without analytics. */
export function __resetBattleshipForTests(): void {
  for (const s of sessions.values()) {
    try { s.turnCtrl?.abort(); } catch { /* ignore */ }
    s.queue?.dispose();
  }
  sessions.clear();
}
