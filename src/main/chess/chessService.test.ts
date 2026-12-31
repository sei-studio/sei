/**
 * Chess service state machine — the parts most likely to corrupt a game:
 *   - the AI move enters the presentation hold, presents as pendingAiMove
 *     when the turn ends, and only commits on ackReveal (the renderer quiet gate)
 *   - an illegal play() gets a retry tool_result, not a broken board
 *   - a player chat during the hold NEVER re-decides: the reply turn is told
 *     the queued move but is text-only (260730: play()/wait() revision on
 *     reply turns was dropped; a stray play() gets a terminal refusal)
 *   - a silent play() is a legitimate turn (no forced table-talk hop)
 *   - consecutive player messages coalesce into one reply turn
 *   - the move prompt states the player's last move in plain words
 *   - draw offers resolve through propose_draw
 *   - a summoned character cannot start a game (mutual exclusion)
 * The LLM, CCE engine, model store, and profile derivation are all mocked;
 * the board (chess.js), the session FSM queue, and the hold are real.
 * CHESS_TIMING is zeroed/stretched so turns present instantly and idle ticks
 * never fire mid-test.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';
import * as chatStore from '../chat/chatStore';
import type { ChatMessage } from '../../shared/ipc';
import type { ChessGameState } from '../../shared/chessIpc';

const { createSpy, getCharacterSpy, patchCharacterSpy } = vi.hoisted(() => ({
  createSpy: vi.fn(),
  getCharacterSpy: vi.fn(),
  patchCharacterSpy: vi.fn(),
}));
vi.mock('../chat/sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => ({ client: { messages: { create: createSpy } }, model: 'test-model' })),
}));
vi.mock('../characterStore', () => ({
  getCharacter: getCharacterSpy,
  patchCharacter: patchCharacterSpy,
}));
vi.mock('../configStore', () => ({
  loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })),
}));
vi.mock('./modelStore', () => ({
  ensureModel: vi.fn(async () => '/fake/model.onnx'),
  modelReady: vi.fn(async () => true),
}));
vi.mock('./chessProfile', () => ({
  getOrCreateChessProfile: vi.fn(async () => ({ elo: 900, styleNote: 'testy', source: 'auto' })),
}));
// The engine returns the first 4 legal moves as "candidates" — deterministic
// and always legal, like the real CCE output.
vi.mock('cce-1', () => ({
  CharacterChessEngine: {
    create: vi.fn(async () => ({
      candidateSet: vi.fn(async (fen: string) => {
        const chess = new Chess(fen);
        const legal = chess.moves({ verbose: true }).slice(0, 4);
        return {
          macro: { text: 'Material is even.' },
          candidates: legal.map((m) => ({
            uci: m.from + m.to + (m.promotion ?? ''),
            san: m.san,
            sentence: `You move ${m.san}.`,
            tags: [],
            line: null,
          })),
        };
      }),
      dispose: vi.fn(),
    })),
  },
}));

import {
  initChessService,
  startChess,
  playerMove,
  ackReveal,
  offerDraw,
  resign,
  handlePlayerChat,
  endChess,
  shutdownChess,
  hasChessCoordinates,
  CHESS_TIMING,
  SQUARE_NAMES_REMINDER,
  __chessPromptProbe,
} from './chessService';

const CHAR = '66666666-6666-4666-8666-666666666666';
let dir: string;
let pushed: ChessGameState[];
let chatPushed: ChatMessage[];
let summoned: boolean;

function lastState(): ChessGameState {
  return pushed[pushed.length - 1];
}

interface PromptParams {
  system?: { text: string }[];
  messages?: unknown[];
  tools?: Array<{ name: string }>;
  stop_sequences?: string[];
}

/**
 * The whole prompt as one string: cached system blocks PLUS the messages tail.
 *
 * 260724 the chess prompt is deliberately split across both — the static
 * table-talk contract rides in the cached system blocks, the volatile per-turn
 * board view rides as the last user message (anything volatile in `system`
 * sits above every message in the cache prefix and makes the transcript
 * uncacheable). Tests assert on prompt CONTENT, so they read both halves and
 * stay indifferent to which side of the cache boundary a line landed on.
 */
function promptText(params: PromptParams): string {
  const sys = (params.system ?? []).map((b) => b.text).join('\n');
  const msgs = (params.messages ?? [])
    .map((m) => {
      const content = (m as { content?: unknown }).content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content.map((b) => (b as { text?: string }).text ?? '').join('\n');
      }
      return '';
    })
    .join('\n');
  return `${sys}\n${msgs}`;
}

/**
 * The per-game session log (chessLog) closes asynchronously and endChess only
 * fires it off, so a write can still be in flight when the temp dir is removed
 * — an ENOTEMPTY that has nothing to do with the code under test. Retry briefly.
 */
async function rmTemp(target: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rm(target, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i >= 20) throw err;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

async function waitFor<T>(fn: () => T | undefined, ms = 4000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chess-'));
  _setUserDataOverride(dir);
  pushed = [];
  chatPushed = [];
  summoned = false;
  initChessService({
    pushState: (s) => pushed.push(s),
    pushDownload: () => {},
    pushChatMessage: (_id, msg) => chatPushed.push(msg),
    isSummoned: () => summoned,
  });
  getCharacterSpy.mockImplementation(async () => ({
    id: CHAR,
    name: 'Marv',
    persona: { source: 'grumpy robot', expanded: 'PERSONA' },
    metadata: {},
  }));
  patchCharacterSpy.mockImplementation(async () => ({}));
  createSpy.mockReset();
  // Default LLM behavior: comment + no tools (used by reaction turns etc).
  createSpy.mockResolvedValue({ content: [{ type: 'text', text: 'gg' }], usage: {} });
  // Presentation timing: keep idle ticks and the conversation cap out of the
  // way unless a test tightens them. (Decisions present instantly since
  // 260729 — the prethink delay is gone from the service itself.)
  CHESS_TIMING.idleMinMs = 120_000;
  CHESS_TIMING.idleMaxMs = 120_000;
  CHESS_TIMING.capMs = 45_000;
  CHESS_TIMING.capReplyCycles = 4;
});

afterEach(async () => {
  await endChess(CHAR);
  await shutdownChess();
  // A finished LLM call records its tokens in the profile's usage ledger
  // (usage/llmUsageLedger.ts) a moment later, fire-and-forget. Let those
  // tracked writes land before the profile dir goes (under CI load they raced
  // the rm: ENOTEMPTY, or wrote after the override was cleared).
  await drainScopedWrites();
  _setUserDataOverride(null);
  await rmTemp(dir);
});

