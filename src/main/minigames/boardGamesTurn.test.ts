/**
 * What both board games (Four in a Row, Fleet Battle) promise around a
 * character turn (T829), each game run through its real service, queue, runner
 * and chat store with only the provider scripted:
 *
 *   - the turn passes the moment her move lands; a comment on it is written
 *     after and never holds the player's next move;
 *   - a comment is said only while the board it was written for stands;
 *   - "couldn't move" with a Try again comes within a minute on cloud, and a
 *     local model is waited for only as long as it keeps writing;
 *   - on Sei cloud every turn asks the persona gate (a rematch, a Try again,
 *     and a player who moved from an own key to Sei mid-game);
 *   - who won, and how, is on the game's memory row, and the model reads it;
 *   - what an answer rests on (`facts`) never reaches the player, the voice, the
 *     chat file or analytics, however the model wrote the call; an answer with
 *     no line in it is asked for once more, then the game goes on without one;
 *   - two starts at once make one game; a finished game reports not_covered;
 *   - every line of hers says when what it answers happened, so the interrupt
 *     button on a call also quiets one that was under way (T888).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';
import { chatRowHidden, type ChatMessage, type SpokenLineContext } from '../../shared/ipc';
import type { BATTLESHIPGameState, BATTLESHIPPlacement } from '../../shared/battleshipIpc';
import type { LlmCallParams, LlmProvider, LlmResult } from '../llm/types';

const { getCharacterSpy, captureSpy, errorSpy, popupSpy } = vi.hoisted(() => ({
  getCharacterSpy: vi.fn(),
  captureSpy: vi.fn(),
  errorSpy: vi.fn(),
  popupSpy: vi.fn(),
}));
vi.mock('../characterStore', () => ({ getCharacter: getCharacterSpy }));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../chat/usageLimit', () => ({ raiseUsageLimitPopup: popupSpy }));
vi.mock('../analytics', () => ({
  capture: captureSpy,
  captureSurfaceError: errorSpy,
  surfaceErrorClass: () => 'unknown',
}));
vi.mock('../chat/continuity', async (orig) => ({
  ...(await orig<typeof import('../chat/continuity')>()),
  foldIfDue: vi.fn(async () => {}),
}));

import * as c4 from '../connect4/connect4Service';
import * as bs from '../battleship/battleshipService';
import * as chatStore from '../chat/chatStore';
import { toMessages } from '../chat/transcript';
import { REFUSED_RETRY_NOTE, _resetRefusedTalkForTests } from '../llm/refusedTurn';
import {
  __setPersonaModerationDepsForTest,
  setPersonaBlockedHandler,
} from '../cloud/personaModeration';

const CHAR = '66666666-6666-4666-8666-666666666666';

type Reply = { content: Array<Record<string, unknown>>; stopReason?: string };
let backend: LlmProvider['backend'];
let kind: LlmProvider['kind'];
let model: string;
let toolsRefused: boolean;
let calls: LlmCallParams[];
let reply: (p: LlmCallParams) => Promise<Reply> | Reply;
let chatPushed: ChatMessage[];
/** Her lines with what the app is told about each for the call. */
let sent: Array<{ text: string; causedAt?: number }>;
const pushChatMessage = (_id: string, m: ChatMessage, speech?: SpokenLineContext): void => {
  chatPushed.push(m);
  if (m.role === 'companion') sent.push({ text: m.text, causedAt: speech?.causedAt });
};
let seq = 0;

const tool = (name: string, input: unknown) => ({ type: 'tool_use', id: `tu_${++seq}`, name, input });
const said = (t: string) => ({ type: 'text', text: t, citations: null });
/** Her line after placing (sayOpening): a call of its own, kept out of `calls` so the scripts count turns. */
const isOpening = (p: LlmCallParams): boolean =>
  JSON.stringify(p.messages[p.messages.length - 1]).includes('one short line to them before the first shot');
let openings: LlmCallParams[];
let openingReply: () => Promise<Reply> | Reply;
const provider = {
  get kind() { return kind; },
  get backend() { return backend; },
  get model() { return model; },
  toolsRefused: () => toolsRefused,
  vision: 'no',
  streaming: false,
  async call(p: LlmCallParams) {
    calls.push({ ...JSON.parse(JSON.stringify({ ...p, signal: undefined })), signal: p.signal, onProgress: p.onProgress });
    if (isOpening(p)) openings.push(calls.pop()!);
    const r = await (isOpening(p) ? openingReply() : reply(p));
    return { content: r.content, toolUses: [], text: '', usage: {}, stopReason: r.stopReason ?? 'end_turn' } as unknown as LlmResult;
  },
} as unknown as LlmProvider;

const isComment = (p: LlmCallParams): boolean =>
  JSON.stringify(p.messages[p.messages.length - 1]).includes('a moment you can say one short line');
const lines = (): string[] => chatPushed.filter((m) => m.role === 'companion').map((m) => m.text);
const events = (name: string): Array<Record<string, unknown>> =>
  captureSpy.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Record<string, unknown>);

async function waitFor(fn: () => unknown, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

function deferred(): { promise: Promise<Reply>; resolve: (r: Reply) => void } {
  let resolve!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => (resolve = r));
  return { promise, resolve };
}

const AI_FLEET = {
  ships: ['carrier', 'battleship', 'cruiser', 'submarine', 'destroyer'].map((ship, i) => ({
    ship, line: `row ${'ACEGI'[i]}`, cells: Array.from({ length: [5, 4, 3, 3, 2][i] }, (_, c) => `${'ACEGI'[i]}${c + 1}`),
  })),
};
const PLAYER_FLEET: BATTLESHIPPlacement[] = (['carrier', 'battleship', 'cruiser', 'submarine', 'destroyer'] as const).map(
  (name, i) => ({ name, row: 0, col: 9 - 2 * i, horizontal: false }),
);

/** The two games behind one face (Fleet Battle under both of its rules); `moment` plays up to a move worth a comment. */
interface Game {
  name: string;
  surface: string;
  hooks: (h: { provider?: LlmProvider; sleep?: (ms: number) => Promise<void> }) => void;
  init: () => void;
  reset: () => void;
  start: () => Promise<unknown>;
  /** To the character's first ordinary move being due. */
  open: () => Promise<void>;
  rematch: () => Promise<unknown>;
  retry: () => Promise<unknown>;
  end: () => Promise<unknown>;
  resign: () => Promise<unknown>;
  chat: (t: string, voiceCall?: boolean, typed?: boolean) => Promise<unknown>;
  state: () => { aiTurnFailed?: unknown; aiThinking: boolean; status: string; gameId: string } | null;
  mine: () => boolean;
  /** The player's i-th move. */
  move: (i: number) => Promise<{ ok: boolean }>;
  /** The character's i-th move. */
  play: (i: number) => Record<string, unknown>;
  /** Player moves until the character's move that gets a comment. */
  moment: number;
}

/** Where a player's turn fires at nothing: row J from the right. */
const openWater = (s: BATTLESHIPGameState): Array<{ row: number; col: number }> =>
  s.aiVisibleGrid.cells[9].map((c, col) => ({ c, col })).filter((x) => x.c === 'empty').slice(-s.shotsThisTurn).reverse().map(({ col }) => ({ row: 9, col }));

