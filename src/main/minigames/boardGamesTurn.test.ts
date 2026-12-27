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
 *   - two starts at once make one game; a finished game reports not_covered.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';
import type { ChatMessage } from '../../shared/ipc';
import type { BATTLESHIPPlacement } from '../../shared/battleshipIpc';
import type { LlmCallParams, LlmProvider, LlmResult } from '../llm/types';

const { getCharacterSpy, captureSpy, popupSpy } = vi.hoisted(() => ({
  getCharacterSpy: vi.fn(),
  captureSpy: vi.fn(),
  popupSpy: vi.fn(),
}));
vi.mock('../characterStore', () => ({ getCharacter: getCharacterSpy }));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../chat/usageLimit', () => ({ raiseUsageLimitPopup: popupSpy }));
vi.mock('../analytics', () => ({
  capture: captureSpy,
  captureSurfaceError: vi.fn(),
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
import {
  __setPersonaModerationDepsForTest,
  setPersonaBlockedHandler,
} from '../cloud/personaModeration';

const CHAR = '66666666-6666-4666-8666-666666666666';

type Reply = { content: Array<Record<string, unknown>> };
let backend: LlmProvider['backend'];
let kind: LlmProvider['kind'];
let calls: LlmCallParams[];
let reply: (p: LlmCallParams) => Promise<Reply> | Reply;
let chatPushed: ChatMessage[];
let seq = 0;

const tool = (name: string, input: unknown) => ({ type: 'tool_use', id: `tu_${++seq}`, name, input });
const said = (t: string) => ({ type: 'text', text: t, citations: null });
const provider = {
  get kind() { return kind; },
  get backend() { return backend; },
  model: 'test-model',
  vision: 'no',
  streaming: false,
  async call(p: LlmCallParams) {
    calls.push({ ...JSON.parse(JSON.stringify({ ...p, signal: undefined })), signal: p.signal, onProgress: p.onProgress });
    const r = await reply(p);
    return { content: r.content, toolUses: [], text: '', usage: {}, stopReason: 'end_turn' } as unknown as LlmResult;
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
    ship, start: `${'ACEGI'[i]}1`, direction: 'right',
  })),
};
const PLAYER_FLEET: BATTLESHIPPlacement[] = (['carrier', 'battleship', 'cruiser', 'submarine', 'destroyer'] as const).map(
  (name, i) => ({ name, row: 0, col: 9 - 2 * i, horizontal: false }),
);

/** The two games behind one face; `moment` plays up to a move worth a comment. */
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
  chat: (t: string) => Promise<unknown>;
  state: () => { aiTurnFailed?: unknown; aiThinking: boolean; status: string; gameId: string } | null;
  mine: () => boolean;
  /** The player's i-th move. */
  move: (i: number) => Promise<{ ok: boolean }>;
  /** The character's i-th move. */
  play: (i: number) => Record<string, unknown>;
  /** Player moves until the character's move that gets a comment. */
  moment: number;
}

const GAMES: Game[] = [
  {
    name: 'Four in a Row',
    surface: 'connect4',
    hooks: c4.__setConnect4TestHooks,
    init: () =>
      c4.initCONNECT4Service({ pushState: () => {}, pushChatMessage: (_id, m) => chatPushed.push(m), isSummoned: () => false }),
    reset: c4.__resetConnect4ForTests,
    start: () => c4.startCONNECT4(CHAR, { playerColor: 'r' }),
    open: async () => void (await c4.startCONNECT4(CHAR, { playerColor: 'r' })),
    rematch: () => c4.rematch(CHAR),
    retry: () => c4.retryAiTurn(CHAR),
    end: () => c4.endCONNECT4(CHAR),
    resign: () => c4.resign(CHAR),
    chat: (text) => c4.handlePlayerChat({ characterId: CHAR, text }),
    state: () => c4.getCONNECT4State(CHAR),
    mine: () => {
      const s = c4.getCONNECT4State(CHAR);
      return !!s && s.turn === s.playerColor && !s.aiThinking;
    },
    move: (i) => c4.playerMove(CHAR, [0, 1, 2, 6][i]),
    play: () => tool('play', { column: 7 }),
    moment: 3,
  },
  {
    name: 'Fleet Battle',
    surface: 'battleship',
    hooks: bs.__setBattleshipTestHooks,
    init: () =>
      bs.initBATTLESHIPService({ pushState: () => {}, pushChatMessage: (_id, m) => chatPushed.push(m), isSummoned: () => false }),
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
    chat: (text) => bs.handlePlayerChat({ characterId: CHAR, text }),
    state: () => bs.getBATTLESHIPState(CHAR),
    mine: () => {
      const s = bs.getBATTLESHIPState(CHAR);
      return s?.status === 'active' && s.turn === 'player' && !s.aiThinking;
    },
    move: (i) => bs.playerMove(CHAR, 9, 9 - i),
    play: (i) => tool('fire', { cell: ['A2', 'B2', 'J1', 'J3'][i] }),
    moment: 2,
  },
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
  calls = [];
  chatPushed = [];
  captureSpy.mockReset();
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
    await g.move(0); // one answered turn: the model is loaded
    await waitFor(g.mine);
    reply = () => new Promise<Reply>(() => {});
    calls = [];
    vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await g.move(1);
    for (let i = 0; i < 200 && !calls.length; i++) await flush(5);
    // Writing: well past a minute, still thinking.
    for (let s = 0; s < 150; s += 10) {
      await advance(10_000);
      calls[0].onProgress!();
    }
    expect(g.state()!.aiTurnFailed ?? null).toBeNull();
    // Then silent: a minute, and no second try on a model that went quiet.
    const s = await thinkingS(300);
    expect(s).toBeGreaterThanOrEqual(58);
    expect(s).toBeLessThanOrEqual(61);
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
