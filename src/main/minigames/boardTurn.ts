/**
 * One LLM turn of a board minigame (Four in a Row, Fleet Battle), 261127.
 *
 * The same shape chess uses (src/main/chess/chessService.ts runChessLlmTurn),
 * pulled out so both board games share ONE tool loop instead of each
 * hand-rolling its own:
 *
 *   - the persona system prompt from buildSystemBlocks (persona, memory tail,
 *     summary, knowledge, language), the game's rules as `extraStable` so they
 *     ride inside the cached prefix, and a clock pinned for the whole game;
 *   - the thread = the chat transcript merged with the game's own append-only
 *     move log, cache-marked at its end, with the volatile turn block folded
 *     on after the mark;
 *   - ONE fixed tool array for every turn kind (tools are the first part of
 *     the cache prefix), the turn block says which tool this turn is for;
 *   - every tool_use answered with a tool_result block in ONE user message.
 *     The Fleet Battle service this replaces sent the notes back as a plain
 *     text user message: the next hop then carried a tool_use with no
 *     tool_result, which Anthropic (and the OpenAI-compatible APIs) reject
 *     with a 400. That is what killed the AI turn the first time the model
 *     re-fired a cell, so the engine shot for it;
 *   - table talk is spoken through the same path chess uses (splitReply, the
 *     silence filter, voice:true on a call, persisted and pushed). On a chat
 *     reply or the game-over reaction it is the plain text. On a move or
 *     placement turn plain text is the model's PRIVATE scratch space and the
 *     line it says out loud is the optional `say` field of the move tool
 *     (SAY_PROPERTY), the same split as the bot's say() (260616): real games
 *     with Haiku 5.5 had it work the board out in plain text ("Board check:
 *     red has col 4 rows 1 and 3...") and every word of that reached the
 *     player as table talk. A rejected call's `say` is dropped.
 *   - say before the move, reaction after it (T568). The `say` of a legal
 *     call is said BEFORE the move lands (ToolOutcome.apply), so it is about
 *     what already happened: written in the same call as the shot, it could
 *     not know the result, and lines like "i hit one!" or "three across now"
 *     sat next to results that said otherwise. When the result is a moment
 *     worth a word (Fleet Battle: her shot sank a ship; Four in a Row: after
 *     her piece someone can make four right now) the game sends the result
 *     as checked facts with the tool_result and the model gets one more hop,
 *     its answer() said out loud. In Fleet Battle that is the ONLY way she
 *     talks with a shot (T829): fire() has no `say`, she asks for the moment
 *     with `talk: true`. Only on those moves, so the extra call
 *     is bounded (the shots she wants to talk about and the sinks of a Fleet
 *     Battle; the threat moves of a Four in a Row game), not one per turn.
 *   - the turn never waits for that comment (T829). It used to: her shot was
 *     on the board and the player still could not fire until the line came
 *     back, up to 30s on a slow connection. The runner now returns as soon as
 *     the move lands and hands the comment back as `result.comment`; the game
 *     passes the turn and then runs it (sayComment). It was written for the
 *     board right after her move, so it is said only while that board stands:
 *     the player's next move, a line from the player or the end of the game
 *     drops it (dropComment).
 *   - how she answers (T829). The table is not text in the player's message
 *     but the result of her own look_at_table() call, and between moves she
 *     talks with answer({ facts, line }): first what the answer rests on, then
 *     the words. Only `line` leaves this file (answerCall.ts); `facts` can hold
 *     her hidden ships, so it is never said, stored, logged or measured. In a
 *     blind reading of the same question moments this gave 3 wrong lines of
 *     124, the note alone 17. See TurnShape for models that cannot do it.
 *   - a second look at the line (T829, Haiku 5 only, lineCheck.ts): a small call
 *     of its own reads the line next to the table and says whether it claims
 *     something false. After her move nobody waits for the line, so a false one
 *     is simply not said; an answer to the player is asked for once more, with
 *     the reason. A check that fails or is slow never holds a line back.
 *   - an answer that was refused, came back empty or has no line to read is
 *     asked for once more; after that the game goes on without a line.
 *   - on Sei cloud every turn asks the persona gate first (T829), so a player
 *     who started on their own key and switched to Sei mid-game is checked
 *     before the next call is made there.
 *
 * The runner never decides a move. A tool call the game rejects goes back to
 * the model as an error tool_result so it can correct itself; a turn that
 * ends without a move returns `moved: false` and the caller decides whether to
 * try again or stop in the failed state.
 *
 * Errors: provider failures are thrown unchanged (the caller classifies
 * them); the attempt deadline throws a TimeoutError; a turn superseded by the
 * game ending or another turn throws CHAT_ABORTED.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import type { ChatMessage, SpokenLineContext } from '../../shared/ipc';
import { paths } from '../paths';
import { loadConfig } from '../configStore';
import { getCharacter } from '../characterStore';
import { CHAT_TIMEOUT_MS } from '../chat/sdk';
import { buildLlmProvider, providerTimeoutMs } from '../llm';
import type { LlmCallParams, LlmMessage, LlmProvider, LlmResult } from '../llm/types';
import { noteEmptyAnswer } from '../llm/emptyAnswer';
import { callUnlessRefused, REFUSED_RETRY_NOTE } from '../llm/refusedTurn';
import { isRefusedStop } from '../../bot/brain/llm/refusedAnswer.js';
import { buildSystemBlocks, markLastMessageCached } from '../chat/chatPrompts';
import { readChatContext } from '../chat/continuity';
import { readKnowledgeForPrompt } from '../knowledge/knowledgeStore';
import {
  splitReply,
  toMessages,
  foldUserNote,
  CHAT_ABORTED,
  isSilenceFiller,
  TRANSCRIPT_STOP_SEQUENCES,
} from '../chat/chatService';
import * as chatStore from '../chat/chatStore';
import { personaCloudAllowed, personaFlaggedError } from '../cloud/personaModeration';
import { appendMemory, humanizeMemoryStamps, withoutForgetNote } from '../../bot/brain/memory/memoryLog.js';
import { companionLanguageFor } from '../companionLanguage';
import { surfaceErrorClass, type SurfaceErrorClass } from '../surfaceErrorClass';
import type { MinigameTurnFailReason, MinigameTurnFailure } from '../../shared/minigameTurn';
import { PERSONA_FLAGGED_TOKEN } from '../../shared/personaModeration';
import { ownKeyFailureOf, type OwnKeyFailure } from '../../shared/ownKeyFailure';
import { stripSpeakerTag } from './speakerTag';
import { isHaiku5Model } from '../../bot/brain/llm/anthropicModelDefaults.js';
import { lineCheckRequest, readLineCheck, LINE_CHECK_MAX_TOKENS, type LineCheckInput } from './lineCheck';
import { lineOfAnswer, readWrittenAnswer } from './answerCall';

export type BoardTurnKind = 'move' | 'place' | 'chat-reply' | 'game-over';

/** How a turn is put to the model. */
export interface TurnShape {
  /** The table is the result of a look_at_table() call she has made. */
  look: boolean;
  /** Between moves she talks with answer({ facts, line }), else in plain text. */
  answer: boolean;
}

/** Mistral's API and chat templates turn down a user message right after a tool result. */
const NO_USER_AFTER_TOOL = /mistral|mixtral|ministral|magistral|codestral|devstral|pixtral/i;

/**
 * What the model behind `llm` can take. The shape before T829 (the table as a
 * note, the answer as plain text) stays for a model without tool calls: an
 * Ollama model that refused them, and Perplexity, whose API has none.
 */