const fleet = (name: string, shotsPerTurn: number): Game => ({
  name,
  surface: 'battleship',
  hooks: (h) => bs.__setBattleshipTestHooks({ ...h, shotsPerTurn }),
  init: () =>
    // The board shows every shot at once here (battleshipService.test.ts holds lines back for it).
    bs.initBATTLESHIPService({ pushState: (g) => bs.boardShown(CHAR, g.gameId, g.history.length), pushChatMessage, isSummoned: () => false }),
  reset: bs.__resetBattleshipForTests,
  start: () => bs.startBATTLESHIP(CHAR),
  open: async () => {
    await bs.startBATTLESHIP(CHAR);
    await bs.placeFleet(CHAR, PLAYER_FLEET);
    await waitFor(() => bs.getBATTLESHIPState(CHAR)?.status === 'active');
  },
  rematch: () => bs.rematch(CHAR),
  retry: () => bs.retryAiTurn(CHAR),
  end: () => bs.endBATTLESHIP(CHAR),
  resign: () => bs.resign(CHAR),
  chat: (text, voiceCall, typed) => bs.handlePlayerChat({ characterId: CHAR, text, voiceCall, typed }),
  state: () => bs.getBATTLESHIPState(CHAR),
  mine: () => {
    const s = bs.getBATTLESHIPState(CHAR);
    return s?.status === 'active' && s.turn === 'player' && !s.aiThinking;
  },
  move: () => bs.playerMove(CHAR, openWater(bs.getBATTLESHIPState(CHAR)!)),
  play: (i) =>
    tool('fire', shotsPerTurn === 1 ? { cell: ['A2', 'B2', 'J1', 'J3'][i] } : { cells: ['A2 J1 J3', 'B2 H1 H3', 'F1 F3 F5'][i].split(' ') }),
  moment: 2,
});

const GAMES: Game[] = [
  {
    name: 'Four in a Row',
    surface: 'connect4',
    hooks: c4.__setConnect4TestHooks,
    init: () =>
      c4.initCONNECT4Service({ pushState: () => {}, pushChatMessage, isSummoned: () => false }),
    reset: c4.__resetConnect4ForTests,
    start: () => c4.startCONNECT4(CHAR, { playerColor: 'r' }),
    open: async () => void (await c4.startCONNECT4(CHAR, { playerColor: 'r' })),
    rematch: () => c4.rematch(CHAR),
    retry: () => c4.retryAiTurn(CHAR),
    end: () => c4.endCONNECT4(CHAR),
    resign: () => c4.resign(CHAR),
    chat: (text, voiceCall, typed) => c4.handlePlayerChat({ characterId: CHAR, text, voiceCall, typed }),
    state: () => c4.getCONNECT4State(CHAR),
    mine: () => {
      const s = c4.getCONNECT4State(CHAR);
      return !!s && s.turn === s.playerColor && !s.aiThinking;
    },
    move: (i) => c4.playerMove(CHAR, [0, 1, 2, 6][i]),
    play: () => tool('play', { column: 7 }),
    moment: 3,
  },
  fleet('Fleet Battle', 1),
  fleet('Fleet Battle, three shots a turn', 3),
];

const gameOf = (p: LlmCallParams): boolean =>
  JSON.stringify(p.tools ?? []).includes('place_fleet') && bs.getBATTLESHIPState(CHAR)?.status === 'preparing';

/** The character plays its scripted moves; `comment` answers the comment call. */
function script(g: Game, comment: () => Promise<Reply> | Reply = () => ({ content: [said('Look at that')] })): void {
  let n = 0;
  reply = (p) => {
    if (isComment(p)) return comment();
    if (gameOf(p)) return { content: [tool('place_fleet', AI_FLEET)] };
    return { content: [g.play(n++)] };
  };
}

/** Play until the character's move that is worth a comment has landed. */
async function playToMoment(g: Game): Promise<void> {
  await g.open();
  for (let i = 0; i < g.moment; i++) {
    await waitFor(g.mine);
    expect((await g.move(i)).ok).toBe(true);
  }
  await waitFor(() => calls.some(isComment));
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-bg-'));
  _setUserDataOverride(dir);
  backend = 'local';
  kind = 'anthropic';
  model = 'test-model';
  toolsRefused = false;
  calls = [];
  openings = [];
  openingReply = () => ({ content: [tool('answer', { facts: 'none', line: '' })] });
  chatPushed = [];
  sent = [];
  captureSpy.mockReset();
  errorSpy.mockReset();
  _resetRefusedTalkForTests();
  popupSpy.mockReset();
  popupSpy.mockImplementation(async () => null);
  getCharacterSpy.mockImplementation(async () => ({
    id: CHAR, name: 'Sui', persona: { source: 'teasing', expanded: 'PERSONA' }, metadata: {},
  }));
});
afterEach(async () => {
  vi.useRealTimers();
  setPersonaBlockedHandler(null);
  for (const g of GAMES) {
    await g.end();
    g.reset();
    g.hooks({});
  }
  await drainScopedWrites();
  __setPersonaModerationDepsForTest(null);
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
});

describe.each(GAMES)('$name: the player never waits for a comment', (g) => {
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });

  it('the turn is the player\'s while the comment is still being written, and it is said if the board stands', async () => {
    const line = deferred();
    script(g, () => line.promise);
    await playToMoment(g);
    await waitFor(g.mine, 500); // the comment has not come back
    expect(lines()).toEqual([]);
    line.resolve({ content: [said('Look at that')] });
    await waitFor(() => lines().length === 1);
    expect(lines()).toEqual(['Look at that']);
  });

  it('a move made before the comment arrives is taken at once, answered, and the late comment is never said', async () => {
    const line = deferred();
    let n = 0;
    script(g, () => (n++ === 0 ? line.promise : { content: [said('And now this')] }));
    await playToMoment(g);
    await waitFor(g.mine, 500);
    expect((await g.move(g.moment)).ok).toBe(true);
    await waitFor(() => calls.filter((c) => !isComment(c)).length > g.moment, 1000); // her next turn is running
    expect(calls.find(isComment)!.signal!.aborted).toBe(true); // and the call is not left running
    line.resolve({ content: [said('Look at that')] });
    await waitFor(g.mine);
    await settle();
    expect(lines()).not.toContain('Look at that');
  });

  it('a line from the player drops it too: she answers them instead', async () => {
    const line = deferred();
    script(g, () => line.promise);
    await playToMoment(g);
    await waitFor(g.mine, 500);
    const scripted = reply;
    reply = (p) => (isComment(p) ? scripted(p) : { content: [said('Haha, yes')] });
    await g.chat('nice one');
    line.resolve({ content: [said('Look at that')] });
    await waitFor(() => lines().length > 0);
    await settle();
    expect(lines()).toEqual(['Haha, yes']);
  });

  it('a comment that fails costs only the line', async () => {
    script(g, () => {
      throw Object.assign(new Error('500'), { status: 500 });
    });
    await playToMoment(g);
    await waitFor(g.mine);
    await settle();
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
    expect(lines()).toEqual([]);
  });
});

describe.each(GAMES)('$name: how long "is thinking" can last', (g) => {
  const T0 = 1_800_000_000_000;
  beforeEach(() => {
    g.init();
    g.hooks({ provider });
  });
  /** Real I/O settles on immediates while only timers and the clock are faked. */
  const flush = async (n = 40): Promise<void> => {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
  };
  const advance = async (ms: number, step = 1000): Promise<void> => {
    for (let t = 0; t < ms; t += step) {
      vi.advanceTimersByTime(step);
      await flush(3);
    }
  };
  /** Her first move is due; the calls it makes from here never answer. */
  async function stuck(): Promise<void> {
    script(g);
    await g.open();
    await waitFor(g.mine);
    reply = () => new Promise<Reply>(() => {});
    calls = [];
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await g.move(0);
    for (let i = 0; i < 200 && !calls.length; i++) await flush(5);
    expect(calls.length).toBe(1);
  }
  const thinkingS = async (limitS: number): Promise<number> => {
    for (let s = 1; s <= limitS; s++) {
      await advance(1000);
      if (g.state()!.aiTurnFailed) return s;
    }
    throw new Error(`still thinking after ${limitS}s`);
  };

  it.each([['Sei cloud', 'cloud-proxy'], ['an own key', 'local']])('%s: Try again within a minute', async (_n, b) => {
    __setPersonaModerationDepsForTest({ backendKind: async () => 'local' });
    backend = b as LlmProvider['backend'];
    await stuck();
    expect(await thinkingS(300)).toBeLessThanOrEqual(60);
    expect(g.state()!.aiTurnFailed).toMatchObject({ reason: 'timeout' });
  });

  it('errors that come back slowly share the same minute', async () => {
    await stuck();
    reply = () => new Promise<Reply>((_, no) => setTimeout(() => no(Object.assign(new Error('502'), { status: 502 })), 19_000));
    expect(await thinkingS(300)).toBeLessThanOrEqual(60);
  });

  it('a local model that writes nothing is given up on; one that keeps writing is waited for', async () => {
    kind = 'ollama';
    script(g);
    await g.open();
    await waitFor(g.mine);
    await g.move(0);
    await waitFor(g.mine);
    reply = () => new Promise<Reply>(() => {});
    calls = [];
    vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await g.move(1);
    for (let i = 0; i < 200 && !calls.length; i++) await flush(5);
    // Silent while it reads the prompt, then writing: past two minutes, still thinking.
    await advance(100_000);
    for (let s = 0; s < 50; s += 10) {
      await advance(10_000);
      calls[0].onProgress!();
    }
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
    // Then silent: until its limit, and no second try on a model that went quiet.
    const s = await thinkingS(300);
    expect(s).toBeLessThanOrEqual(121);
    expect(calls).toHaveLength(1);
  });
});