describe('chess session lifecycle', () => {
  it('refuses to start while summoned in Minecraft', async () => {
    summoned = true;
    await expect(startChess(CHAR)).rejects.toThrow(/CHESS_MC_SESSION_ACTIVE/);
  });

  it('player move -> AI decides -> pendingAiMove -> ack commits', async () => {
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      // The move turn offers the play tool; reply with commentary + e7e5.
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [
            { type: 'text', text: 'bold opening' },
            { type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } },
          ],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    const start = await startChess(CHAR, { playerColor: 'w' });
    expect(start.status).toBe('active');
    expect(start.turn).toBe('w');

    const moved = await playerMove(CHAR, 'e2e4');
    expect(moved.ok).toBe(true);

    const pending = await waitFor(() =>
      pushed.find((s) => s.pendingAiMove?.san === 'e5') ? pushed.find((s) => s.pendingAiMove?.san === 'e5') : undefined,
    );
    expect(pending.aiThinking).toBe(true);
    // Board still shows only the player's move until the ack.
    expect(pending.fen).toContain(' b ');
    expect(pending.history).toHaveLength(1);

    const acked = await ackReveal(CHAR, pending.pendingAiMove!.uci);
    expect(acked.history.map((h) => h.san)).toEqual(['e4', 'e5']);
    expect(acked.aiThinking).toBe(false);
    expect(acked.turn).toBe('w');
  });

  it('an illegal play() gets a retry and the game never corrupts', async () => {
    let calls = 0;
    createSpy.mockImplementation(async (params: { tools?: { name: string }[]; messages?: unknown[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        calls++;
        if (calls === 1) {
          return {
            content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'Qh5' } }], // illegal for black
            usage: {},
          };
        }
        return {
          content: [
            { type: 'text', text: 'let me try that again' },
            { type: 'tool_use', id: 'tu2', name: 'play', input: { move: 'c7c5' } },
          ],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove !== null));
    expect(pending.pendingAiMove!.san).toBe('c5');
    expect(calls).toBe(2);
  });

  it('a chat during the hold never re-decides: the reply turn is text-only and the queued move survives a stray play()', async () => {
    const moveSystems: string[] = [];
    createSpy.mockImplementation(
      async (params: PromptParams) => {
        const sys = promptText(params);
        const msgs = JSON.stringify(params.messages);
        if (sys.includes('The moves you are considering')) {
          moveSystems.push(sys);
          return {
            content: [
              { type: 'text', text: 'watch this' },
              { type: 'tool_use', id: `mv${moveSystems.length}`, name: 'play', input: { move: 'e5' } },
            ],
            usage: {},
          };
        }
        if (sys.includes('your move is already chosen')) {
          // Second hop of the same reply turn (after the terminal refusal):
          // end with no further tools, as the note instructs.
          if (msgs.includes('does nothing on this turn')) {
            return { content: [{ type: 'text', text: 'anyway, we will see' }], usage: {} };
          }
          // The model tries to revise anyway (the old 260714 behavior).
          return {
            content: [
              { type: 'text', text: 'changed my mind' },
              { type: 'tool_use', id: 'rev1', name: 'play', input: { move: 'c7c5' } },
            ],
            usage: {},
          };
        }
        return { content: [{ type: 'text', text: 'hi back' }], usage: {} };
      },
    );

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    await waitFor(() => (pushed.some((s) => s.pendingAiMove?.san === 'e5') ? true : undefined));

    // Player chats BEFORE the ack: the reply turn is told the queued move,
    // its stray play() is refused terminally, and the move stays e5.
    const res = await handlePlayerChat({ characterId: CHAR, text: 'that is a mistake' });
    expect(res).not.toBeNull();
    expect(res!.replies.map((r) => r.text)).toContain('changed my mind');
    expect(res!.replies.map((r) => r.text)).toContain('anyway, we will see');

    // The decision ran exactly once and was never revised.
    expect(moveSystems).toHaveLength(1);
    const last = lastState();
    expect(last.pendingAiMove?.san).toBe('e5');
    expect(last.history).toHaveLength(1); // nothing committed yet
    // The reply prompt named the queued move (so the reply cannot contradict
    // it) and asked for text only.
    const replyCall = createSpy.mock.calls.find((c) =>
      promptText(c[0] as PromptParams).includes('your move is already chosen'),
    );
    expect(promptText(replyCall![0] as PromptParams)).toContain('e5');
    expect(promptText(replyCall![0] as PromptParams)).toContain('NO tool call is needed or possible');

    const acked = await ackReveal(CHAR, last.pendingAiMove!.uci);
    expect(acked.history.map((h) => h.san)).toEqual(['e4', 'e5']);
  });

  it('a silent play() is a legitimate turn: no forced table-talk hop, no chat bubbles', async () => {
    let playCalls = 0;
    createSpy.mockImplementation(async (params: PromptParams) => {
      const sys = promptText(params);
      if (sys.includes('The moves you are considering')) {
        playCalls++;
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    // One LLM call; the move presents wordlessly.
    expect(playCalls).toBe(1);
    expect(chatPushed).toHaveLength(0);
    const acked = await ackReveal(CHAR, pending.pendingAiMove!.uci);
    expect(acked.history.map((h) => h.san)).toEqual(['e4', 'e5']);
  });

  it('an idle tick that answers with the "(silence)" sentinel persists and pushes nothing', async () => {
    // The live leak (260721): a quiet-table tick prompted "silence is normal"
    // and the model WROTE the placeholder instead of staying quiet; the raw
    // "(silence)" row landed in chat.jsonl and on screen. The sentinel must be
    // no message at all: no push, no history row.
    CHESS_TIMING.idleMinMs = 40;
    CHESS_TIMING.idleMaxMs = 40;
    let idleTurns = 0;
    createSpy.mockImplementation(async (params: PromptParams) => {
      const sys = promptText(params);
      if (sys.includes('Nothing has happened for about')) {
        idleTurns++;
        // Case + trailing punctuation variant, as models emit it.
        return { content: [{ type: 'text', text: '(Silence).' }], usage: {} };
      }
      return { content: [], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' }); // player to move; the AI idles
    await waitFor(() => (idleTurns >= 1 ? true : undefined));
    await new Promise((r) => setTimeout(r, 100));

    // Companion rows only: a straggling async "game unfinished" SYSTEM row
    // from the previous test's teardown can land here (pre-existing).
    expect(chatPushed.filter((m) => m.role === 'companion')).toHaveLength(0);
    const rows = await chatStore.readAll(CHAR);
    expect(rows.filter((m) => m.role === 'companion')).toHaveLength(0);
  });

  it('the move prompt states the last moves in plain words, not raw SAN history', async () => {
    const systems: string[] = [];
    createSpy.mockImplementation(async (params: PromptParams) => {
      const sys = promptText(params);
      if (sys.includes('The moves you are considering')) {
        systems.push(sys);
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    const sys = systems[0];
    // The player's move arrives translated (the hallucination fix)...
    expect(sys).toContain('Player just played: e4, pawn to e4');
    // ...raw history and the old forced-talk nudge are gone...
    expect(sys).not.toContain('Moves so far');
    expect(sys).toContain('Table talk is OPTIONAL');
    // ...and material talk is guarded against piece confabulation.
    expect(sys).toContain('never name specific pieces');
  });

  it('consecutive player messages coalesce into one reply turn', async () => {
    let replyTurns = 0;
    createSpy.mockImplementation(async (params: PromptParams) => {
      const sys = promptText(params);
      if (sys.includes("it is Player's move")) {
        replyTurns++;
        await new Promise((r) => setTimeout(r, 100)); // keep the turn in flight
        return { content: [{ type: 'text', text: 'yo' }], usage: {} };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' }); // player to move; AI is idle
    const p1 = handlePlayerChat({ characterId: CHAR, text: 'one' });
    // Give the first dispatch a beat to start, then stack two more sends.
    await new Promise((r) => setTimeout(r, 30));
    const p2 = handlePlayerChat({ characterId: CHAR, text: 'two' });
    const p3 = handlePlayerChat({ characterId: CHAR, text: 'three' });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    // First send got its own turn; the two stacked sends shared ONE turn.
    expect(replyTurns).toBe(2);
    expect(r2!.replies).toEqual(r3!.replies);
    expect(r1!.replies.map((m) => m.text)).toContain('yo');
  });

  it('declining a player draw offer by moving clears the offer', async () => {
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [
            { type: 'text', text: 'no draw. we play.' },
            { type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } },
          ],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await offerDraw(CHAR);
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    expect(pending.drawOffer).toBe('player'); // still standing until the move lands
    const acked = await ackReveal(CHAR, pending.pendingAiMove!.uci);
    expect(acked.drawOffer).toBeNull(); // the move IS the decline
  });

  it("moving past the AI's draw offer declines it and the rerun prompt says so", async () => {
    const systems: string[] = [];
    let playCalls = 0;
    createSpy.mockImplementation(async (params: { tools?: { name: string }[]; system?: { text: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        playCalls++;
        systems.push(promptText(params));
        if (playCalls === 1) {
          // Offer a draw, then (same turn, next hop) play the move.
          return {
            content: [
              { type: 'text', text: 'how about a draw' },
              { type: 'tool_use', id: 'tu1', name: 'propose_draw', input: {} },
            ],
            usage: {},
          };
        }
        const move = playCalls === 2 ? 'e5' : 'Nc6';
        return {
          content: [
            { type: 'text', text: 'fine.' },
            { type: 'tool_use', id: `tu${playCalls}`, name: 'play', input: { move } },
          ],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    expect(pending.drawOffer).toBe('ai');
    await ackReveal(CHAR, pending.pendingAiMove!.uci);

    // The player answers the offer by just playing on.
    const moved = await playerMove(CHAR, 'g1f3');
    expect(moved.ok).toBe(true);
    expect(moved.state.drawOffer).toBeNull();
    await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'Nc6'));
    expect(systems[systems.length - 1]).toContain('declined');
  });

  it('propose_draw accepts a standing player offer and ends the game', async () => {
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [
            { type: 'text', text: 'fine, a draw' },
            { type: 'tool_use', id: 'tu', name: 'propose_draw', input: {} },
          ],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await offerDraw(CHAR);
    await playerMove(CHAR, 'e2e4');
    const ended = await waitFor(() => pushed.find((s) => s.status === 'ended'));
    expect(ended.result).toEqual({ winner: null, reason: 'draw-agreed' });
    // The draw leaves a history summary row in the transcript.
    const row = await waitFor(() => chatPushed.find((m) => m.event?.kind === 'play'));
    // 260728: every game surface writes the same sentence, results excluded.
    // See src/main/chat/playSummary.ts for why the outcome was dropped.
    expect(row.text).toBe('You and Marv played Chess for a few seconds.');
  });
});

describe('chess history summary row', () => {
  // Mirrors the watch session-end transcript row: every finished game leaves a
  // system message (event.kind 'play') whose text is the human-readable line.

  it('checkmate writes the summary row naming the winner and move count', async () => {
    let moveTurns = 0;
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        moveTurns++;
        // Fool's mate: 1. f3 e5 2. g4 Qh4#
        const move = moveTurns === 1 ? 'e5' : 'Qh4';
        return {
          content: [{ type: 'tool_use', id: `tu${moveTurns}`, name: 'play', input: { move } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'f2f3');
    const p1 = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    await ackReveal(CHAR, p1.pendingAiMove!.uci);
    await playerMove(CHAR, 'g2g4');
    const p2 = await waitFor(() =>
      pushed.slice().reverse().find((s) => s.pendingAiMove?.san === 'Qh4#'),
    );
    const acked = await ackReveal(CHAR, p2.pendingAiMove!.uci);
    expect(acked.status).toBe('ended');
    expect(acked.result).toEqual({ winner: 'b', reason: 'checkmate' });

    const row = await waitFor(() => chatPushed.find((m) => m.event?.kind === 'play'));
    expect(row.role).toBe('system');
    expect(row.event).toEqual({
      kind: 'play',
      game: 'Chess',
      durationMs: expect.any(Number),
      // Replay payload (260724): the recorded moves let the renderer rebuild
      // and scrub the finished game from the transcript row.
      chess: {
        moves: [
          { san: 'f3', uci: 'f2f3' },
          { san: 'e5', uci: 'e7e5' },
          { san: 'g4', uci: 'g2g4' },
          { san: 'Qh4#', uci: 'd8h4' },
        ],
        playerColor: 'w',
        result: { winner: 'b', reason: 'checkmate' },
        aiElo: expect.any(Number),
      },
    });
    expect(row.text).toBe('You and Marv played Chess for a few seconds.');
  });

  it('player resign writes the summary row with the companion as winner', async () => {
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    await ackReveal(CHAR, pending.pendingAiMove!.uci);

    const resigned = await resign(CHAR);
    expect(resigned.result).toEqual({ winner: 'b', reason: 'resign' });

    const row = await waitFor(() => chatPushed.find((m) => m.event?.kind === 'play'));
    expect(row.text).toBe('You and Marv played Chess for a few seconds.');
  });

  it('closing an in-progress game writes the unfinished row; a moveless close leaves none', async () => {
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    // No moves played: closing leaves no transcript row at all.
    await startChess(CHAR, { playerColor: 'w' });
    await endChess(CHAR);
    await new Promise((r) => setTimeout(r, 50));
    expect(chatPushed.filter((m) => m.event?.kind === 'play')).toHaveLength(0);

    // Moves on the board: closing records the unfinished game.
    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    await endChess(CHAR);
    const row = await waitFor(() => chatPushed.find((m) => m.event?.kind === 'play'));
    expect(row.text).toBe('You and Marv left a chess game unfinished.');
  });

  it('app shutdown mid-game records the unfinished game', async () => {
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    await shutdownChess();
    const row = await waitFor(() => chatPushed.find((m) => m.event?.kind === 'play'));
    expect(row.text).toBe('You and Marv left a chess game unfinished.');
  });

  it('a moveless game WITH table talk still records the unfinished row (stale-context fix)', async () => {
    // 260722: a 0-move abandoned game used to leave no transcript marker even
    // when chat happened during it, so later plain-chat turns read the stale
    // game talk as a live game ("the board's still waiting").
    createSpy.mockResolvedValue({ content: [{ type: 'text', text: 'hi back' }], usage: {} });
    await startChess(CHAR, { playerColor: 'w' });
    const r = await handlePlayerChat({ characterId: CHAR, text: 'hey marv' });
    expect(r!.replies.map((m) => m.text)).toContain('hi back');
    await endChess(CHAR);
    const row = await waitFor(() => chatPushed.find((m) => m.event?.kind === 'play'));
    expect(row.text).toBe('You and Marv left a chess game unfinished.');
  });
});

describe('a group-call line with another name in it (T871)', () => {
  const rows = async (): Promise<string[]> => (await chatStore.readAll(CHAR)).filter((m) => m.role === 'user').map((m) => m.text);

  it('is in her transcript once, before what the other one said, and she answers it', async () => {
    const prompts: string[] = [];
    createSpy.mockImplementation(async (params: PromptParams) => {
      prompts.push(promptText(params));
      return { content: [{ type: 'text', text: 'hi back' }], usage: {} };
    });
    const { observeVoiceLine } = await import('../chat/chatService');
    await startChess(CHAR, { playerColor: 'w' });
    await observeVoiceLine(CHAR, 'player', 'Sui, who is winning', { stop: true });
    await observeVoiceLine(CHAR, 'Sui', 'you are');
    prompts.length = 0;
    const res = await handlePlayerChat({ characterId: CHAR, text: 'Sui, who is winning', voiceCall: true, order: { asked: 'after', first: 'Sui', answered: true } });
    expect(res!.replies.map((m) => m.text)).toEqual(['hi back']);
    expect(await rows()).toEqual(['Sui, who is winning', '(Sui, on the call): you are']);
    expect(prompts.at(-1)!.split('Sui, who is winning')).toHaveLength(2);
  });

  it('is saved here when she is asked first, or with everybody', async () => {
    createSpy.mockResolvedValue({ content: [{ type: 'text', text: 'hi back' }], usage: {} });
    await startChess(CHAR, { playerColor: 'w' });
    await handlePlayerChat({ characterId: CHAR, text: 'Marv, who is winning', voiceCall: true, order: { asked: 'first' } });
    await handlePlayerChat({ characterId: CHAR, text: 'and now', voiceCall: true });
    expect(await rows()).toEqual(['Marv, who is winning', 'and now']);
  });

  it('that overtakes one she is still answering: both are answered in turn', async () => {
    let go!: () => void;
    const slow = new Promise<void>((r) => { go = r; });
    let n = 0;
    createSpy.mockImplementation(async () => {
      const i = n++;
      if (i === 0) await slow;
      return { content: [{ type: 'text', text: i === 0 ? 'to the first' : 'to the second' }], usage: {} };
    });
    const { observeVoiceLine } = await import('../chat/chatService');
    await startChess(CHAR, { playerColor: 'w' });
    const one = handlePlayerChat({ characterId: CHAR, text: 'Marv, how do you like it', voiceCall: true, order: { asked: 'first' } });
    await vi.waitFor(() => expect(n).toBe(1));
    await observeVoiceLine(CHAR, 'player', 'Sui, and you', { stop: true });
    const two = handlePlayerChat({ characterId: CHAR, text: 'Sui, and you', voiceCall: true, order: { asked: 'after', first: 'Sui', open: [{ text: 'Marv, how do you like it', named: true }] } });
    go();
    expect((await one)!.replies.map((m) => m.text)).toEqual(['to the first']);
    expect((await two)!.replies.map((m) => m.text)).toEqual(['to the second']);
    expect(await rows()).toEqual(['Marv, how do you like it', 'Sui, and you']);
  });

  it('comes from chat:send with its order', async () => {
    const { readFile } = await import('node:fs/promises');
    const ipc = await readFile(new URL('../ipc.ts', import.meta.url), 'utf8');
    expect(/await chess\.handlePlayerChat\(\{[^}]*\}\)/.exec(ipc)?.[0]).toContain('order: args.order,');
  });
});

describe('prompt truth and pacing (260722 commentary fixes)', () => {
  it('every chess prompt carries the table-talk contract (no move narration, spoken-aloud rule)', async () => {
    const systems: string[] = [];
    createSpy.mockImplementation(async (params: PromptParams) => {
      const sys = promptText(params);
      if (sys.includes('# CHESS GAME')) systems.push(sys);
      if (sys.includes('The moves you are considering')) {
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'yo' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await handlePlayerChat({ characterId: CHAR, text: 'ready?' }); // chat-reply prompt
    await playerMove(CHAR, 'e2e4'); // move prompt
    await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    expect(systems.length).toBeGreaterThanOrEqual(2);
    for (const sys of systems) {
      expect(sys).toContain('NEVER SAY COORDINATES OR NOTATION');
      expect(sys).toContain('Do not announce the move you are about to play');
      expect(sys).toContain('SPOKEN OUT LOUD');
      // Chess talk itself is WANTED (260724): the old contract banned plans,
      // piece talk and analysis on top of notation, which left mood-only filler.
      expect(sys).toContain('TALK ABOUT THE CHESS');
    }
    // The move prompt additionally forbids revealing the picked move.
    const moveSys = systems.find((t) => t.includes('The moves you are considering'))!;
    expect(moveSys).toContain('Never reveal or describe the move you are about to play');
  });

  it('every chess LLM request pins transcript stop sequences and the own-lines-only rule (260722 TTS prompt leak)', async () => {
    // Live capture (260722, voice call): a chat-reply turn kept generating past
    // Lyra's own lines — a fabricated player turn ("Human: [22 Jul 11:32]
    // *plays Nc6*") followed by an invented game direction "(Lyra, it is now
    // your turn to move...)" — and speak() persisted and TTS'd the whole
    // continuation as her voice. The fix is structural, not an output scrub:
    // stop_sequences end generation the instant the model starts writing the
    // other side of the transcript, and the table-talk contract forbids
    // writing anyone else's lines or turn directions in the first place.
    const reqs: PromptParams[] = [];
    createSpy.mockImplementation(
      async (params: PromptParams) => {
        reqs.push(params);
        const sys = promptText(params);
        if (sys.includes('The moves you are considering')) {
          return {
            content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
            usage: {},
          };
        }
        return { content: [{ type: 'text', text: 'yo' }], usage: {} };
      },
    );

    await startChess(CHAR, { playerColor: 'w' });
    await handlePlayerChat({ characterId: CHAR, text: 'good move' }); // chat-reply turn
    await playerMove(CHAR, 'e2e4'); // move turn
    await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));

    expect(reqs.length).toBeGreaterThanOrEqual(2);
    for (const req of reqs) {
      // The request may never let the model write the player's next turn or
      // the app's own nudge convention.
      expect(req.stop_sequences).toEqual(
        expect.arrayContaining(['\nHuman:', '\nPlayer:', '\n(game)']),
      );
      const sys = promptText(req);
      expect(sys).toContain('Write ONLY your own lines');
      expect(sys).toContain('never "Human:" / "Player:" lines');
    }
  });

  it('a stray wait() on a reply turn gets the terminal refusal and never touches the queued move', async () => {
    // 260730: wait() is no longer a tool at all. A model that recalls it from
    // an older game hits the unknown-tool fallthrough, which must read as
    // FINAL (the live "not available right now" wording read as transient and
    // produced retry loops) and must leave the presented move in place.
    const notes: string[] = [];
    createSpy.mockImplementation(
      async (params: PromptParams) => {
        const sys = promptText(params);
        const msgs = JSON.stringify(params.messages);
        if (sys.includes('The moves you are considering')) {
          return {
            content: [{ type: 'tool_use', id: 'mv1', name: 'play', input: { move: 'e5' } }],
            usage: {},
          };
        }
        if (sys.includes('your move is already chosen')) {
          if (msgs.includes('does nothing on this turn')) {
            notes.push(msgs);
            return { content: [], usage: {} };
          }
          return {
            content: [{ type: 'tool_use', id: 'w1', name: 'wait', input: {} }],
            usage: {},
          };
        }
        return { content: [{ type: 'text', text: 'hi back' }], usage: {} };
      },
    );

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    await waitFor(() => (pushed.some((s) => s.pendingAiMove?.san === 'e5') ? true : undefined));
    await handlePlayerChat({ characterId: CHAR, text: 'wait, dont move yet' });
    // The refusal reached the model, was terminal, and the move never retracted.
    expect(notes.length).toBe(1);
    expect(notes[0]).toContain('Do not call it again');
    const last = lastState();
    expect(last.pendingAiMove?.san).toBe('e5');
    const acked = await ackReveal(CHAR, last.pendingAiMove!.uci);
    expect(acked.history.map((h) => h.san)).toEqual(['e4', 'e5']);
  });

  it('a decided move presents immediately: no artificial delay after the decision', async () => {
    // 260729: the sampled prethink delay is gone; the only wait the player
    // sees is the real engine + LLM latency.
    createSpy.mockImplementation(async (params: { tools?: { name: string }[] }) => {
      if (params.tools?.some((t) => t.name === 'play')) {
        return {
          content: [{ type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'gg' }], usage: {} };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(
      () => pushed.find((s) => s.pendingAiMove?.san === 'e5'),
      2_000,
    );
    expect(pending.pendingAiMove!.san).toBe('e5');
  });
});

describe('continuity, caching and the coordinate ban (260724)', () => {
  /** Drive a short real game so there is a move record to inspect. */
  async function playOpening(): Promise<PromptParams[]> {
    const reqs: PromptParams[] = [];
    createSpy.mockImplementation(async (params: PromptParams) => {
      reqs.push(params);
      const p = promptText(params);
      if (p.includes('The moves you are considering')) {
        // Pick whatever the mock engine offered first for this position.
        const m = /^1\. (\S+):/m.exec(p.slice(p.indexOf('The moves you are considering')));
        return {
          content: [{ type: 'tool_use', id: `t${reqs.length}`, name: 'play', input: { move: m![1] } }],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'yo' }], usage: {} };
    });
    const start = await startChess(CHAR, { playerColor: 'w' });
    let fen = start.fen;
    // Three full moves, each picked from what is actually legal now — the mock
    // engine answers with the first legal move, which can block a fixed script.
    for (let i = 0; i < 3; i++) {
      const legal = new Chess(fen).moves({ verbose: true })[0];
      const seen = pushed.length; // only look at states pushed AFTER this move
      const r = await playerMove(CHAR, legal.from + legal.to + (legal.promotion ?? ''));
      expect(r.ok).toBe(true);
      const p = await waitFor(() => pushed.slice(seen).find((s) => s.pendingAiMove));
      const acked = await ackReveal(CHAR, p.pendingAiMove!.uci);
      fen = acked.fen;
    }
    return reqs;
  }

  it('carries the whole game as one conversation: every ply and the moves she also considered', async () => {
    const reqs = await playOpening();
    // One more turn so the thread has caught up with the last committed ply
    // (a move turn is built before its own move lands), and so this also covers
    // a chat-reply turn carrying the full record.
    await handlePlayerChat({ characterId: CHAR, text: 'how are we doing' });
    const last = promptText(reqs[reqs.length - 1]);
    // Move 1 is still visible at move 4 — the old prompt kept a 2-ply keyhole.
    expect(last).toContain('(game) Move 1: they played');
    expect(last).toContain('(game) Move 2: they played');
    expect(last).toContain('(game) Move 3: they played');
    // Every committed ply is in there, both sides, in order.
    const recorded = [...last.matchAll(/\(game\) Move \d+: (you|they) played/g)];
    expect(recorded).toHaveLength(lastState().history.length);
    // Her own plies carry the alternatives she passed over, so a later turn can
    // answer "why didn't you take with the other knight" instead of guessing.
    expect(last).toMatch(/\(game\) Move 1: you played .*\(you were also considering /);
  });

  it('puts the cache breakpoint before the volatile turn block, never inside system', async () => {
    const reqs = await playOpening();
    for (const req of reqs) {
      // Nothing volatile may live in `system`: it sits above every message in
      // the cache prefix and would make the whole transcript uncacheable.
      const sys = (req.system ?? []).map((b) => b.text).join('\n');
      expect(sys).toContain('# CHESS GAME'); // the STATIC contract does live there
      expect(sys).not.toContain('The moves you are considering');
      expect(sys).not.toContain('Game state:');

      // The last message is the volatile turn block and carries NO breakpoint;
      // the breakpoint sits on an earlier, byte-stable message.
      const msgs = (req.messages ?? []) as Array<{ content: unknown }>;
      const marked = msgs.filter((m) =>
        Array.isArray(m.content) &&
        (m.content as Array<{ cache_control?: unknown }>).some((b) => b.cache_control),
      );
      expect(marked.length).toBeLessThanOrEqual(1);
      if (marked.length === 1) expect(marked[0]).not.toBe(msgs[msgs.length - 1]);
    }
  });

  it('offers an identical tool array on every turn kind (tools head the cache prefix)', async () => {
    const reqs = await playOpening();
    await handlePlayerChat({ characterId: CHAR, text: 'nice one' });
    const shapes = new Set(reqs.map((r) => (r.tools ?? []).map((t) => t.name).join(',')));
    expect(shapes.size).toBe(1);
    expect([...shapes][0]).toContain('play');
    // 260730: wait() is gone (reply turns are text-only).
    expect([...shapes][0]).not.toContain('wait');
  });

  it('drops a spoken line containing a square or notation, and keeps ordinary chess talk', async () => {
    createSpy.mockImplementation(async (params: PromptParams) => {
      const p = promptText(params);
      if (p.includes('The moves you are considering')) {
        return {
          content: [
            { type: 'text', text: 'i think i have to play exd5 here' },
            { type: 'tool_use', id: 'tu1', name: 'play', input: { move: 'e5' } },
          ],
          usage: {},
        };
      }
      return { content: [{ type: 'text', text: 'your knight has been annoying me all game' }], usage: {} };
    });
    await startChess(CHAR, { playerColor: 'w' });
    await handlePlayerChat({ characterId: CHAR, text: 'hey' });
    await playerMove(CHAR, 'e2e4');
    const p = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    await ackReveal(CHAR, p.pendingAiMove!.uci);

    const said = chatPushed.map((m) => m.text);
    // Notation is thrown away rather than mangled...
    expect(said).not.toContain('i think i have to play exd5 here');
    // ...but chess talk in plain words is exactly what the contract asks for.
    expect(said).toContain('your knight has been annoying me all game');
  });

  // 261008: the coordinate ban, restated as the last line of the volatile turn
  // block on move and reply turns (Haiku 5.5 named squares in 7 of 15 probe
  // lines when the ban lived only in the cached contract). A plain idle tick
  // puts it just before its closing permission to stay quiet (next test).
  it('ends every turn block with the plain-words reminder', async () => {
    // Snapshot the last message when the call is made: the turn loop appends
    // the assistant turn and tool results to the same array afterwards.
    const tails: string[] = [];
    createSpy.mockImplementation(async (params: PromptParams) => {
      const msgs = (params.messages ?? []) as Array<{ content: unknown }>;
      const last = msgs[msgs.length - 1].content;
      const tail = typeof last === 'string' ? last : (last as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n');
      tails.push(tail);
      const m = /^1\. (\S+):/m.exec(tail.slice(Math.max(0, tail.indexOf('The moves you are considering'))));
      if (tail.includes('The moves you are considering') && m) {
        return { content: [{ type: 'tool_use', id: `t${tails.length}`, name: 'play', input: { move: m[1] } }], usage: {} };
      }
      return { content: [{ type: 'text', text: 'yo' }], usage: {} };
    });
    await startChess(CHAR, { playerColor: 'w' });
    await handlePlayerChat({ characterId: CHAR, text: 'hey' });
    await playerMove(CHAR, 'e2e4');
    const p = await waitFor(() => pushed.find((st) => st.pendingAiMove));
    await ackReveal(CHAR, p.pendingAiMove!.uci);
    expect(tails.some((t) => t.includes('The moves you are considering'))).toBe(true);
    expect(tails.some((t) => t.includes('Reply to their message') || t.includes('just reply to their message'))).toBe(true);
    for (const t of tails) expect(t.trimEnd().endsWith(SQUARE_NAMES_REMINDER)).toBe(true);
    // The reminder itself must survive the filter it describes.
    expect(hasChessCoordinates(SQUARE_NAMES_REMINDER)).toBe(false);
  });

  it('ends a plain idle tick on the permission to stay quiet, after the reminder', async () => {
    const chess = new Chess();
    const s = {
      chess, playerColor: 'w', history: [], hold: null, drawOffer: null, lastMacro: '', gameLog: [],
    } as unknown as Parameters<typeof __chessPromptProbe.buildChessTurnBlock>[0];
    const idle = await __chessPromptProbe.buildChessTurnBlock(s, 'idle', 'Ouen', 30, false);
    expect(idle).toContain(SQUARE_NAMES_REMINDER);
    expect(idle.indexOf(SQUARE_NAMES_REMINDER)).toBeLessThan(idle.indexOf('A message is OPTIONAL here'));
    expect(idle.trimEnd().endsWith('do not write a line about staying quiet.')).toBe(true);
    const nudge = await __chessPromptProbe.buildChessTurnBlock(s, 'idle', 'Ouen', 30, true);
    expect(nudge.trimEnd().endsWith(SQUARE_NAMES_REMINDER)).toBe(true);
  });

  // T775 (261222): "You just WON (checkmate)." read backwards in 7 of 9 of the
  // companion's own checkmate wins ("Wait, you won? ... Mika, you got me").
  // The block now names the winner and the loser, the mating piece and the
  // final material.
  describe('game-over block names both sides', () => {
    const ended = (moves: string[], playerColor: 'w' | 'b', result: { winner: 'w' | 'b' | null; reason: string }) => {
      const chess = new Chess();
      const history = moves.map((san) => {
        const m = chess.move(san);
        return { san: m.san, uci: m.from + m.to, fen: chess.fen() };
      });
      return {
        chess, playerColor, history, result, hold: null, drawOffer: null, lastMacro: '', gameLog: [],
      } as unknown as Parameters<typeof __chessPromptProbe.buildChessTurnBlock>[0];
    };
    const FOOLS_MATE = ['f3', 'e5', 'g4', 'Qh4#'];

    it('the companion checkmates the player', async () => {
      const s = ended(FOOLS_MATE, 'w', { winner: 'b', reason: 'checkmate' });
      const block = await __chessPromptProbe.buildChessTurnBlock(s, 'game-over', 'Mika', 0, false, 'Lyra');
      expect(block).toContain("You, Lyra, won by checkmate: your queen checkmated Mika's king. Mika lost.");
      expect(block).toContain(
        'Material left on the board at the end: Lyra has 39 points, Mika has 39 points. Material is even.',
      );
      expect(block).not.toMatch(/\byou \d+ points/);
      expect(block).not.toMatch(/You just (WON|LOST)/);
      expect(block.trimEnd().endsWith(SQUARE_NAMES_REMINDER)).toBe(true);
      expect(hasChessCoordinates(block.slice(0, block.indexOf(SQUARE_NAMES_REMINDER)))).toBe(false);
    });

    it('the player checkmates the companion', async () => {
      const s = ended(FOOLS_MATE, 'b', { winner: 'b', reason: 'checkmate' });
      const block = await __chessPromptProbe.buildChessTurnBlock(s, 'game-over', 'Mika', 0, false, 'Lyra');
      expect(block).toContain("Mika won by checkmate: Mika's queen checkmated your king. You, Lyra, lost.");
    });

    // 261222 review: the piece came from the first letter of the SAN, so a
    // promotion mate ("c8=Q#") read as a pawn and "O-O#" as nothing useful.
    const fromFen = (fen: string, moves: string[], playerColor: 'w' | 'b', winner: 'w' | 'b') => {
      const chess = new Chess(fen);
      const history = moves.map((san) => {
        const m = chess.move(san);
        return { san: m.san, uci: m.from + m.to, fen: chess.fen() };
      });
      return {
        chess, playerColor, history, result: { winner, reason: 'checkmate' }, hold: null, drawOffer: null, lastMacro: '', gameLog: [],
      } as unknown as Parameters<typeof __chessPromptProbe.buildChessTurnBlock>[0];
    };

    it('names the promoted piece for a promotion mate, and who is ahead on material', async () => {
      const s = fromFen('k7/ppP4p/8/8/8/8/8/4K3 b - - 0 1', ['h6', 'c8=Q#'], 'b', 'w');
      expect(s.history[1].san).toBe('c8=Q#');
      const block = await __chessPromptProbe.buildChessTurnBlock(s, 'game-over', 'Mika', 0, false, 'Lyra');
      expect(block).toContain("You, Lyra, won by checkmate: your queen checkmated Mika's king. Mika lost.");
      expect(block).toContain('Lyra has 9 points, Mika has 3 points. Lyra is ahead by 6.');
    });

    it('names the rook for a castling mate', async () => {
      const s = fromFen('4rkr1/p3p1p1/8/8/8/8/8/4K2R b K - 0 1', ['a6', 'O-O#'], 'w', 'w');
      expect(s.history[1].san).toBe('O-O#');
      const block = await __chessPromptProbe.buildChessTurnBlock(s, 'game-over', 'Mika', 0, false, 'Lyra');
      expect(block).toContain("Mika won by checkmate: Mika's rook checkmated your king. You, Lyra, lost.");
      expect(block).toContain('Lyra has 13 points, Mika has 5 points. Lyra is ahead by 8.');
    });

    it('resignations and draws say who won, or that nobody did', async () => {
      const resign = await __chessPromptProbe.buildChessTurnBlock(
        ended(['e4'], 'w', { winner: 'b', reason: 'resign' }), 'game-over', 'Mika', 0, false, 'Lyra',
      );
      expect(resign).toContain('Mika resigned, so you, Lyra, won and Mika lost.');
      const forfeit = await __chessPromptProbe.buildChessTurnBlock(
        ended(['e4'], 'w', { winner: 'w', reason: 'forfeit' }), 'game-over', 'Mika', 0, false, 'Lyra',
      );
      expect(forfeit).toContain('You, Lyra, resigned, so Mika won and you lost.');
      const draw = await __chessPromptProbe.buildChessTurnBlock(
        ended(['e4'], 'w', { winner: null, reason: 'draw-agreed' }), 'game-over', 'Mika', 0, false, 'Lyra',
      );
      expect(draw).toContain('it is a draw (you both agreed to a draw). Nobody won.');
    });
  });

  it('caps a turn at a couple of bubbles even when the model writes five', async () => {
    createSpy.mockResolvedValue({
      content: [{ type: 'text', text: 'one\ntwo\nthree\nfour\nfive' }],
      usage: {},
    });
    await startChess(CHAR, { playerColor: 'w' });
    await handlePlayerChat({ characterId: CHAR, text: 'hey' });
    expect(chatPushed.length).toBeLessThanOrEqual(3);
  });
});

describe('hasChessCoordinates', () => {
  it('catches squares, notation and castling', () => {
    for (const t of [
      'e4', 'i think i have to play exd5 here', 'Nf3 was a mistake', 'Qxd5+ and you are done',
      'O-O then', '0-0-0 lol', 'the pawn on d5 is dead', 'Rae1', 'e8=Q#',
    ]) {
      expect(hasChessCoordinates(t), t).toBe(true);
    }
  });

  // 261008: models also type SAN lowercase. A lowercase piece letter glued to
  // the square hid it from the word-boundary check, so "nf6 was me thinking
  // about it way too late" (a live Haiku 5.5 game-over line) was spoken.
  it('catches lowercase SAN, lowercase castling and a capitalised pawn capture', () => {
    for (const t of [
      'nf6 was me thinking about it way too late', 'nxf6', 'qxd5+ and you are done', 'nbd7', 'kxe2', 'rxe1#',
      'exd5', 'e8=q', 'bxc4', 'o-o then', 'o-o-o lol', 'O-o', '(nf6)', 'nf6, really',
      'Exd5 hurt', 'Nf6!?',
    ]) {
      expect(hasChessCoordinates(t), t).toBe(true);
    }
  });

  it('still leaves ordinary words and capitalised non-squares alone', () => {
    for (const t of [
      'be right back', 'A1 steak sauce', 'watching F1 later', 'Box of chocolates', 'nb that was rough',
      'knights are weird', 'okay rook time',
    ]) {
      expect(hasChessCoordinates(t), t).toBe(false);
    }
  });

  it('leaves ordinary chess talk alone', () => {
    for (const t of [
      'your knight has been annoying me all game',
      'i think im getting squeezed here',
      'you really just gave me that rook',
      'that bishop has been staring at me the whole time',
      'this is going badly for me and i know it',
      'nehehe',
      'the pawn in front of your king is lonely',
      'ok wait how does castling work again',
    ]) {
      expect(hasChessCoordinates(t), t).toBe(false);
    }
  });
});

describe('one player line gets one reply round (261020)', () => {
  // T157 bug 7: a chess chat reply that rode with remember() got a second hop
  // off the "Saved. Continue" tool result, and that hop answered the same
  // player line again in new words. Same bug and fix as the chat surface.
  const isMoveTurn = (params: PromptParams): boolean => promptText(params).includes('The moves you are considering');
  // Any answer to the remember() call (saved, duplicate, or failed) is a tool
  // result for its id; the next hop is the one that sees it.
  const sawSaved = (params: PromptParams): boolean => JSON.stringify(params.messages).includes('"tool_use_id":"rem1"');

  it('a chat reply beside remember() is the whole turn: one call, spoken once, memory written', async () => {
    let replyCalls = 0;
    createSpy.mockImplementation(async (params: PromptParams) => {
      if (isMoveTurn(params)) {
        return { content: [{ type: 'tool_use', id: 'mv', name: 'play', input: { move: 'e5' } }], usage: {} };
      }
      replyCalls++;
      if (sawSaved(params)) {
        return { content: [{ type: 'text', text: 'noted, the lighthouse game, got it' }], usage: {} };
      }
      return {
        content: [
          { type: 'text', text: 'oh a lighthouse game next, i like it' },
          { type: 'tool_use', id: 'rem1', name: 'remember', input: { text: 'Player wants a lighthouse-themed game next' } },
        ],
        usage: {},
      };
    });

    await startChess(CHAR, { playerColor: 'w' });
    chatPushed.length = 0;
    replyCalls = 0;
    await handlePlayerChat({ characterId: CHAR, text: 'remember, next game we play the lighthouse opening' });

    expect(replyCalls).toBe(1);
    expect(chatPushed.map((m) => m.text)).toEqual(['oh a lighthouse game next, i like it']);
    const { paths } = await import('../paths');
    const { readFile } = await import('node:fs/promises');
    const mem = await readFile(path.join(paths.memoryDir(CHAR), 'MEMORY.md'), 'utf8');
    expect(mem).toContain('lighthouse-themed game');
  });

  it('remember() with no reply text still gets the hop that answers', async () => {
    let replyCalls = 0;
    createSpy.mockImplementation(async (params: PromptParams) => {
      if (isMoveTurn(params)) {
        return { content: [{ type: 'tool_use', id: 'mv', name: 'play', input: { move: 'e5' } }], usage: {} };
      }
      replyCalls++;
      if (sawSaved(params)) return { content: [{ type: 'text', text: 'ok noted' }], usage: {} };
      return {
        content: [{ type: 'tool_use', id: 'rem1', name: 'remember', input: { text: 'Player has a cat named Miso' } }],
        usage: {},
      };
    });

    await startChess(CHAR, { playerColor: 'w' });
    chatPushed.length = 0;
    replyCalls = 0;
    await handlePlayerChat({ characterId: CHAR, text: 'my cat miso keeps walking on the board' });

    expect(replyCalls).toBe(2);
    expect(chatPushed.map((m) => m.text)).toEqual(['ok noted']);
  });

  it('a move turn whose first hop talks and remembers still goes on to play()', async () => {
    createSpy.mockImplementation(async (params: PromptParams) => {
      if (!isMoveTurn(params)) return { content: [{ type: 'text', text: 'gg' }], usage: {} };
      if (sawSaved(params)) {
        return { content: [{ type: 'tool_use', id: 'mv', name: 'play', input: { move: 'e5' } }], usage: {} };
      }
      return {
        content: [
          { type: 'text', text: 'king pawn again, you never change' },
          { type: 'tool_use', id: 'rem1', name: 'remember', input: { text: 'Player always opens with the king pawn' } },
        ],
        usage: {},
      };
    });

    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    expect(pending.pendingAiMove!.san).toBe('e5');
  });
});

/**
 * T888: the interrupt button on a call. The game is not told of the press.
 * Every line it sends to the call says when what it answers happened
 * (SpokenLineContext.causedAt), and the renderer leaves out one from before
 * the press (useVoiceStore.leaving.test.ts). `heard()` is what is then played.
 */
describe('the interrupt button on a call (T888)', () => {
  type Block = { type: string; text?: string; id?: string; name?: string; input?: object };
  /** Model calls that wait for their answer. */
  let asks: Array<{ prompt: string; answer: (...content: Block[]) => void; fail: (err: Error) => void }>;
  let sent: Array<{ text: string; causedAt?: number }>;
  let pressed: number;

  const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));
  const line = (text: string): Block => ({ type: 'text', text });
  const plays = (move: string): Block => ({ type: 'tool_use', id: 'p', name: 'play', input: { move } });
  const ask = (n: number) => waitFor(() => asks[n - 1]);
  const said = (text: string) => waitFor(() => sent.find((l) => l.text === text));
  const press = async (): Promise<void> => {
    await wait(3);
    pressed = Date.now();
    await wait(3);
  };
  const heard = (): string[] => sent.filter((l) => l.causedAt === undefined || l.causedAt > pressed).map((l) => l.text);
  const written = async (): Promise<string[]> => (await chatStore.readAll(CHAR)).filter((m) => m.role === 'companion').map((m) => m.text);
  const talks = (text: string) => void handlePlayerChat({ characterId: CHAR, text, voiceCall: true });

  beforeEach(() => {
    asks = [];
    sent = [];
    pressed = 0;
    initChessService({
      pushState: (s) => pushed.push(s),
      pushDownload: () => {},
      pushChatMessage: (_id, msg, speech) => {
        if (msg.role === 'companion') sent.push({ text: msg.text, causedAt: speech?.causedAt });
      },
      isSummoned: () => false,
    });
    createSpy.mockImplementation(
      (params: PromptParams) =>
        new Promise((resolve, reject) => {
          asks.push({ prompt: promptText(params), answer: (...content) => resolve({ content, usage: {} }), fail: reject });
        }),
    );
  });
  afterEach(() => {
    for (const a of asks) a.answer();
  });

  it('a remark on a move that was under way is not played; the move goes on and the line is written', async () => {
    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const turn = await ask(1);
    await press();
    turn.answer(line('bold opening'), plays('e5'));
    await said('bold opening');
    expect(heard()).toEqual([]);
    expect(await written()).toEqual(['bold opening']);
    const pending = await waitFor(() => pushed.find((s) => s.pendingAiMove?.san === 'e5'));
    await ackReveal(CHAR, pending.pendingAiMove!.uci);

    // The next move is a new one.
    await playerMove(CHAR, 'd2d4');
    (await ask(2)).answer(line('greedy'), plays('exd4'));
    await said('greedy');
    expect(heard()).toEqual(['greedy']);
  });

  it('also when that turn had to be tried again after the press', async () => {
    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const turn = await ask(1);
    await press();
    turn.fail(new Error('Connection error.'));
    (await ask(2)).answer(line('bold opening'), plays('e5'));
    await said('bold opening');
    expect(heard()).toEqual([]);
  });

  it('also when the move waited behind something she was saying', async () => {
    await startChess(CHAR, { playerColor: 'w' });
    talks('ready?');
    const reply = await ask(1);
    await playerMove(CHAR, 'e2e4');
    await press();
    reply.answer(line('always'));
    (await ask(2)).answer(line('bold opening'), plays('e5'));
    await said('bold opening');
    expect(sent.map((l) => l.text)).toEqual(['always', 'bold opening']);
    expect(heard()).toEqual([]);
  });

  it('a remark into the quiet: the one under way is not played, the next one is', async () => {
    CHESS_TIMING.idleMinMs = 40;
    CHESS_TIMING.idleMaxMs = 40;
    await startChess(CHAR, { playerColor: 'w' });
    const first = await ask(1);
    await press();
    first.answer(line('hmm, your king looks lonely'));
    (await ask(2)).answer(line('take your time'));
    await said('take your time');
    expect(sent.map((l) => l.text)).toEqual(['hmm, your king looks lonely', 'take your time']);
    expect(heard()).toEqual(['take your time']);
  });

  it('her words on the end of the game: not from before the press, played after it', async () => {
    for (const late of [false, true]) {
      asks.length = 0;
      sent.length = 0;
      await startChess(CHAR, { playerColor: 'w' });
      if (late) await press();
      await resign(CHAR);
      const turn = await ask(1);
      if (!late) await press();
      turn.answer(line('good game'));
      await said('good game');
      expect(heard()).toEqual(late ? ['good game'] : []);
      await endChess(CHAR);
    }
  });

  it('the next line of the player is answered, also together with one from before', async () => {
    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const turn = await ask(1);
    talks('are you any good');
    await press();
    talks('your turn, marv');
    await wait();
    turn.answer(line('bold opening'), plays('e5'));
    (await ask(2)).answer(line('patience'));
    await said('patience');
    expect(heard()).toEqual(['patience']);
  });

  it('a draw offered before the press is answered in writing only', async () => {
    await startChess(CHAR, { playerColor: 'w' });
    await playerMove(CHAR, 'e2e4');
    const turn = await ask(1);
    await offerDraw(CHAR);
    await press();
    turn.answer(plays('e5'));
    (await ask(2)).answer(line('no chance'));
    await said('no chance');
    expect(heard()).toEqual([]);
  });
});