export function turnShape(llm: Pick<LlmProvider, 'kind' | 'model' | 'toolsRefused'>): TurnShape {
  if (llm.toolsRefused?.() || llm.kind === 'perplexity') return { look: false, answer: false };
  return { look: !NO_USER_AFTER_TOOL.test(`${llm.kind} ${llm.model}`), answer: true };
}

const LOOK_TOOL = {
  name: 'look_at_table',
  description:
    'Look at the table: both sides of the game as they are right now. You do this at the start of each of your ' +
    'turns, so there is no need to do it again in the same turn.',
  input_schema: { type: 'object' as const, properties: {} },
};

const ANSWER_TOOL = {
  name: 'answer',
  description:
    'Say something to them: when they talked to you, or in the moment you get after your move. Not for a move, and ' +
    'not when the game is over.',
  input_schema: {
    type: 'object' as const,
    properties: {
      facts: {
        type: 'string',
        description:
          'First: what the answer rests on, taken from the table, with the name of the one it belongs to and the ' +
          'number, ships, cells or columns. Like "Ren sank 2 of Sui\'s ships: destroyer, cruiser". A few words. ' +
          '"none" when it is not about the game.',
      },
      line: {
        type: 'string',
        description:
          'What you say out loud to them, exactly as written, in your own voice. What is yours is "my", what is ' +
          'theirs is "your". Empty if you say nothing.',
      },
    },
    required: ['facts', 'line'],
  },
};

/** The game's fixed tool array with the ones every turn shares. */
function boardTools(own: ReadonlyArray<unknown>, shape: TurnShape): ReadonlyArray<unknown> {
  return [...own, ...(shape.look ? [LOOK_TOOL] : []), ...(shape.answer ? [ANSWER_TOOL] : [])];
}

/** The move tool takes a line with it. Fleet Battle's does not (she talks after the shot), so a `say` made up there is not said. */
function saysWithMove(tools: ReadonlyArray<unknown>, name: string): boolean {
  const own = tools.find((t) => (t as { name?: string }).name === name) as { input_schema?: { properties?: object } } | undefined;
  return 'say' in (own?.input_schema?.properties ?? {});
}

/** The last lines of a chat-reply turn: how to answer. */
function chatAsk(shape: TurnShape): string {
  return shape.answer
    ? 'Answer with answer(): facts first, then line. Only line is said out loud. Leave line empty to say nothing.'
    : `Answer in text, or say nothing.\n${SPOKEN_NOW}`;
}

/** The last line of a comment on her move: how to say it. */
function commentAsk(shape: TurnShape): string {
  return shape.answer
    ? 'Say it with answer(): facts first, then line. Only line is said out loud. Leave line empty to say nothing.'
    : 'Everything you write now is said out loud exactly as written, so write only the words you say, or nothing at all.';
}

/**
 * What a reply says. `line` '' = she chose to say nothing. null = refused,
 * empty, or a call with no line in it: nothing to say and nothing chosen.
 * Text next to a real answer() call is hers alone, as it is on a move.
 */
export function readReply(
  res: { content: ReadonlyArray<{ type: string }>; stopReason: string | null },
): { line: string | null; viaTool: boolean } {
  if (isRefusedStop(res.stopReason)) return { line: null, viaTool: false };
  const call = res.content.find(
    (b): b is Anthropic.Messages.ToolUseBlock => b.type === 'tool_use' && (b as Anthropic.Messages.ToolUseBlock).name === ANSWER_TOOL.name,
  );
  if (call) return { line: lineOfAnswer(call.input), viaTool: true };
  const text = plainText(res.content);
  const written = readWrittenAnswer(text);
  return { line: written ? written.line : text || null, viaTool: false };
}