describe.each(GAMES)('$name: the persona gate on Sei cloud', (g) => {
  let asked: number;
  let blocked: string[];
  beforeEach(() => {
    asked = 0;
    blocked = [];
    g.init();
    g.hooks({ provider, sleep: async () => {} });
    __setPersonaModerationDepsForTest({
      backendKind: async () => backend,
      getJwt: async () => 'jwt',
      getCharacter: async () => ({ id: CHAR, name: 'Sui', persona: { source: 'x', expanded: 'x' } }) as never,
      storePath: async () => path.join(dir, 'verdicts.json'),
      writeFile: async () => {},
      track: () => {},
      fetchCloudRow: async () => null,
      currentUserId: async () => null,
      fetchImpl: (async () => {
        asked++;
        return new Response(JSON.stringify({ flagged: true, reason_code: 'nsfw', reason: 'r', categories: [] }), { status: 200 });
      }) as never,
    });
    // What ipc.ts does with a refusal: popup, and every live game of hers ends.
    setPersonaBlockedHandler((ev) => {
      blocked.push(ev.surface);
      void g.end();
    });
  });

  it('own key at the start, Sei mid-game: her next turn is refused before any call, once, and the game ends', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    await g.move(0);
    await waitFor(g.mine);
    expect(asked).toBe(0); // an own key is never asked about
    calls = [];
    backend = 'cloud-proxy';
    await g.move(1);
    await waitFor(() => blocked.length > 0);
    await settle();
    expect(blocked).toEqual(['minigame']);
    expect(calls).toHaveLength(0);
    expect(g.state()?.status ?? 'ended').toBe('ended');
  });

  it('Try again after the switch is refused the same way', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    reply = () => ({ content: [said('hm')] });
    await g.move(0);
    await waitFor(() => g.state()!.aiTurnFailed);
    calls = [];
    backend = 'cloud-proxy';
    await g.retry();
    await waitFor(() => blocked.length > 0);
    await settle();
    expect(calls).toHaveLength(0);
    expect(blocked).toEqual(['minigame']);
  });

  it('a chat reply after the switch is refused too', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    calls = [];
    backend = 'cloud-proxy';
    await g.chat('hey');
    await waitFor(() => blocked.length > 0);
    await settle();
    expect(calls).toHaveLength(0);
  });
});

describe('ipc: a board game call that can lead to a turn asks the persona gate first', () => {
  const src = readFileSync(path.resolve(__dirname, '../ipc.ts'), 'utf-8');
  it.each([
    ['chess.start'], ['chess.rematch'],
    ['CONNECT4.start'], ['CONNECT4.rematch'], ['CONNECT4.retry'],
    ['BATTLESHIP.start'], ['BATTLESHIP.rematch'], ['BATTLESHIP.retry'],
  ])('%s', (channel) => {
    const from = src.indexOf(`IpcChannel.${channel},`);
    expect(from).toBeGreaterThan(0);
    const body = src.slice(from, src.indexOf('ipcMain.handle(', from));
    const gate = body.search(/if \(!\(await personaCloudAllowed\([\w.]+, 'minigame'\)\)\) throw personaFlaggedError\(\);/);
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(body.indexOf('await import('));
  });
});

describe.each(GAMES)('$name: what a finished game leaves behind', (g) => {
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });
  const playRow = async (): Promise<ChatMessage> => {
    await waitFor(() => chatPushed.some((m) => m.event?.kind === 'play'));
    await drainScopedWrites();
    return (await chatStore.readAll(CHAR)).find((m) => m.event?.kind === 'play')!;
  };

  it('who won and how is on the saved row, hidden from the visible sentence, and read by the model', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    await g.move(0);
    await waitFor(g.mine);
    await g.resign();
    const row = await playRow();
    expect(row.event).toMatchObject({ result: 'Player gave up, so Sui won.' });
    expect(row.text).not.toMatch(/won|gave up/);
    expect(JSON.stringify(toMessages([row]))).toContain('How it ended: Player gave up, so Sui won.');
  });

  it('a game left early says nobody won', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    await g.move(0);
    await waitFor(g.mine);
    await g.end();
    expect((await playRow()).event).toMatchObject({ result: 'Nobody won; the game was left before it was finished.' });
  });

  it('left before both sides have made a move: no row and nothing to remember, whatever was said', async () => {
    openingReply = () => ({ content: [tool('answer', { facts: 'none', line: 'ready when you are' })] });
    script(g);
    await g.open();
    await waitFor(g.mine);
    reply = () => answer('none', 'hi');
    await g.chat('hello');
    await g.end();
    await settle();
    await drainScopedWrites();
    expect(lines()).toContain('hi');
    expect((await chatStore.readAll(CHAR)).filter((m) => m.event)).toEqual([]);
    expect(events(`${g.surface}_game_ended`)).toHaveLength(1);

    // Her answer to the first move is still out.
    script(g);
    await g.open();
    await waitFor(g.mine);
    reply = () => new Promise(() => {});
    await g.move(0);
    await g.end();
    await settle();
    await drainScopedWrites();
    expect((await chatStore.readAll(CHAR)).filter((m) => m.event)).toEqual([]);
  });

  it('reports not_covered for the "next time" check, once, like chess', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    await g.move(0);
    await waitFor(g.mine);
    await g.resign();
    await waitFor(() => events('next_step_checked').length > 0);
    await settle();
    expect(events('next_step_checked')).toEqual([
      expect.objectContaining({ character_id: CHAR, surface: g.surface, outcome: 'not_covered', end_reason: 'resign' }),
    ]);
  });

  it('Rematch starts a new game after the app closed the last one itself', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    const first = g.state()!.gameId;
    await g.end();
    expect(((await g.rematch()) as { gameId: string }).gameId).not.toBe(first);
    await expect(g.rematch()).rejects.toThrow('no finished game'); // but never over a running one
  });

  it('two starts at once make one game', async () => {
    script(g);
    const [a, b] = (await Promise.all([g.start(), g.start()])) as Array<{ gameId: string }>;
    expect(b.gameId).toBe(a.gameId);
  });
});

/** Replies Haiku 5.5 really wrote, word for word, and the line in each. */
const WRITTEN: Array<[string, string]> = [
  ["answer(facts=\"My longest line is 3 stacked in column 3, which can still become four. I also have 2 across row 3 (columns 3 to 4) and two diagonals starting from column 3 row 2. Kai's longest line is 2, blocked.\", line=\"three stacked in column 3. one more and i win, so you better block it now\")", "three stacked in column 3. one more and i win, so you better block it now"],
  ["answer(facts=\"Kai's last shot was D1 on Sui's board: miss. Sui's last shot was a hit on H6, the carrier or cruiser, still floating\", line=\"that one missed, D1 is just water. my last one hit, so you've got a ship on H6 with the next cells G6, I6, H7 still open. your move\")", "that one missed, D1 is just water. my last one hit, so you've got a ship on H6 with the next cells G6, I6, H7 still open. your move"],
  ["answer(facts=\"My longest is 3 stacked in column 5, but it's blocked by Kai's piece on top so it can't become four. I also have 2 on a diagonal from column 4 row 4 to column 5 row 3, still open. Kai's longest is 3 on a diagonal from column 3 row 2 to column 5 row 4, open on column 6 only, and Kai has a winning space at column 6 row 5.\", line=\"Three stacked, Kai, but Kai's block on top killed it. Your three diagonal is open on column 6 though, and that is where you need to look right now\")", "Three stacked, Kai, but Kai's block on top killed it. Your three diagonal is open on column 6 though, and that is where you need to look right now"],
];
const answer = (facts: string, line: string): Reply => ({ content: [tool('answer', { facts, line })], stopReason: 'tool_use' });
const REFUSAL: Reply = { content: [said('We need to give the ships')], stopReason: 'refusal' };
const SECRET = 'carrier A1 to A5';

describe.each(GAMES)('$name: what an answer rests on stays with her', (g) => {
  /** Everything said, in one text, as the player reads it (the splitter takes full stops off). */
  const spoken = (): string => lines().join(' ');
  const plain = (t: string): string => t.replace(/[^a-z0-9]+/gi, ' ').trim();
  beforeEach(async () => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });
  async function ask(answers: Array<Reply | (() => Reply)>, voice = false, opened = (): void => {}): Promise<void> {
    script(g);
    await g.open();
    await waitFor(g.mine);
    opened();
    calls = [];
    let n = 0;
    reply = () => {
      const a = answers[Math.min(n++, answers.length - 1)];
      return typeof a === 'function' ? a() : a;
    };
    await g.chat('how is it going?', voice);
  }
  const stored = async (): Promise<string> => {
    await drainScopedWrites();
    return JSON.stringify(await chatStore.readAll(CHAR));
  };

  it('she answers with answer(), after a look at the table, in one call', async () => {
    await ask([answer(SECRET, 'pretty well for me')]);
    expect(lines()).toEqual(['pretty well for me']);
    expect(calls).toHaveLength(1);
    const [look, seen] = calls[0].messages.slice(-2) as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(look.role).toBe('assistant');
    expect(look.content[0]).toMatchObject({ type: 'tool_use', name: 'look_at_table', input: {} });
    expect(seen.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: look.content[0].id });
    expect(seen.content[0].content).toContain('What you see on the table');
    expect(String(look.content[0].id)).toMatch(/^[a-z0-9]{9}$/);
    expect(seen.content[1].text).toContain('Player just said to you: "how is it going?"');
    expect((calls[0].tools as Array<{ name: string }>).map((t) => t.name)).toEqual(expect.arrayContaining(['look_at_table', 'answer']));
    expect(await stored()).not.toContain(SECRET);
  });

  it.each(WRITTEN)('a call written as text (real reply %#): only the line, said and saved', async (text, line) => {
    await ask([{ content: [said(text)] }]);
    expect(plain(spoken())).toBe(plain(line));
    expect(calls).toHaveLength(1);
    for (const kept of [await stored(), JSON.stringify(chatPushed)]) {
      expect(kept).not.toContain('answer(');
      expect(kept).not.toContain('facts');
    }
  });

  it('on a voice call nothing is said before the line is known, and only the line is', async () => {
    let saidBefore = -1;
    await ask([
      { content: [said(`answer(facts="${SECRET}, no hits`)], stopReason: 'max_tokens' },
      () => {
        saidBefore = lines().length;
        return { content: [said(`answer(facts="${SECRET}", line="pretty well for me")`)] };
      },
    ], true);
    expect(saidBefore).toBe(0);
    const out = chatPushed.filter((m) => m.role === 'companion');
    expect(out.map((m) => [m.text, m.voice])).toEqual([['pretty well for me', true]]);
    expect(await stored()).not.toContain(SECRET);
  });

  it('a sentence with "answer(" in it is said as it stands', async () => {
    await ask([{ content: [said('you owe me an answer(and a rematch)')] }]);
    expect(lines()).toEqual(['you owe me an answer(and a rematch)']);
    expect(calls).toHaveLength(1);
  });

  it.each<[string, Reply]>([
    ['empty', { content: [] }],
    ['cut off inside facts', { content: [said(`answer(facts="${SECRET}`)], stopReason: 'max_tokens' }],
    ['a call without a line', { content: [tool('answer', { facts: SECRET })], stopReason: 'max_tokens' }],
  ])('%s: asked once more, and the second answer is said', async (_n, first) => {
    await ask([first, answer('none', 'pretty well for me')]);
    expect(lines()).toEqual(['pretty well for me']);
    expect(calls).toHaveLength(2);
    expect(calls[1].messages).toEqual(calls[0].messages); // the same question, nothing of the first try in it
    expect(await stored()).not.toContain(SECRET);
    // Counted, with nothing of what she wrote.
    await g.resign();
    const end = events(`${g.surface}_game_ended`)[0];
    expect(end).toMatchObject({ answers_asked_again: 1, answers_lost: 0 });
    expect(JSON.stringify(captureSpy.mock.calls)).not.toContain(SECRET);
  });

  it('refused: asked once more with the note chat uses, and the second answer is said', async () => {
    await ask([REFUSAL, answer('none', 'pretty well for me')]);
    expect(lines()).toEqual(['pretty well for me']);
    expect(calls).toHaveLength(2);
    const [first, second] = calls.map((c) => JSON.stringify(c.messages));
    expect(first).not.toContain(REFUSED_RETRY_NOTE);
    expect(second.split(REFUSED_RETRY_NOTE)).toHaveLength(2);
    expect(second).toContain('how is it going?');
    expect(second).toContain('What you see on the table');
    expect(second).not.toContain('We need to give the ships');
    await waitFor(() => errorSpy.mock.calls.length > 0);
    expect(errorSpy.mock.calls).toEqual([[g.surface, 'model_refusal', CHAR, expect.objectContaining({ refusal_retry: 'answered' })]]);
    await g.resign();
    expect(events(`${g.surface}_game_ended`)[0]).toMatchObject({ answers_asked_again: 1, answers_lost: 0, refused_calls: 1 });
  });

  it('empty, then refused: never a third request', async () => {
    await expect(ask([{ content: [] }, REFUSAL, answer('none', 'too late')])).rejects.toThrow('MODEL_REFUSED');
    expect(calls).toHaveLength(2);
    expect(lines()).toEqual([]);
    await g.resign();
    expect(events(`${g.surface}_game_ended`)[0]).toMatchObject({ answers_asked_again: 1, answers_lost: 1, refused_calls: 1 });
  });

  it('a line refused twice is not in the requests after it, her moves included; the chat keeps it', async () => {
    await expect(ask([REFUSAL])).rejects.toThrow('MODEL_REFUSED');
    script(g);
    calls = [];
    expect((await g.move(1)).ok).toBe(true);
    await waitFor(() => calls.length > 0);
    await waitFor(g.mine);
    expect(JSON.stringify(calls[0].messages)).not.toContain('how is it going?');
    expect(await stored()).toContain('how is it going?');
  });

  it('a line typed on a call stays in the chat, a spoken one does not (as in chat)', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    reply = () => answer('none', 'ok');
    await g.chat('I type this', true, true);
    await g.chat('I say this', true);
    await g.chat('no call here', false, true);
    await drainScopedWrites();
    const shown = (await chatStore.readAll(CHAR)).filter((m) => m.role === 'user' && !chatRowHidden(m)).map((m) => m.text);
    expect(shown).toEqual(['I type this', 'no call here']);
  });

  it('refused twice: the send fails the way a refused chat turn does, and the game goes on', async () => {
    await expect(ask([REFUSAL])).rejects.toMatchObject({ message: 'MODEL_REFUSED', refused: true });
    expect(calls).toHaveLength(2);
    expect(lines()).toEqual([]);
    script(g);
    expect((await g.move(1)).ok).toBe(true);
    await waitFor(g.mine);
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
    await g.resign();
    expect(events(`${g.surface}_game_ended`)[0]).toMatchObject({ answers_asked_again: 1, answers_lost: 1 });
  });

  it.each<[string, Reply]>([
    ['empty', { content: [] }],
    ['a note without a line', { content: [said(`facts: ${SECRET}`)] }],
  ])('%s twice: the "…" the chat leaves for an empty answer, and nothing of the note', async (_n, first) => {
    await ask([first]);
    expect(calls).toHaveLength(2);
    expect(lines()).toEqual(['…']);
    expect(await stored()).not.toContain(SECRET);
    await settle();
    expect(errorSpy.mock.calls.map((c) => c[1])).not.toContain('chat_turn_unknown');
    await g.resign();
    expect(events(`${g.surface}_game_ended`)[0]).toMatchObject({ answers_lost: 1, chat_replies: 0 });
  });

  it('on a call she stays quiet both times, as in chat', async () => {
    await ask([REFUSAL], true);
    expect(lines()).toEqual([]);
    reply = () => ({ content: [] });
    await g.chat('hello?', true);
    expect(lines()).toEqual([]);
  });

  it('the two arguments as labels: only the line is said and saved', async () => {
    await ask([{ content: [said(`facts: ${SECRET}. line: you wish`)] }]);
    expect(lines()).toEqual(['you wish']);
    expect(calls).toHaveLength(1);
    expect(await stored()).not.toContain(SECRET);
  });

  it('an empty line is her choice to stay quiet: not asked again', async () => {
    await ask([answer('none', '')]);
    expect(calls).toHaveLength(1);
    expect(lines()).toEqual([]);
  });

  it('what she notes down in a reply is kept once, and does not cost the line', async () => {
    await ask([{ content: [tool('remember', { text: 'They like the middle.' }), tool('answer', { facts: SECRET, line: 'noted' })] }]);
    expect(lines()).toEqual(['noted']);
    expect(calls).toHaveLength(1);
  });

  it.each<[string, () => Reply, string[]]>([
    ['answer()', () => answer(SECRET, 'Look at that'), ['Look at that']],
    ['answer() written as text', () => ({ content: [said(`answer(facts="${SECRET}", line="Look at that")`)] }), ['Look at that']],
    ['answer() written without its names', () => ({ content: [said(`answer("${SECRET}", "Look at that")`)] }), ['Look at that']],
    ['a plain sentence', () => ({ content: [said('Look at that')] }), ['Look at that']],
  ])('a comment after her move, given as %s: only the line', async (_n, comment, want) => {
    script(g, comment);
    await playToMoment(g);
    await waitFor(() => lines().length > 0);
    await settle();
    expect(lines()).toEqual(want);
    expect(calls.filter(isComment)).toHaveLength(1);
    expect(await stored()).not.toContain(SECRET);
  });

  it('a refused comment is asked for once more, then dropped', async () => {
    let n = 0;
    script(g, () => (n++ === 0 ? REFUSAL : answer('none', 'Look at that')));
    await playToMoment(g);
    await waitFor(() => lines().length > 0);
    expect(lines()).toEqual(['Look at that']);
    expect(calls.filter(isComment)).toHaveLength(2);
  });
  it('a comment refused twice leaves no line, and the turn is the player\'s', async () => {
    script(g, () => REFUSAL);
    await playToMoment(g);
    await waitFor(() => calls.filter(isComment).length === 2);
    await settle();
    expect(lines()).toEqual([]);
    expect(g.mine()).toBe(true);
  });

  it('a refused goodbye line is asked for once more', async () => {
    script(g);
    await g.open();
    await waitFor(g.mine);
    calls = [];
    let n = 0;
    reply = () => (n++ === 0 ? REFUSAL : { content: [said('good game')] });
    await g.resign();
    await waitFor(() => lines().length > 0);
    expect(lines()).toEqual(['good game']);
    expect(calls).toHaveLength(2);
  });

  it.each<[string, () => Reply]>([
    ['called', () => answer(SECRET, 'psst')],
    ['written as text', () => ({ content: [said(`answer(facts="${SECRET}", line="psst")`)] })],
  ])('an answer() on a move turn (%s) says nothing, logs nothing and does not stop the move', async (_n, first) => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    script(g);
    await g.open();
    await waitFor(g.mine);
    let n = 0;
    reply = () => (n++ === 0 ? first() : { content: [g.play(0)] });
    calls = [];
    await g.move(0);
    await waitFor(() => calls.length === 2);
    await waitFor(g.mine);
    await settle();
    expect(lines()).toEqual([]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    logged.mockRestore();
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
  });

  it('a model without tools is asked the way before T829: a note, and plain text back', async () => {
    kind = 'ollama';
    await ask([{ content: [said('pretty well for me')] }], false, () => { toolsRefused = true; });
    expect(lines()).toEqual(['pretty well for me']);
    const sent = JSON.stringify([calls[0].system, calls[0].messages, calls[0].tools]);
    expect(sent).not.toMatch(/look_at_table|answer\(\)|"name":"answer"/);
    expect(sent).toContain('What you see on the table');
    expect(sent).toContain('Everything you write now is said out loud');
  });

  it('a local model that turns tools down on this very call is asked again that way', async () => {
    kind = 'ollama';
    await ask([
      () => {
        toolsRefused = true; // what the adapter learns from the 400
        return { content: [said('I would call look_at_table() first')] };
      },
      { content: [said('pretty well for me')] },
    ]);
    expect(lines()).toEqual(['pretty well for me']);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1])).not.toContain('look_at_table');
  });

  it('a Mistral model has answer() but gets the table as a note (no user text after a tool result there)', async () => {
    kind = 'mistral';
    model = 'mistral-large-latest';
    await ask([answer(SECRET, 'pretty well for me')]);
    expect(lines()).toEqual(['pretty well for me']);
    expect(JSON.stringify(calls[0].messages)).not.toContain('look_at_table');
    expect(JSON.stringify(calls[0].messages)).toContain('What you see on the table');
    expect(JSON.stringify(calls[0].tools)).toContain('"answer"');
  });
});