function plainText(content: ReadonlyArray<{ type: string }>): string {
  return content
    .filter((b): b is Anthropic.Messages.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/** Whether the model behind `provider` (default: the one picked now) can make a move at all. */
export async function canMove(provider?: LlmProvider): Promise<boolean> {
  return turnShape(provider ?? (await buildLlmProvider())).answer;
}

/** A check slower than this is not waited for: the line is said as it is. */
export const LINE_CHECK_MS = 5000;

/**
 * Look at one line before it is said. The reason when it is false, else null:
 * also when the check fails, is refused, takes too long or cannot be read.
 * Only on the model it was measured on.
 */
async function falseClaim(llm: LlmProvider, surface: string, input: LineCheckInput, signal: AbortSignal): Promise<string | null> {
  const req = lineCheckRequest(input);
  const own = new AbortController();
  const stop = (): void => own.abort();
  if (signal.aborted) return null;
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, LINE_CHECK_MS);
  try {
    const cut = new Promise<null>((resolve) => own.signal.addEventListener('abort', () => resolve(null), { once: true }));
    const res = await Promise.race([
      llm.call({
        maxTokens: LINE_CHECK_MAX_TOKENS,
        system: [{ type: 'text', text: req.system }],
        tools: req.tools as never,
        toolChoice: { type: 'tool', name: req.toolName },
        messages: [{ role: 'user', content: req.message }],
        timeoutMs: LINE_CHECK_MS,
        maxRetries: 0,
        signal: own.signal,
      }),
      cut,
    ]);
    const verdict = res && !isRefusedStop(res.stopReason) ? readLineCheck(res.content) : null;
    return verdict?.wrong ? verdict.why : null;
  } catch (err) {
    if (!own.signal.aborted) console.warn(`[sei/${surface}] line check failed, the line stands: ${(err as Error)?.message ?? err}`);
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

const checksLines = (llm: Pick<LlmProvider, 'kind' | 'model'>): boolean => llm.kind === 'anthropic' && isHaiku5Model(llm.model);

/** What a reply is asked for again with, after the check called its line false. */
export function falseLineNote(line: string, why: string): string {
  return (
    `You thought of saying: "${line}" It was never said, and it gets something on the table wrong${why ? `: ${why}` : '.'} ` +
    'Look at the table once more and answer what they said, in your own words, so that it is true. They heard nothing from you yet, so there is nothing to correct or be sorry for.'
  );
}

/** What the game made of one of the model's tool calls. */
export interface ToolOutcome {
  /** The tool_result text the model reads. */
  note: string;
  /** Sent as is_error: the call was rejected (illegal move, bad input). */
  isError?: boolean;
  /** The move (or the fleet) was applied: the turn's job is done. */
  moved?: boolean;
  /** Count this call as an illegal move attempt. */
  illegal?: boolean;
  /**
   * Move turns: a legal move the game has NOT put on the board yet. The
   * runner says the call's `say` first and only then calls this, so the line
   * is said before the result shows and never sits next to a result it could
   * not know (T568). Returns the tool_result note and, when the result is a
   * moment worth a word, `reaction`: the result in checked facts and what the
   * moment is, sent with the note, and the model gets ONE more hop to say a
   * line about it (the runner adds how, commentAsk). Null = the game moved on before the move could land.
   */
  apply?: () => { note: string; reaction?: string } | null;
}

export interface BoardToolUse {
  id: string;
  name: string;
  input: unknown;
}

/** The table as she sees it ('' when there is none to see) and what the turn asks for. */
export interface TurnBlock {
  table: string;
  ask: string;
}

export interface BoardTurnArgs {
  /** Log tag and `surface_error` surface. */
  surface: 'connect4' | 'battleship';
  characterId: string;
  kind: BoardTurnKind;
  /**
   * When what the turn answers happened: the move that made it hers, the
   * player's line, the end of the game. One date for the whole turn, a retry
   * and the comment on her move included. On a call her lines carry it, so the
   * interrupt button also quiets one that was under way (T888,
   * SpokenLineContext.causedAt); the turn itself goes on.
   */
  since: number;
  /** Whole-game rules, cached (BuildSystemArgs.extraStable). */
  contract: (shape: TurnShape) => string | Promise<string>;
  /** What is true now and what this turn is for. Volatile, after the mark. */
  turnBlock: TurnBlock;
  /** Append-only move record, merged into the thread by timestamp. */
  gameLog: ReadonlyArray<{ ts: number; text: string }>;
  /**
   * Chat-reply turns: ids of the player's messages this reply answers. They
   * are moved to the end of the thread (see buildGameThread).
   */
  unansweredIds?: ReadonlyArray<string>;
  /** Clock pinned at game start (chatPrompts.clockNow) so the prefix stays stable. */
  clock: string;
  /** The game's fixed tool array. Must not change between turns of a game. */
  tools: ReadonlyArray<unknown>;
  voiceCall: boolean;
  maxHops: number;
  maxTokens: number;
  /** True once this turn no longer counts (game ended, superseded). */
  isStale: () => boolean;
  /** Game tools. `remember` is handled here and never reaches it. */
  onTool: (tu: BoardToolUse) => Promise<ToolOutcome>;
  /** User note sent after a hop that ended without the move (move/place turns). */
  noMoveNudge?: string;
  /**
   * Receives the turn's AbortController so the game can cancel it
   * (done=false), and again when the turn is over (done=true).
   */
  registerAbort: (ctrl: AbortController, done: boolean) => void;
  pushChatMessage: (characterId: string, message: ChatMessage, speech?: SpokenLineContext) => void;
  /**
   * Waited for before anything of hers is said: the board may still be showing
   * what the line is about (Fleet Battle lands a turn shot by shot). She thinks
   * meanwhile; a turn that is over by then says nothing, unless `hold` gives
   * true. Absent = said at once.
   */
  hold?: () => Promise<boolean | void>;
  /**
   * An answer was asked for a second time, or was still missing after that.
   * For the game's counters; what she wrote is never passed on.
   */
  onUnread?: (what: 'asked_again' | 'lost') => void;
  /** The provider refused one of this turn's calls (its comment included). For the game's counters. */
  onRefused?: () => void;
  /**
   * What the line check needs to judge a line, as the table stands when it is
   * called (lineCheck.ts). Absent = this game's lines are not checked.
   */
  check?: (line: string) => LineCheckInput;
  /** A line was checked, and called false or not. For the game's counters. */
  onChecked?: (wrong: boolean) => void;
  /** Move/place turns: the tool the turn is about, called for by name after a refused call. */
  moveTool?: string;
  /** Test seam: the provider to use (defaults to buildLlmProvider()). */
  provider?: LlmProvider;
  /**
   * One character turn's clock, shared by its attempts (runWithAttempts), so
   * the wait before "couldn't move" is bounded as a whole. Absent = this call
   * is the whole turn (chat replies, the game-over line).
   */
  turnClock?: TurnClock;
}

/** Run the comment on a move that already landed. Resolves to the lines said. */
export type BoardComment = (o: {
  /** True once the board or the talk moved on: nothing (more) is said. */
  isStale: () => boolean;
  registerAbort: (ctrl: AbortController, done: boolean) => void;
}) => Promise<ChatMessage[]>;

export interface BoardTurnResult {
  moved: boolean;
  /** Lines that reached the player (persisted + pushed). */
  spoken: ChatMessage[];
  hops: number;
  /** Tool calls the game rejected as illegal moves. */
  illegal: number;
  /** Hops that ended with no tool call at all on a move/place turn. */
  noToolHops: number;
  /** The last rejection note, for the next attempt's turn block. */
  lastRejection: string | null;
  /** The player's line got no answer after two tries (`spoken` is then at most the chat's "…"). */
  lost?: boolean;
  /** The move landed on a moment worth a word: the call that writes it, not made yet. */
  comment?: BoardComment | null;
}

/**
 * The optional table-talk field of a move (play, fire). It says who hears it:
 * without that, lines said with a shot talked about the player as if they were
 * not there ("Kai's shots keep missing my board", T829). place_fleet has none:
 * with the layout in front of her, what she said was where it is.
 * On move turns plain text is private, so this is the only way a line said
 * with a move reaches the player.
 */
export const SAY_PROPERTY = {
  type: 'string',
  description:
    'Optional. One short line you say out loud to them, in your own voice, just BEFORE your move lands. What is ' +
    'yours is "my", what is theirs is "your". Make it how you ' +
    'feel about the moves before this one (a groan, a gloat, a tease, the way you would react) or a tip, not a ' +
    'report of the board: no counting of shots, hits, pieces or ships, no saying what is left, which line or ' +
    'where, and nothing about this move (where it goes, what it blocks or sets up). Say it the way only you would, ' +
    'with your own words, habits and attitude, never a line any player could say. Anything it says about the ' +
    'game must match the facts you were given. Leave it out on most moves. No cell name or column number, and do ' +
    'not start it with "ok".',
} as const;

/** Most tokens a comment may write: what it rests on and one short spoken line. */
const REACTION_MAX_TOKENS = 350;

/**
 * The result an attempt reports when its move was already applied by an
 * earlier hop or attempt of the same turn (the runner threw after the tool
 * call landed). The caller returns it instead of running the turn again, so
 * a retry never makes a second move.
 */
export function alreadyMovedResult(): BoardTurnResult {
  return { moved: true, spoken: [], hops: 0, illegal: 0, noToolHops: 0, lastRejection: null };
}

/**
 * How long the player looks at "is thinking" before "couldn't move" with a Try
 * again (T829). It was 30s a call, 90s an attempt and 3 attempts: 4.5 minutes
 * on cloud, 12 on Ollama. Now ONE clock runs over all attempts of a turn:
 *   - Sei cloud and remote own keys: TURN_MS for the whole turn. A cloud call
 *     that has said nothing for CLOUD_CALL_MS is retried inside it (her turns
 *     answer in 2 to 5s), an own key keeps the 30s a slower model may need.
 *   - Ollama: it goes on for as long as the model keeps writing (up to
 *     LOCAL_TURN_MS), and stops after LOCAL_QUIET_MS without any output. Quiet
 *     is not the same as stuck there: loading the model and reading the prompt
 *     write nothing, and Ollama holds a tool call back until it is complete
 *     (checked on 0.40.2), so a slow PC placing its fleet looks silent for as
 *     long as the call takes. That is why this is two minutes, not one.
 */
export const TURN_MS = 55_000;
export const CLOUD_CALL_MS = 20_000;
export const LOCAL_TURN_MS = 240_000;
export const LOCAL_QUIET_MS = 120_000;
/** A chat reply on cloud or an own key: one try, no board waiting on it. */
export const CHAT_REPLY_MS = 30_000;
/** No new attempt with less than this left on the turn's clock. */
export const MIN_ATTEMPT_MS = 8_000;

export interface TurnLimits {
  /** Timeout of one model call. */
  callMs: number;
  /** The whole turn, every attempt together. */
  turnMs: number;
  /** Local model: give up after this long without output (null = not watched). */
  quietMs: number | null;
}

export function turnLimits(llm: Pick<LlmProvider, 'kind' | 'backend'>): TurnLimits {
  if (llm.kind === 'ollama') {
    return { callMs: LOCAL_TURN_MS, turnMs: LOCAL_TURN_MS, quietMs: LOCAL_QUIET_MS };
  }
  return { callMs: llm.backend === 'cloud-proxy' ? CLOUD_CALL_MS : CHAT_TIMEOUT_MS, turnMs: TURN_MS, quietMs: null };
}

/** The clock of one character turn, started when the turn is. */
export class TurnClock {
  readonly startedAt = Date.now();
  private limits: TurnLimits | null = null;
  private gaveUp = false;

  /** The limits of the provider this attempt runs on. */
  use(limits: TurnLimits): void {
    this.limits = limits;
  }
  /** What is left of the turn in ms (never below 1). */
  left(): number {
    return Math.max(1, this.startedAt + (this.limits?.turnMs ?? TURN_MS) - Date.now());
  }
  /** A quiet local model: another try would only wait as long again. */
  giveUp(): void {
    this.gaveUp = true;
  }
  /** Room for another attempt after a pause of `pauseMs`. */
  canRetry(pauseMs = 0): boolean {
    return !this.gaveUp && this.left() - pauseMs >= MIN_ATTEMPT_MS;
  }
}

/** Error thrown when a turn runs past its time (turnLimits). */
export class BoardTurnTimeout extends Error {
  constructor(ms: number) {
    super(`board turn timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

export async function readMemoryTail(id: string): Promise<string> {
  try {
    const raw = await readFile(path.join(paths.memoryDir(id), 'MEMORY.md'), 'utf8');
    // Same budget and local-time stamps as chess / chatService (12000 bytes).
    return withoutForgetNote(humanizeMemoryStamps(raw.length <= 12000 ? raw : raw.slice(-12000)));
  } catch {
    return '';
  }
}

/**
 * Transcript rows + the game's move log, in time order (chess buildGameThread).
 *
 * `unansweredIds` (chat-reply turns): the player's messages this reply is for
 * go last, after the move log and her own move line. In time order a line
 * typed while her move was running sat BEFORE that move and the line she said
 * with it, so Haiku 5.5 read it as already answered ("Ren hasn't said anything
 * yet", 4 of 4 in the 261128 eval).
 */
export function buildGameThread(
  history: ChatMessage[],
  gameLog: ReadonlyArray<{ ts: number; text: string }>,
  unansweredIds: ReadonlyArray<string> = [],
): ChatMessage[] {
  const rows: ChatMessage[] = [
    ...history,
    ...gameLog.map((g, i) => ({ id: `game-${g.ts}-${i}`, role: 'user' as const, text: g.text, ts: g.ts })),
  ].sort((a, b) => a.ts - b.ts);
  if (unansweredIds.length === 0) return rows;
  const pending = new Set(unansweredIds);
  return [...rows.filter((m) => !pending.has(m.id)), ...rows.filter((m) => pending.has(m.id))];
}

/** Longest quoted player line in a chat-reply turn block. */
const QUOTE_MAX = 280;
/** Most player lines quoted in one chat-reply turn block (the latest ones). */
const QUOTE_LINES = 3;

/**
 * The chat-reply turn's opening: the player's unanswered line(s), quoted.
 * "They just said something" alone left the model to find the line in the
 * thread, and it often found its own move talk instead. Starts with
 * "They just said" (the eval harness keys chat-reply turns on it).
 */
export function unansweredNote(texts: ReadonlyArray<string>, { player, me }: { player: string; me: string }): string {
  const Player = player.charAt(0).toUpperCase() + player.slice(1);
  const quoted = texts
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-QUOTE_LINES)
    .map((t) => `"${truncate(t, QUOTE_MAX)}"`);
  if (quoted.length === 0) return `${Player} just said something to you.`;
  return (
    `${Player} just said to you: ${quoted.join(', then ')}. You have not answered ${quoted.length > 1 ? 'these' : 'this'} ` +
    // T829: half the wrong lines of 18 real games answered a question, and most
    // of those had the owners turned round ("how many of your ships did i sink?").
    `yet. In ${player}'s words "you" is you, ${me}, and "I" is ${player}. In your answer "my" is what is yours and ` +
    `"your" is what is ${player}'s.`
  );
}

/**
 * Chat replies may run two or three short lines when the player asks how to
 * play or for help (product call 261128: "increase line length, fix until
 * they can teach"). false = "one short line, or nothing" everywhere.
 */
export const LONGER_HELP_REPLIES = true;

/** The contract's chat-reply sentence, shared by Four in a Row and Fleet Battle. */
export function chatReplyRule(shape: Pick<TurnShape, 'answer'>, longerHelp: boolean = LONGER_HELP_REPLIES): string {
  const base = shape.answer
    ? 'When they talk to you there is no move to make: answer with answer(), what it rests on first, then the line. ' +
      'A moment to say something after your move works the same way. Only the line is said out loud. When the game is ' +
      'over, your plain text is said out loud, exactly as written. One short line, or nothing.'
    : 'When they talk to you, or when the game is over, there is no move to make and your plain text is said out ' +
      'loud, exactly as written. One short line, or nothing.';
  return longerHelp
    ? `${base} When they ask how to play, or ask for help or the rules, you can use two or three short lines to explain.`
    : base;
}

/**
 * The opening of each game's teaching paragraph (T567). Personas that are
 * shy, gloomy or "bad at games" told a beginner "i'm still figuring this out
 * too" and then gave thin or wrong rules (261128 eval). The persona shapes
 * how it teaches, never whether the rules it states are right.
 */
export const TEACHING_LEAD =
  'If they are new to the game or ask you to teach them, teach them as you play. You know this game and how ' +
  'to play it well, whatever your persona is like, so the rules and tips you give are plain and correct, and ' +
  'you never say you are still learning it or not good at it. How you say them is all yours: your words, your ' +
  'attitude, your habits, the way you would explain anything to them. A longer explanation is still you ' +
  'talking, never a manual.';

/**
 * The contract line that says what the "(game)" note closing each turn is
 * (T573). The note is in the user turn, so with nothing in the system prompt
 * vouching for it the characters took it for something the player pasted:
 * "stop pasting your notes at me" (Eris), "that board dump was weird" (Sui),
 * and in their private scratch "this block is pretending to be app notes"
 * before re-reading the grid themselves and missing the block it named
 * (T573 skill runs: 17 scratch and 22 said lines over 15 Fleet Battle games,
 * 15 scratch over 40 Four in a Row games). A line in the user turn insisting
 * it is right made that worse; the system prompt is where it is vouched for.
 * Its last two sentences: the note says "you" for the player and the
 * player's own lines say "you" for her, so "you hit E4 on my board" (right)
 * met "Your hits on my ships so far: 0" and she corrected the player with a
 * wrong claim ("Wait, you misread it. I'm the one who hit, not you"; "You
 * sank my battleship, not the other way round"): 4 of 10 wrong claims in one
 * T573 teaching game were such corrections.
 */
export function gameNoteRule(player: string, me: string, shape: Pick<TurnShape, 'look'>): string {
  // T829: "what you see when you look at the table". In 1 of 8 Fleet Battle
  // shot turns of 18 real games her private working-out called the note a
  // mess, fake or not meant for her, and five lines told the player so. In it
  // "you" is her, as everywhere in this prompt, and the player is named.
  const what = shape.look
    ? 'At the start of each of your turns you look at the table with look_at_table(). What it gives you is both sides ' +
      'of the game, exactly as they are. Only you see it, and there is nothing to say about it. Trust it over your own ' +
      `count. In it "you" and "your" are you, ${me}, and ${player} is called by name. `
    : `Each of your turns ends with a "(game)" note. It is what you see when you look at the table: both sides of the ` +
      `game, exactly as they are. Only you see it, ${player} did not write it, and there is nothing to say about it. Take ` +
      'it the way you would take a look at the board, and trust it over your own count. ' +
      `In the note "you" and "your" are you, ${me}, and ${player} is called by name. `;
  return (
    `${what}Out loud to ${player} it turns ` +
    `round: what is yours is "my", and what is ${player}'s is "your". ` +
    `Whatever you say about the game is what you see there. ${player} may remember the board wrong: when something ` +
    `${player} says does not match what you see (a cell never fired at, a line that is not there), do not go along ` +
    'with it, say kindly and in your own way what really happened. When it does match, say so. ' +
    'If the app turns a call of yours down, make another one; nobody else saw it, so there is nothing to say about it.'
  );
}

/**
 * The two names a game uses for its sides, in the move log and in every fact.
 * They have to differ: a player with the character's own name would make
 * "Sui's ships" both fleets.
 */
export async function gameNames(characterId: string): Promise<{ player: string; me: string }> {
  const me = (await getCharacter(characterId).catch(() => null))?.name?.trim() || 'the companion';
  const player = ((await loadConfig().catch(() => null))?.preferred_name ?? '').trim();
  return { me, player: player && player.toLowerCase() !== me.toLowerCase() ? player : 'the player' };
}

/**
 * The last line of a chat-reply turn block. Lyra, given the teaching
 * paragraph, planned her answer in plain text on chat turns ("Ren is new and
 * asks to be taught as we go. I should reply with the rules...") and every
 * word of it was said out loud (T567 probe, 2 of 2 Four in a Row openers).
 */
const SPOKEN_NOW =
  'Everything you write now is said out loud to them exactly as written, so write only the words you say to them.';

/**
 * A model reply made fit to send back as an assistant turn. Anthropic rejects
 * (400) an assistant message with no content or a whitespace-only text block,
 * and a reply can be exactly that (an empty answer before the nudge hop).
 * Blank text blocks are dropped; a reply left with nothing becomes a short
 * placeholder the model reads as its own silence.
 */
export function replayableContent(
  content: readonly Anthropic.Messages.ContentBlock[],
): Anthropic.Messages.ContentBlockParam[] {
  const kept = content.filter((b) => b.type !== 'text' || b.text.trim().length > 0);
  if (kept.length) return kept as Anthropic.Messages.ContentBlockParam[];
  return [{ type: 'text', text: '(no reply)' }];
}

function truncate(text: string, max = 300): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

export async function runBoardTurn(a: BoardTurnArgs): Promise<BoardTurnResult> {
  const character = await getCharacter(a.characterId);
  if (!character) throw new Error('character not found');
  const config = await loadConfig();
  const [{ summary, history }, memory, knowledge] = await Promise.all([
    readChatContext(a.characterId),
    readMemoryTail(a.characterId),
    readKnowledgeForPrompt(a.characterId).catch(() => ''),
  ]);
  const punctuation = character.metadata?.punctuation === 'deliberate' ? 'deliberate' : 'casual';
  const lang = companionLanguageFor(character, config);
  const llm = a.provider ?? (await buildLlmProvider());
  let shape = turnShape(llm);
  const systemFor = async (sh: TurnShape): Promise<ReturnType<typeof buildSystemBlocks>> => buildSystemBlocks({
    persona: character.persona,
    name: character.name,
    preferredName: config.preferred_name ?? '',
    proactiveness: 1,
    surface: 'game',
    punctuation,
    memory,
    summary,
    knowledge,
    openWorldDetected: false,
    inGame: false,
    voiceCall: a.voiceCall,
    language: lang.language,
    adoptedLanguage: lang.adopted,
    extraStable: await a.contract(sh),
    pinnedClock: a.clock,
  } as Parameters<typeof buildSystemBlocks>[0]);

  // T829: the moves since her last line are one user message that grows with
  // every move. As one string it changed each turn, so the cached part ended
  // before it and a long quiet stretch was paid in full again on every shot. As
  // a block per row (`appendOnly`) the rows so far stay as they were and are
  // read from the cache. The words are the same; only Anthropic joins blocks
  // without a separator, so only its requests are written this way.
  const byRow = llm.kind === 'anthropic';
  const messagesFor = (sh: TurnShape, note = '', rows: ChatMessage[] = history): LlmMessage[] => {
    const thread: LlmMessage[] = toMessages(buildGameThread(rows, a.gameLog, a.unansweredIds), { appendOnly: byRow });
    const last = thread[thread.length - 1];
    const endsOnUser = last?.role === 'user';
    markLastMessageCached(endsOnUser && !byRow ? thread.slice(0, -1) : thread);
    const { table } = a.turnBlock;
    const asked = a.kind === 'chat-reply' ? `${a.turnBlock.ask} ${chatAsk(sh)}` : a.turnBlock.ask;
    const ask = note ? `${asked}\n${note}` : asked;
    // "(game)" like the move log: with the player's line moved right before
    // it, a bare board read as something the player pasted ("the board you
    // pasted doesn't match", 261128 eval re-run).
    if (sh.look && table) {
      // The turn starts with her look: the call and what it showed, then the ask.
      if (!endsOnUser) thread.push({ role: 'user', content: '(game) Your turn.' });
      // Nine letters and digits: the only id every provider takes.
      const id = `look${String(a.gameLog.length % 100000).padStart(5, '0')}`;
      thread.push({ role: 'assistant', content: [{ type: 'tool_use', id, name: LOOK_TOOL.name, input: {} }] });
      thread.push({
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: id, content: table },
          { type: 'text', text: `(game) ${ask}` },
        ],
      });
    } else {
      const text = `(game) ${[table, ask].filter(Boolean).join('\n')}`;
      if (endsOnUser && Array.isArray(last.content)) last.content.push({ type: 'text', text: `\n${text}` });
      else foldUserNote(thread, text);
    }
    return thread;
  };
  let system = await systemFor(shape);
  let messages: LlmMessage[] = [];
  /** What the ask carries besides the turn itself, and where the messages of this turn's tool calls begin. */
  let askNote = '';
  let asked = 0;
  const askWith = (note = ''): void => {
    askNote = note;
    messages = messagesFor(shape, note);
    asked = messages.length;
  };
  askWith();
  let tools = boardTools(a.tools, shape);

  const limits = turnLimits(llm);
  const clock = a.turnClock ?? new TurnClock();
  clock.use(limits);
  const budget = a.kind === 'chat-reply' && limits.quietMs === null ? CHAT_REPLY_MS : clock.left();
  const ctrl = new AbortController();
  a.registerAbort(ctrl, false);
  let timedOut = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  // The abort alone is not a deadline: a provider call that ignores the signal
  // would never settle. Every call is raced against this.
  let expire: (ms: number) => void = () => {};
  const deadline = new Promise<never>((_, reject) => {
    expire = (ms) => {
      // Mark first: the abort wakes stale(), which must read it as a timeout
      // (retried), not as the turn being superseded.
      timedOut = true;
      try { ctrl.abort(); } catch { /* already done */ }
      reject(new BoardTurnTimeout(ms));
    };
    deadlineTimer = setTimeout(() => expire(budget), budget);
  });
  deadline.catch(() => { /* observed through the race below */ });
  // A local model's silence (turnLimits): re-armed by every bit of output.
  const watchQuiet = (ms: number | null): void => {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = ms === null ? null : setTimeout(() => {
      clock.giveUp();
      expire(ms);
    }, ms);
  };
  const stale = (): boolean => a.isStale() || (ctrl.signal.aborted && !timedOut);

  // Move/place turns: plain text is the model's private scratch space; only
  // the move tool's `say` (and the reaction hop, below) is said.
  const privateText = a.kind === 'move' || a.kind === 'place';
  const maxParts = a.kind === 'chat-reply' ? 3 : 2;
  const spoken: ChatMessage[] = [];
  // Parts said by the current speaker (the move's say, then the reaction:
  // each gets its own budget).
  let partsNow = 0;
  const persist = async (msg: ChatMessage): Promise<void> => {
    await chatStore.appendMessage(a.characterId, msg);
    a.pushChatMessage(a.characterId, msg, { causedAt: a.since });
    spoken.push(msg);
  };
  // `gone` (comments): checked before every part, so a board that moved on
  // stops the line there.
  const speak = async (text: string, gone?: () => boolean): Promise<void> => {
    if (a.hold) {
      const anyway = await a.hold();
      if (!anyway && (gone ?? stale)()) return;
    }
    // Whatever way a line came in, a call written as text is never said whole.
    const written = readWrittenAnswer(text);
    for (const raw of splitReply(written ? (written.line ?? '') : text, punctuation)) {
      // "Sui: nice one": the chat log's own format, copied into the line (T775).
      const part = stripSpeakerTag(raw, character.name);
      if (!part || isSilenceFiller(part)) continue;
      if (partsNow >= maxParts || gone?.()) continue;
      partsNow++;
      await persist({
        id: randomUUID(),
        role: 'companion',
        text: part,
        ts: Math.max(Date.now(), (spoken[spoken.length - 1]?.ts ?? 0) + 1),
        ...(a.voiceCall ? { voice: true } : {}),
      });
    }
  };

  // The reaction hop (T568): the move landed on a moment worth a word (a
  // sink, a chance to make four), and the model now sees the result as checked
  // facts in the tool_result. One call, only on those moves (a second one when
  // the first has no line to read); its answer() is said, and nothing else it
  // calls does anything. A failure only loses the line: the move already landed.
  const comment: BoardComment = async (o) => {
    const own = new AbortController();
    const ms = providerTimeoutMs(llm, CHAT_TIMEOUT_MS);
    const timer = setTimeout(() => own.abort(), ms);
    const gone = (): boolean => own.signal.aborted || o.isStale();
    o.registerAbort(own, false);
    const before = spoken.length;
    try {
      const cut = new Promise<null>((resolve) => own.signal.addEventListener('abort', () => resolve(null), { once: true }));
      for (const last of [false, true]) {
        const res = await Promise.race([
          llm.call({
            maxTokens: REACTION_MAX_TOKENS,
            system,
            tools: tools as never,
            stopSequences: TRANSCRIPT_STOP_SEQUENCES,
            messages,
            timeoutMs: ms,
            // A failed call is not worth a second try: by then the board has moved on.
            maxRetries: 0,
            signal: own.signal,
          }),
          cut,
        ]);
        if (!res || gone()) return [];
        const u = res.usage;
        console.log(
          `[sei/${a.surface}] turn char=${a.characterId.slice(0, 8)} kind=${a.kind} reaction ` +
            `in=${u?.input_tokens ?? '?'} out=${u?.output_tokens ?? '?'} cacheRead=${u?.cache_read_input_tokens ?? 0}`,
        );
        if (isRefusedStop(res.stopReason)) a.onRefused?.();
        noteEmptyAnswer(a.surface, res, a.characterId);
        const { line } = readReply(res);
        if (line === null) {
          a.onUnread?.(last ? 'lost' : 'asked_again');
          continue;
        }
        partsNow = 0;
        if (line && a.check && checksLines(llm)) {
          const why = await falseClaim(llm, a.surface, a.check(line), own.signal);
          if (gone()) return [];
          a.onChecked?.(why !== null);
          // Nobody waits for this line: a false one is just not said.
          if (why !== null) break;
        }
        clearTimeout(timer); // the limit is for writing the line, not for the board (hold)
        if (line) await speak(line, gone);
        break;
      }
    } catch (err) {
      if (!gone()) console.warn(`[sei/${a.surface}] comment on the move failed: ${(err as Error)?.message ?? err}`);
    } finally {
      clearTimeout(timer);
      o.registerAbort(own, true);
    }
    return spoken.slice(before);
  };

  let moved = false;
  /** Chat replies and the game-over line: a line was said, or she chose to say nothing. */
  let answered = false;
  /** The one more try an answer gets when there was nothing to read in it. */
  let askedAgain = false;
  /** Asked twice, and there was still nothing to say. */
  let lost: 'refused' | 'empty' | null = null;
  /** The line check called her answer false and she was asked once more. */
  let corrected = false;
  let reaction: string | null = null;
  let hops = 0;
  let illegal = 0;
  let noToolHops = 0;
  let lastRejection: string | null = null;
  /** A move/place call was refused: the turn started over, and the next call must be the move. */
  let startedOver = false;

  // An answer to the player goes the way chat and calls go (T857): refused, it
  // is asked for once more without the talk before the line, and a line that is
  // the cause stays out of the requests after it, the move turns included.
  // Move and placement calls do not: Haiku 5.5 refuses those for how they are
  // asked (see `startedOver`), so no line of the talk would be to blame.
  const pending = new Set(a.unansweredIds ?? []);
  const lineRow = history.find((m) => pending.has(m.id));
  const callFor = (params: LlmCallParams): Promise<LlmResult> => {
    if (a.kind !== 'chat-reply') return llm.call(params);
    let second = false;
    return callUnlessRefused(llm, params, {
      surface: a.surface,
      characterId: a.characterId,
      retry: !askedAgain,
      onRetry: () => {
        second = true;
        askedAgain = true;
        a.onRefused?.();
        a.onUnread?.('asked_again');
      },
      rows: {
        history,
        line: lineRow,
        said: () => [...pending, ...spoken.map((m) => m.id)].filter((id) => id !== lineRow?.id),
        // The note cannot follow her look at the table (a tool result), so it goes with the ask.
        rebuild: (rows) => [
          ...messagesFor(shape, [askNote, second && shape.look && a.turnBlock.table ? REFUSED_RETRY_NOTE : ''].filter(Boolean).join('\n'), rows),
          ...messages.slice(asked),
        ],
      },
    });
  };

  try {
    // A game can outlive a backend switch: asked on every turn (a stored
    // verdict answers at once), so no call reaches Sei cloud for a persona
    // that may not use it, whichever way the turn started.
    if (llm.backend === 'cloud-proxy') {
      const allowed = await Promise.race([personaCloudAllowed(a.characterId, 'minigame'), deadline]);
      if (!allowed) throw personaFlaggedError();
    }
    // Her move is a tool call. Without tools every try would be thinking for nothing.
    if (privateText && !shape.answer) throw new Error(`${llm.kind} ${llm.model} does not support tools`);
    for (let hop = 0; hop < a.maxHops + (askedAgain ? 1 : 0) && !stale(); hop++) {
      hops = hop + 1;
      let res: Awaited<ReturnType<LlmProvider['call']>>;
      watchQuiet(limits.quietMs);
      try {
        res = await Promise.race([
          callFor({
            maxTokens: a.maxTokens,
            system,
            tools: tools as never,
            stopSequences: TRANSCRIPT_STOP_SEQUENCES,
            messages,
            ...(privateText ? { needsTools: true } : {}),
            ...(startedOver && a.moveTool ? { toolChoice: { type: 'tool' as const, name: a.moveTool } } : {}),
            timeoutMs: limits.callMs,
            signal: ctrl.signal,
            ...(limits.quietMs !== null ? { onProgress: () => watchQuiet(LOCAL_QUIET_MS) } : {}),
          }),
          deadline,
        ]);
      } catch (err) {
        if (err instanceof BoardTurnTimeout) timedOut = true;
        throw err;
      } finally {
        watchQuiet(null);
      }
      const u = res.usage;
      console.log(
        `[sei/${a.surface}] turn char=${a.characterId.slice(0, 8)} kind=${a.kind} hop=${hop} ` +
          `in=${u?.input_tokens ?? '?'} out=${u?.output_tokens ?? '?'} cacheRead=${u?.cache_read_input_tokens ?? 0}`,
      );
      if (stale()) break;

      const refused = isRefusedStop(res.stopReason);
      if (refused) a.onRefused?.();
      noteEmptyAnswer(a.surface, res, a.characterId, a.kind === 'chat-reply');
      if (res.refused) {
        // Asked twice already (callFor): the game goes on without a line.
        a.onUnread?.('lost');
        lost = 'refused';
        break;
      }
      if (refused && privateText) {
        // Nothing of a refused call counts, a half-written move included, and
        // she does not see it again: with her refused working-out still in the
        // thread every further call was refused too, without a word (T829: 38
        // of 38). So the turn starts over as it was asked, plus what the game
        // said about a move it turned down, and the next call is the move
        // itself. Refused again: the attempt ends, the next one starts fresh.
        if (startedOver) break;
        startedOver = true;
        askWith(lastRejection ? rejectedNote(lastRejection) : '');
        continue;
      }
      const toolUses = res.content.filter(
        (b): b is Anthropic.Messages.ToolUseBlock => b.type === 'tool_use',
      );
      if (privateText) {
        // Move/place turns: plain text is the model's scratch space, never said.
        const text = plainText(res.content);
        // A call written as text holds `facts`: not for the log either.
        if (text && !readWrittenAnswer(text)) console.log(`[sei/${a.surface}] scratch (private): ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
      } else {
        // This Ollama model just turned out to have no tools (the adapter sent
        // the call again without them): the same turn in the shape it can do.
        if (shape.answer && a.kind === 'chat-reply' && llm.toolsRefused?.()) {
          shape = turnShape(llm);
          system = await systemFor(shape);
          askWith();
          tools = boardTools(a.tools, shape);
          hop--;
          continue;
        }
        const reply = readReply(res);
        if (reply.line && a.check && a.unansweredIds?.length && a.kind === 'chat-reply' && !corrected && checksLines(llm)) {
          const why = await falseClaim(llm, a.surface, a.check(reply.line), ctrl.signal);
          if (stale()) break;
          a.onChecked?.(why !== null);
          if (why !== null) {
            // Asked once more with the reason; that second line is said as it is.
            corrected = true;
            for (const tu of toolUses) if (tu.name === 'remember') await rememberNote(a.characterId, tu.input);
            askWith(falseLineNote(reply.line, why));
            hop--;
            continue;
          }
        }
        if (reply.line !== null) {
          if (reply.line) await speak(reply.line);
          answered = true;
        } else if (refused || reply.viaTool || toolUses.length === 0) {
          // Refused, empty, or a call with no line: once more, the same
          // question, and what came back is not shown to her again.
          a.onUnread?.(askedAgain ? 'lost' : 'asked_again');
          // What she wanted to remember next to it is still worth keeping.
          if (!refused) for (const tu of toolUses) if (tu.name === 'remember') await rememberNote(a.characterId, tu.input);
          if (askedAgain) {
            lost = refused ? 'refused' : 'empty';
            break;
          }
          askedAgain = true;
          continue;
        }
      }

      if (!toolUses.length) {
        if ((a.kind === 'move' || a.kind === 'place') && a.noMoveNudge && hop + 1 < a.maxHops) {
          noToolHops++;
          messages.push({ role: 'assistant', content: replayableContent(res.content) });
          messages.push({ role: 'user', content: a.noMoveNudge });
          continue;
        }
        if (a.kind === 'move' || a.kind === 'place') noToolHops++;
        break;
      }

      messages.push({ role: 'assistant', content: replayableContent(res.content) });
      const results: Anthropic.Messages.ToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        let out: ToolOutcome;
        if (tu.name === 'remember') {
          out = await rememberNote(a.characterId, tu.input);
        } else if (tu.name === LOOK_TOOL.name) {
          out = { note: a.turnBlock.table || 'There is nothing on the table to look at.' };
        } else if (tu.name === ANSWER_TOOL.name) {
          out = privateText
            ? { note: 'answer() is not for your move. Nothing was said.', isError: true }
            : { note: 'Said.' };
        } else if (moved) {
          out = { note: 'Your move is already made this turn. Do not call it again.', isError: true };
        } else if (stale()) {
          out = { note: 'The game has moved on; this does nothing now.', isError: true };
        } else {
          out = await a.onTool({ id: tu.id, name: tu.name, input: tu.input });
          if (out.moved) {
            // The line said with a legal move goes out BEFORE the move lands
            // (out.apply), so it can never claim a result it did not know.
            const say = (tu.input as { say?: unknown } | null)?.say;
            if (a.kind === 'move' && saysWithMove(a.tools, tu.name) && typeof say === 'string' && say.trim()) {
              // A line that fails to land (a chat-store write) never costs the move.
              await speak(say.trim()).catch((err) => {
                console.warn(`[sei/${a.surface}] move line not said: ${(err as Error)?.message ?? err}`);
              });
            }
            if (out.apply) {
              const applied = stale() ? null : out.apply();
              if (!applied) {
                out = { note: 'The game has moved on; this does nothing now.', isError: true };
              } else {
                out = { ...out, note: applied.reaction ? `${applied.note}\n\n${applied.reaction} ${commentAsk(shape)}` : applied.note };
                reaction = applied.reaction ?? null;
              }
            }
            moved = !out.isError;
          }
          if (out.illegal) {
            illegal++;
            lastRejection = out.note;
          }
        }
        results.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: out.note,
          ...(out.isError ? { is_error: true } : {}),
        });
      }
      messages.push({ role: 'user', content: results });

      if (moved) break;
      if (a.kind === 'chat-reply' || a.kind === 'game-over') {
        // A reply that already said its line is the whole turn. Chess keeps
        // going after tools that return something to talk about (search); no
        // board tool does, and a second hop only said the same line again.
        if (answered) break;
      }
    }

    if (lost && a.unansweredIds?.length) await a.hold?.();
    if (a.isStale()) {
      const e = new Error(CHAT_ABORTED);
      e.name = 'AbortError';
      throw e;
    }
    // The player's line stays without an answer: the chat shows that the way it
    // does for its own turns (chatService, end of a turn). Refused: the send
    // fails, and the chat says she couldn't reply. Empty: her "…". On a call
    // she stays quiet, and so does an opening nobody asked for.
    if (lost && a.unansweredIds?.length && !a.voiceCall) {
      if (lost === 'refused') throw Object.assign(new Error('MODEL_REFUSED'), { refused: true });
      await persist({ id: randomUUID(), role: 'companion', text: splitReply('', punctuation)[0], ts: Date.now() });
    }
    return { moved, spoken, hops, illegal, noToolHops, lastRejection, comment: moved && reaction ? comment : null, ...(lost ? { lost: true } : {}) };
  } catch (err) {
    if (!timedOut && (ctrl.signal.aborted || a.isStale())) {
      const e = new Error(CHAT_ABORTED);
      e.name = 'AbortError';
      throw e;
    }
    throw err;
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    watchQuiet(null);
    a.registerAbort(ctrl, true);
  }
}

async function rememberNote(characterId: string, input: unknown): Promise<ToolOutcome> {
  const memText = String((input as { text?: string } | undefined)?.text ?? '').trim();
  if (!memText) return { note: 'Nothing saved; the text was empty.' };
  try {
    // 0 = the bounded duplicate guard skipped the write (chess 260725).
    const written = await appendMemory(
      path.join(paths.memoryDir(characterId), 'MEMORY.md'),
      memText,
      undefined,
      { section: 'app' },
    );
    return {
      note:
        written === 0
          ? 'You already saved that a moment ago; nothing new was written. Continue.'
          : 'Saved. Continue; do not mention saving it.',
    };
  } catch {
    return { note: 'Could not save it. Continue.' };
  }
}

// ── the comment on a move, after the turn has passed ─────────────────────────

/** The session fields the comment runs on (both games' sessions have them). */
export interface CommentHost {
  commentCtrl: AbortController | null;
  /** Bumped to drop a comment: a comment is said only under its own number. */
  commentSeq: number;
  spoke: boolean;
  talkedLastMove: boolean;
  recentLines: string[];
  stats: { comments: number; commentsDropped: number };
}

/**
 * The board or the talk moved on (the player moved or said something, the game
 * ended): a comment still being written is about a board that is gone, so it
 * is not said. No-op when none is running.
 */
export function dropComment(s: CommentHost): void {
  s.commentSeq++;
  if (!s.commentCtrl) return;
  s.stats.commentsDropped++;
  try { s.commentCtrl.abort(); } catch { /* already done */ }
  s.commentCtrl = null;
}

/** Say the comment on the move that just landed. The turn has already passed. */
export function sayComment(s: CommentHost, comment: BoardComment, isLive: () => boolean, recentMax: number): void {
  const seq = ++s.commentSeq;
  void comment({
    isStale: () => s.commentSeq !== seq || !isLive(),
    registerAbort: (ctrl, done) => {
      if (!done) s.commentCtrl = ctrl;
      else if (s.commentCtrl === ctrl) s.commentCtrl = null;
    },
  })
    .then((said) => {
      if (!said.length) return;
      s.stats.comments++;
      s.spoke = true;
      s.talkedLastMove = true;
      s.recentLines = [...s.recentLines, ...said.map((m) => m.text)].slice(-recentMax);
    })
    .catch(() => { /* the line is lost, never the move */ });
}

// ── attempts: retry, then a clear failed state (never an engine move) ────────

/** Attempts per character turn before the game stops in the failed state. */
export const MOVE_ATTEMPTS = 3;
/** Pause before attempt 2 and 3 after a provider error or timeout. */
export const RETRY_BACKOFF_MS = [1500, 4000] as const;

/** Error classes a second attempt cannot fix: stop at once. */
const FATAL_CLASSES = new Set<SurfaceErrorClass>([
  'no_api_key',
  'config',
  'auth',
  'payment_required',
  'byok_quota',
  'model_not_found',
  'context_length',
  'not_found',
  'request_too_large',
  'out_of_memory',
]);

function isPersonaRefusal(err: unknown): boolean {
  return String((err as Error | null)?.message ?? '').startsWith(PERSONA_FLAGGED_TOKEN);
}

export type AttemptOutcome =
  | {
      kind: 'moved';
      result: BoardTurnResult;
      attempts: number;
      /** Illegal tool calls across all attempts. */
      illegal: number;
    }
  | {
      kind: 'failed';
      failure: MinigameTurnFailure;
      /** surfaceErrorClass of the last provider error, when there was one. */
      errorClass: SurfaceErrorClass | null;
      illegal: number;
    }
  | { kind: 'aborted' };

export interface AttemptArgs {
  /**
   * Run one attempt. `retryNote` is null on the first attempt, else a short
   * plain sentence saying why the previous attempt did not count, for the
   * turn block.
   */
  attempt: (index: number, retryNote: string | null) => Promise<BoardTurnResult>;
  /** False once the turn no longer matters (game over, superseded). */
  isLive: () => boolean;
  /** raiseUsageLimitPopup for this surface; non-null = cloud wall, stop. */
  onUsageLimit: (err: unknown) => Promise<'depleted' | 'rate_limited' | null>;
  /** Called after each failed attempt (logging, analytics). */
  onAttemptError?: (index: number, err: unknown, errorClass: SurfaceErrorClass) => void;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  /** The turn's clock: no further attempt once it has no room for one. */
  clock?: TurnClock;
}

/**
 * Run a character turn with retries. Illegal moves and timeouts are given back
 * to the model on the next attempt; a usage limit or an auth/config problem
 * stops at once. Returns the failure instead of ever choosing a move.
 */
/** What a fresh start of the turn says about the move the game turned down. */
function rejectedNote(why: string): string {
  return `Your last try did not count: ${why} Make your move now with a legal choice.`;
}

export async function runWithAttempts(p: AttemptArgs): Promise<AttemptOutcome> {
  const max = p.maxAttempts ?? MOVE_ATTEMPTS;
  const sleep = p.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let illegal = 0;
  let retryNote: string | null = null;
  let lastReason: MinigameTurnFailReason = 'no_move';
  let lastClass: SurfaceErrorClass | null = null;
  let ownKey: OwnKeyFailure | null = null;
  let tried = 0;
  for (let i = 0; i < max; i++) {
    if (!p.isLive()) return { kind: 'aborted' };
    if (i > 0 && p.clock && !p.clock.canRetry()) break;
    tried = i + 1;
    try {
      const result = await p.attempt(i, retryNote);
      illegal += result.illegal;
      if (result.moved) return { kind: 'moved', result, attempts: i + 1, illegal };
      if (result.illegal > 0) {
        lastReason = 'illegal_move';
        retryNote = rejectedNote(result.lastRejection ?? 'that move was not legal.');
      } else {
        lastReason = 'no_move';
        retryNote = 'Your last try did not count: you did not make a move. Make your move now.';
      }
      lastClass = null;
      ownKey = null;
    } catch (err) {
      if ((err as Error)?.message === CHAT_ABORTED || !p.isLive()) return { kind: 'aborted' };
      const cls = surfaceErrorClass(err);
      lastClass = cls;
      p.onAttemptError?.(i, err, cls);
      // Refused, not failed: the popup already said why, and asking again
      // would only raise it again.
      if (isPersonaRefusal(err)) {
        return { kind: 'failed', failure: { reason: 'auth', attempts: i + 1 }, errorClass: cls, illegal };
      }
      const limited = await p.onUsageLimit(err);
      if (limited) {
        return {
          kind: 'failed',
          failure: { reason: limited === 'depleted' ? 'credit_wall' : 'rate_limited', attempts: i + 1 },
          errorClass: cls,
          illegal,
        };
      }
      if (cls === 'tools_unsupported') {
        return { kind: 'failed', failure: { reason: 'no_tools', attempts: i + 1 }, errorClass: cls, illegal };
      }
      ownKey = ownKeyFailureOf(err);
      if (FATAL_CLASSES.has(cls)) {
        return {
          kind: 'failed',
          failure: {
            reason: cls === 'auth' || cls === 'no_api_key' ? 'auth' : 'provider_error',
            attempts: i + 1,
            ...(ownKey ? { ownKey } : {}),
          },
          errorClass: cls,
          illegal,
        };
      }
      lastReason = err instanceof BoardTurnTimeout || cls === 'timeout' ? 'timeout' : 'provider_error';
      retryNote = null;
      if (i + 1 < max) {
        const pause = RETRY_BACKOFF_MS[Math.min(i, RETRY_BACKOFF_MS.length - 1)];
        if (p.clock && !p.clock.canRetry(pause)) break;
        await sleep(pause);
      }
    }
  }
  if (!p.isLive()) return { kind: 'aborted' };
  return {
    kind: 'failed',
    failure: { reason: lastReason, attempts: tried, ...(ownKey ? { ownKey } : {}) },
    errorClass: lastClass,
    illegal,
  };
}