describe.each(GAMES)('$name: a model without tools (own key)', (g) => {
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
    kind = 'ollama';
  });

  it('stops at once and says why; another model picked and the panel opened again, she plays on', async () => {
    toolsRefused = true;
    script(g);
    await g.start();
    if (g.surface === 'connect4') await g.move(0);
    await waitFor(() => g.state()!.aiTurnFailed);
    expect(calls).toEqual([]);
    expect(g.state()!.aiTurnFailed).toEqual({ reason: 'no_tools', attempts: 1 });
    await waitFor(() => events(`${g.surface}_turn_failed`).length > 0);
    expect(events(`${g.surface}_turn_failed`)).toEqual([expect.objectContaining({ reason: 'no_tools', attempts: 1, error_class: 'tools_unsupported' })]);

    // Looking again with the same model asks nothing and stays as it is.
    g.state();
    await settle();
    expect(calls).toEqual([]);
    expect(g.state()!.aiTurnFailed).toMatchObject({ reason: 'no_tools' });
    expect(events(`${g.surface}_turn_failed`)).toHaveLength(1);

    toolsRefused = false;
    g.state();
    await waitFor(() => calls.length > 0 && !g.state()!.aiThinking);
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
    expect(events(`${g.surface}_turn_retry`)).toEqual([]);
  });

  it('found out on the call itself: one call, and the same end', async () => {
    script(g);
    const play = reply;
    reply = (p) => {
      if (!p.needsTools) return play(p);
      toolsRefused = true;
      throw new Error('ollama test-model does not support tools');
    };
    await g.start();
    if (g.surface === 'connect4') await g.move(0);
    await waitFor(() => g.state()!.aiTurnFailed);
    await settle();
    expect(calls).toHaveLength(1);
    expect(g.state()!.aiTurnFailed).toEqual({ reason: 'no_tools', attempts: 1 });
  });
});

describe.each(GAMES)('$name: what is sent again is read from the cache', (g) => {
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });
  type Block = { type: string; text?: string; cache_control?: unknown };
  const blocks = (m: { content: unknown }): Block[] =>
    typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as Block[]);
  const text = (m: { role: string; content: unknown }): string => blocks(m).map((b) => b.text ?? JSON.stringify(b)).join('');
  /** The messages up to and with the marked block, as the cache compares them. */
  const cached = (p: LlmCallParams): string[] => {
    const all = p.messages.flatMap((m) => blocks(m).map((b) => ({ role: m.role, b })));
    const at = all.map(({ b }) => !!b.cache_control).lastIndexOf(true);
    expect(all.filter(({ b }) => b.cache_control)).toHaveLength(1);
    return all.slice(0, at + 1).map(({ role, b }) => JSON.stringify({ role, ...b, cache_control: undefined }));
  };
  const moveCalls = (): LlmCallParams[] => calls.filter((p) => !isComment(p) && !JSON.stringify(p.messages).includes('Place your fleet now'));
  async function quietMoves(): Promise<LlmCallParams[]> {
    script(g, () => answer('none', ''));
    await g.open();
    for (let i = 0; i < 3; i++) {
      await waitFor(g.mine);
      await g.move(i);
    }
    await waitFor(g.mine);
    return moveCalls();
  }

  it('through a stretch where she says nothing, each move starts with what the last one marked', async () => {
    const turns = await quietMoves();
    expect(turns).toHaveLength(3);
    for (let i = 1; i < turns.length; i++) {
      const before = cached(turns[i - 1]);
      const now = cached(turns[i]);
      expect(now.slice(0, before.length)).toEqual(before);
      expect(now.length).toBeGreaterThan(before.length);
      // Every move so far is in it; the table and what the turn asks for never are.
      expect(now.join('')).not.toContain('What you see on the table');
    }
  });

  it('she reads the same words as from one text', async () => {
    const dice = vi.spyOn(Math, 'random').mockReturnValue(0.5); // the area her first shot leans toward
    const own = await quietMoves();
    kind = 'openai';
    calls = [];
    await g.end();
    await settle();
    await drainScopedWrites();
    await chatStore.clear(CHAR);
    const other = await quietMoves();
    dice.mockRestore();
    const read = (p: LlmCallParams): string[] =>
      p.messages.map((m) => `${m.role}: ${text(m)}`.replace(/\[\d\d [A-Z][a-z]{2} \d\d:\d\d\]/g, '[time]'));
    expect(own.map(read)).toEqual(other.map(read));
    expect(other.every((p) => p.messages.every((m) => blocks(m).filter((b) => b.type === 'text').length <= 1))).toBe(true);
  });
});

describe('the result in words', () => {
  const names = { player: 'Mika', me: 'Sui' };
  it('Four in a Row', () => {
    const s = { names, playerColor: 'r' as const };
    expect(c4.resultText(s, { winner: 'r', reason: 'win' } as never)).toBe('Mika won against Sui with four in a row.');
    expect(c4.resultText(s, { winner: 'y', reason: 'win' } as never)).toBe('Sui won against Mika with four in a row.');
    expect(c4.resultText(s, { winner: null, reason: 'draw' } as never)).toMatch(/^It was a draw/);
  });
  it('Fleet Battle counts the winner\'s own ships left', () => {
    const grid = (sunk: number) => ({ ships: Array.from({ length: 5 }, (_, i) => ({ sunk: i < sunk })) });
    const s = { names, aiGrid: grid(2), playerGrid: grid(5) } as never;
    expect(bs.resultText(s, { winner: 'ai', reason: 'fleet_sunk' } as never)).toBe(
      "Sui won by sinking all five of Mika's ships, with 3 of Sui's own still afloat.",
    );
  });
});

describe.each(GAMES)('$name: a refused turn (T829)', (g) => {
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });
  const WORKING = 'Let me work through every line on the board';
  const moveTool = g.surface === 'connect4' ? 'play' : 'fire';
  const toolNames = (p: LlmCallParams): string[] =>
    p.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []) as Array<{ type: string; name?: string }>)
      .filter((b) => b.type === 'tool_use').map((b) => b.name!);

  async function turn(replies: Reply[]): Promise<void> {
    script(g);
    await g.open();
    await waitFor(g.mine);
    let n = 0;
    reply = () => replies[Math.min(n++, replies.length - 1)];
    calls = [];
    await g.move(0);
    await waitFor(() => calls.length >= replies.length);
    await waitFor(g.mine);
  }

  it('is asked again as it was, without what she wrote, and the call is the move', async () => {
    await turn([{ content: [said(WORKING)], stopReason: 'refusal' }, { content: [g.play(0)] }]);
    expect(calls).toHaveLength(2);
    expect(calls[1].messages).toEqual(calls[0].messages);
    expect(calls[0].toolChoice).toBeUndefined();
    expect(calls[1].toolChoice).toEqual({ type: 'tool', name: moveTool });
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
    await g.end();
    expect(events(`${g.surface}_game_ended`)[0]).toMatchObject({ refused_calls: 1, failed_turns: 0 });
  });

  it('a move inside the refused call is not played', async () => {
    const before = g.play(1);
    await turn([{ content: [said(WORKING), before], stopReason: 'refusal' }, { content: [g.play(0)] }]);
    expect(calls).toHaveLength(2);
    expect(toolNames(calls[1])).not.toContain(moveTool);
  });

  it('refused twice, the next try starts fresh', async () => {
    const no: Reply = { content: [said(WORKING)], stopReason: 'refusal' };
    await turn([no, no, { content: [g.play(0)] }]);
    expect(calls).toHaveLength(3);
    expect(calls[2].toolChoice).toBeUndefined();
    expect(JSON.stringify(calls[2].messages)).not.toContain(WORKING);
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
  });

  it('a refused comment counts too', async () => {
    let n = 0;
    script(g, () => (n++ === 0 ? REFUSAL : answer('none', 'Look at that')));
    await playToMoment(g);
    await waitFor(() => lines().length > 0);
    await g.end();
    expect(events(`${g.surface}_game_ended`)[0]).toMatchObject({ refused_calls: 1 });
  });

  it('the turn asks for one short sentence at most, and what goes with the move is told what it is for', async () => {
    await turn([{ content: [g.play(0)] }]);
    const seen = JSON.stringify([calls[0].system, calls[0].messages[calls[0].messages.length - 1]]);
    expect(seen).toContain('note in one short sentence what matters most on the board');
    expect(seen).not.toMatch(/work it out|work out the board/i);
    const t = (calls[0].tools as Array<{ name: string; input_schema: { properties: { say?: { description: string }; talk?: { type: string } } } }>).find((x) => x.name === moveTool)!;
    if (g.surface === 'connect4') {
      expect(t.input_schema.properties.say!.description).toContain('One short line you say out loud to them');
    } else {
      expect(Object.keys(t.input_schema.properties)).toEqual([g.name.includes('three') ? 'cells' : 'cell', 'talk']);
      expect(t.input_schema.properties.talk!.type).toBe('boolean');
    }
  });
});

describe('Fleet Battle: she talks after her shot has landed (T829)', () => {
  const g = GAMES[1];
  const P = 'Player';
  const lastText = (p: LlmCallParams): string => JSON.stringify(p.messages[p.messages.length - 1]);
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });
  /** One round: the player fires at `mine`, she fires at `hers`. */
  const round = async (hers: string, talk: boolean | undefined, mine: [number, number]): Promise<LlmCallParams[]> => {
    reply = (p) => (isComment(p) ? answer('none', 'well then') : { content: [tool('fire', { cell: hers, ...(talk === undefined ? {} : { talk }) })] });
    const before = bs.getBATTLESHIPState(CHAR)!.aiShots;
    calls = [];
    await bs.playerMove(CHAR, [{ row: mine[0], col: mine[1] }]);
    await waitFor(() => bs.getBATTLESHIPState(CHAR)!.aiShots === before + 1);
    await settle();
    return calls.filter(isComment);
  };
  const begin = async (): Promise<void> => {
    script(g);
    await g.open();
    chatPushed.length = 0;
  };

  it('talk: true gets one call with the facts of both shots; without it nothing is said', async () => {
    await begin();
    expect(await round('J5', undefined, [9, 9])).toHaveLength(0);
    expect(await round('J6', false, [9, 8])).toHaveLength(0);
    expect(lines()).toEqual([]);
    const [c] = await round('J7', true, [2, 0]);
    expect(lines()).toEqual(['well then']);
    const t = lastText(c);
    expect(t).toContain(`What just happened: ${P} fired at C1 and hit one of your ships. Then you fired at J7 and missed.`);
    expect(t).toContain(`- ${P}'s open hits, on a ship of yours that still floats: C1 alone`);
    expect(t).toContain(`- Your ships are ${P}'s to find, and the next shot is ${P}'s: ${P} has a hit to follow on your board, and the cells to try are B1, D1 and C2.`);
    expect(t).toContain(`- ${P}'s ships are yours to find, never ${P}'s: you have no hit to follow on ${P}'s board, so it is a search.`);
    // Hers first: the last thing before the line is the player's hunt, not hers.
    expect(t.indexOf('are yours to find')).toBeLessThan(t.indexOf('to find, and the next shot is'));
  });

  it('a tip is offered after her miss, never right after her own hit', async () => {
    await begin();
    const [miss] = await round('J5', true, [9, 9]);
    expect(lastText(miss)).toContain(`it can be a tip for ${P}'s next shot, and that is about ${P}'s hits, never about your own.`);
    const [hit] = await round('A10', true, [9, 8]);
    expect(lastText(hit)).toContain(`Then you fired at A10 and hit a ship of ${P}'s.`);
    expect(lastText(hit)).toContain(`you have a hit to follow on ${P}'s board, and the cells to try are B10 and A9.`);
    expect(lastText(hit)).not.toMatch(/\btip\b/);
  });
});

describe('Fleet Battle: a second look at the line before it is said (T829)', () => {
  const g = GAMES[1];
  const isCheck = (p: LlmCallParams): boolean => JSON.stringify(p.tools ?? []).includes('"verdict"');
  const verdict = (wrong: boolean, why = ''): Reply => ({ content: [tool('verdict', { says: 'x', table: 'y', verdict: wrong ? 'false' : 'stands', why })] });
  const checks = (): LlmCallParams[] => calls.filter(isCheck);
  const text = (p: LlmCallParams): string => JSON.stringify([p.system, p.messages]);
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
    kind = 'anthropic';
    model = 'claude-haiku-5-5';
  });
  /** To the player's first turn, then one question; `answers` in order, `check` for every check. */
  const ask = async (answers: string[], check: () => Promise<Reply> | Reply, q = 'is that hit on C1 mine or yours?'): Promise<void> => {
    script(g);
    await g.open();
    chatPushed.length = 0;
    calls = [];
    let k = 0;
    reply = (p) => (isCheck(p) ? check() : answer('none', answers[Math.min(k++, answers.length - 1)]));
    await g.chat(q);
  };

  it('an answer called false is asked for once more with the reason, and only the second one is said', async () => {
    await ask(["That one's yours", 'My shot, your ship'], () => verdict(true, "The hit at C1 is Sui's."));
    expect(lines()).toEqual(['My shot, your ship']);
    expect(checks()).toHaveLength(1);
    const again = JSON.stringify(calls[2].messages);
    expect(again).toContain("That one's yours");
    expect(again).toContain("The hit at C1 is Sui's.");
    await g.end();
    expect(events('battleship_game_ended')[0]).toMatchObject({ lines_checked: 1, lines_false: 1 });
  });

  it('a true answer is said at once, after one check', async () => {
    await ask(['Mine, on your board'], () => verdict(false));
    expect(lines()).toEqual(['Mine, on your board']);
    expect(calls).toHaveLength(2);
  });

  it('a check that fails, is refused or cannot be read never holds a line back', async () => {
    for (const bad of [() => { throw new Error('500'); }, () => REFUSAL, () => ({ content: [said('hm')] })] as Array<() => Reply>) {
      await ask(['Mine'], bad);
      expect(lines()).toEqual(['Mine']);
      await g.end();
      g.reset();
      g.init();
      g.hooks({ provider, sleep: async () => {} });
    }
  });

  it('it sees both sides by name, both boards, the named cell, and nothing of her persona or her hidden ships', async () => {
    await ask(['Mine'], () => verdict(false));
    const t = text(checks()[0]);
    expect(t).toContain("PLAYER'S BOARD. Player's ships are here and only Sui shoots here");
    expect(t).toContain("SUI'S BOARD. Sui's ships are here and only Player shoots here");
    expect(t).toMatch(/C1 on Sui's board: Player has not fired there\. C1 on Player's board: Sui has not fired there\./);
    expect(t).toContain('is that hit on C1 mine or yours?');
    expect(t).not.toMatch(/persona|A1|E1|G1|I1/i);
    expect(checks()[0].toolChoice).toEqual({ type: 'tool', name: 'verdict' });
  });

  it('a line after her shot that is called false is not said, and nothing is asked again', async () => {
    script(g, () => answer('none', 'Find it'));
    const base = reply;
    let wrong = true;
    reply = (p) => (isCheck(p) ? verdict(wrong, "The submarine is Player's.") : base(p));
    await playToMoment(g);
    await waitFor(() => checks().length === 1);
    await settle();
    expect(lines()).toEqual([]);
    expect(calls.filter(isComment)).toHaveLength(1);
    expect(text(checks()[0])).toMatch(/What just happened: Player fired at .*Then Sui fired at B2 on Player's board and sank Player's destroyer/);
    g.reset(); g.init(); g.hooks({ provider, sleep: async () => {} });
    calls = [];
    wrong = false;
    script(g, () => answer('none', 'Find it'));
    const again = reply;
    reply = (p) => (isCheck(p) ? verdict(false) : again(p));
    await playToMoment(g);
    await waitFor(() => lines().includes('Find it'));
  });

  it('other models are not asked to check', async () => {
    model = 'claude-sonnet-4-6';
    await ask(['Mine'], () => verdict(true, 'no'));
    expect(checks()).toHaveLength(0);
    expect(lines()).toEqual(['Mine']);
  });
});

describe('Fleet Battle: placing the fleet and the line after it (T829)', () => {
  const g = GAMES[1];
  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
  });
  const all = (p: LlmCallParams): string => JSON.stringify([p.system, p.messages]);
  const place = (over: Record<string, unknown> = {}): Reply => ({ content: [tool('place_fleet', { ...AI_FLEET, ...over })] });

  it('a line passed with the ships is not said, and the tool does not ask for one', async () => {
    reply = () => place({ say: 'Top left is where mine are' });
    await g.start();
    await waitFor(() => openings.length === 1);
    await settle();
    expect(lines()).toEqual([]);
    const t = (calls[0].tools as Array<{ name: string; input_schema: { properties: object } }>).find((x) => x.name === 'place_fleet')!;
    expect(Object.keys(t.input_schema.properties)).toEqual(['ships']);
  });

  it('her line is asked for after it, without the layout or the area she leaned toward', async () => {
    openingReply = () => answer('none', 'try and keep up');
    reply = () => place();
    await g.start();
    await waitFor(() => lines().length > 0);
    expect(lines()).toEqual(['try and keep up']);
    expect(openings).toHaveLength(1);
    expect(all(calls[0])).toContain('your carrier runs');
    const first = /nobody has fired; (.+?) fires first\./.exec(all(openings[0]))![1];
    expect(first === 'Sui').toBe(!bs.getBATTLESHIPState(CHAR)!.playerStarts);
    expect(all(openings[0])).not.toMatch(/carrier runs|battleship runs|somewhere in|A1|C1|E1|G1|I1/);
  });

  it('it is not said once the player has fired', async () => {
    const d = deferred();
    openingReply = () => d.promise;
    script(g);
    await g.open();
    await waitFor(g.mine);
    expect((await g.move(0)).ok).toBe(true);
    d.resolve(answer('none', 'too late'));
    await waitFor(g.mine);
    await settle();
    expect(lines()).toEqual([]);
  });

  it('a failed line never costs the fleet', async () => {
    openingReply = () => { throw new Error('boom'); };
    script(g);
    await g.open();
    await waitFor(g.mine);
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
  });

  it('refused after a layout that did not count: started over with why, not with the layout', async () => {
    const overlap = { ships: AI_FLEET.ships.map((s) => ({ ...s, cells: AI_FLEET.ships[0].cells.slice(0, s.cells.length) })) };
    const replies: Reply[] = [
      { content: [tool('place_fleet', overlap)] },
      { content: [said('Row by row then')], stopReason: 'refusal' },
      place(),
    ];
    let n = 0;
    reply = () => replies[Math.min(n++, 2)];
    await g.start();
    await waitFor(() => openings.length === 1);
    expect(calls).toHaveLength(3);
    const last = JSON.stringify(calls[2].messages);
    expect(last).toMatch(/Your last try did not count: [^"]*overlap/);
    expect(last).not.toContain('Row by row then');
    expect(calls[2].messages).toHaveLength(calls[0].messages.length);
    expect(calls[2].toolChoice).toEqual({ type: 'tool', name: 'place_fleet' });
  });
});

/**
 * T888: the interrupt button on a call. The game is not told of the press.
 * Every line it sends says when what it answers happened, and the renderer
 * leaves out one from before the press (useVoiceStore.leaving.test.ts).
 * `heard()` is what is then played.
 */
describe.each(GAMES)('$name: the interrupt button on a call (T888)', (g) => {
  type Ask = { p: LlmCallParams; answer: (...content: Reply['content']) => void; fail: (status: number) => void };
  /** Model calls that wait for their answer, from the moment `waiting` is on. */
  let asks: Ask[];
  let waiting: boolean;
  let pressed: number;
  let played: number;

  const ask = async (n: number): Promise<Ask> => {
    await waitFor(() => asks[n - 1]);
    return asks[n - 1];
  };
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const press = async (): Promise<void> => {
    await pause(3);
    pressed = Date.now();
    await pause(3);
  };
  const said = (t: string): ReturnType<typeof tool> => tool('answer', { facts: 'none', line: t });
  const has = (t: string): Promise<void> => waitFor(() => sent.some((l) => l.text === t));
  const heard = (): string[] => sent.filter((l) => l.causedAt === undefined || l.causedAt > pressed).map((l) => l.text);
  const written = async (): Promise<string[]> => (await chatStore.readAll(CHAR)).filter((m) => m.role === 'companion').map((m) => m.text);
  /** A game up to the player's move before her turn that gets a comment; from there the calls wait. */
  const toMoment = async (): Promise<void> => {
    await g.open();
    for (let i = 0; i < g.moment - 1; i++) {
      await waitFor(g.mine);
      await g.move(i);
    }
    await waitFor(g.mine);
    await settle();
    asks = [];
    sent = [];
    waiting = true;
  };
  const move = (): Promise<unknown> => g.move(g.moment - 1);

  beforeEach(() => {
    g.init();
    g.hooks({ provider, sleep: async () => {} });
    asks = [];
    waiting = false;
    pressed = 0;
    played = 0;
    reply = (p) => {
      if (waiting) {
        return new Promise<Reply>((resolve, reject) => {
          asks.push({
            p,
            answer: (...content) => resolve({ content }),
            fail: (status) => reject(Object.assign(new Error(String(status)), { status })),
          });
        });
      }
      if (gameOf(p)) return { content: [tool('place_fleet', AI_FLEET)] };
      return { content: isComment(p) ? [said('')] : [g.play(played++)] };
    };
  });
  afterEach(() => {
    waiting = false;
    for (const a of asks) a.answer(said(''));
  });

  it('a remark on a turn that was under way is not played; the move goes on and the line is written', async () => {
    for (const when of ['before the turn', 'while she thinks', 'while she writes the line'] as const) {
      played = 0;
      waiting = false;
      await toMoment();
      if (when === 'before the turn') await press();
      await move();
      const turn = await ask(1);
      if (when === 'while she thinks') await press();
      turn.answer(g.play(played++));
      const comment = await ask(2);
      if (when === 'while she writes the line') await press();
      comment.answer(said('Look at that'));
      await has('Look at that');
      expect(heard(), when).toEqual(when === 'before the turn' ? ['Look at that'] : []);
      expect(g.mine()).toBe(true);
      expect((await written()).at(-1)).toBe('Look at that');
      await g.end();
    }
  });

  it('also when the turn is tried again after the press, by itself or with Try again', async () => {
    for (const status of [500, 401]) {
      played = 0;
      waiting = false;
      await toMoment();
      await move();
      const turn = await ask(1);
      await press();
      turn.fail(status);
      if (status === 401) {
        await waitFor(() => g.state()?.aiTurnFailed);
        await g.retry();
      }
      (await ask(2)).answer(g.play(played++));
      (await ask(3)).answer(said('Look at that'));
      await has('Look at that');
      expect(heard(), String(status)).toEqual([]);
      await g.end();
    }
  });

  it('also when the turn waited behind something she was saying, and when the line is asked for twice', async () => {
    await toMoment();
    void g.chat('ready?', true);
    const answer = await ask(1);
    await move();
    await press();
    answer.answer(said('Always'));
    (await ask(2)).answer(g.play(played++));
    (await ask(3)).answer(tool('answer', { facts: 'none' })); // no line in it
    (await ask(4)).answer(said('Look at that'));
    await has('Look at that');
    expect(lines()).toEqual(['Always', 'Look at that']);
    expect(heard()).toEqual([]);
  });

  it('the next line of the player is answered out loud, also together with one from before', async () => {
    await toMoment();
    await move();
    const turn = await ask(1);
    void g.chat('are you any good', true);
    await press();
    void g.chat('your turn, sui', true);
    await settle();
    turn.answer(g.play(played++));
    await waitFor(() => asks.some((a) => !isComment(a.p) && a !== turn));
    asks.find((a) => !isComment(a.p) && a !== turn)!.answer(said('Patience'));
    await has('Patience');
    expect(heard()).toEqual(['Patience']);
  });

  it('her words on the end of the game: not from before the press, played after it', async () => {
    for (const late of [false, true]) {
      played = 0;
      waiting = false;
      await toMoment();
      if (late) await press();
      await g.resign();
      const last = await ask(1);
      if (!late) await press();
      last.answer({ type: 'text', text: 'Good game' });
      await has('Good game');
      expect(heard()).toEqual(late ? ['Good game'] : []);
      await g.end();
    }
  });
});

describe('the interrupt button on a call (T888): lines only one of the games has', () => {
  it('Four in a Row: what she says with her piece has the time of the move it follows', async () => {
    const g = GAMES[0];
    g.init();
    g.hooks({ provider, sleep: async () => {} });
    const turn = deferred();
    reply = () => turn.promise;
    await g.open();
    await g.move(0);
    const moved = Date.now();
    await waitFor(() => calls.length === 1);
    await settle();
    turn.resolve({ content: [tool('play', { column: 7, say: 'Bold opening' })] });
    await waitFor(() => sent.length === 1);
    expect(sent[0].text).toBe('Bold opening');
    expect(sent[0].causedAt).toBeLessThanOrEqual(moved);
  });

  it('Fleet Battle: the line before the first shot has the time her fleet was down', async () => {
    const g = GAMES[1];
    g.init();
    g.hooks({ provider, sleep: async () => {} });
    const place = deferred();
    const opening = deferred();
    reply = () => place.promise;
    openingReply = () => opening.promise;
    await g.start();
    await waitFor(() => calls.length === 1);
    await settle();
    const from = Date.now();
    place.resolve({ content: [tool('place_fleet', AI_FLEET)] });
    await waitFor(() => openings.length === 1);
    const to = Date.now();
    await settle();
    opening.resolve({ content: [tool('answer', { facts: 'none', line: 'Ready when you are' })] });
    await waitFor(() => sent.length === 1);
    expect(sent[0].causedAt).toBeGreaterThanOrEqual(from);
    expect(sent[0].causedAt).toBeLessThanOrEqual(to);
  });
});
