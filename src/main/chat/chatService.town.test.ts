/**
 * T845: the town of the island home in a chat turn. Off: every request is
 * byte for byte what it is without the town. On: the fixed text ends the
 * cached persona block, the stamp comes behind the last cache breakpoint, the
 * tool ends the tool list, and nothing else moves.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';

const spies = vi.hoisted(() => ({ create: vi.fn(), stream: vi.fn(), config: vi.fn(), capture: vi.fn(), character: vi.fn() }));
vi.mock('../cloud/personaModeration', () => ({ personaCloudAllowed: vi.fn(async () => true) }));
vi.mock('../analytics', async (importOriginal) => ({ ...(await importOriginal<typeof import('../analytics')>()), capture: spies.capture }));
vi.mock('./sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => ({ client: { messages: { create: spies.create, stream: spies.stream } }, model: 'test-model' })),
}));
vi.mock('../characterStore', () => ({ getCharacter: spies.character, patchCharacter: vi.fn(async (_id: string, fn: (c: unknown) => unknown) => fn(await spies.character())) }));
vi.mock('../configStore', () => ({ loadConfig: spies.config }));
vi.mock('../llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({ lastProvider: 'fake', beginTurn() {}, async runTool() { return { content: 'nothing', is_error: false }; } }),
}));

import { sendChatMessage, sendCompanionVoiceTurn, sendVoiceGreetingTurn, sendVoiceIdleTurn, type ChatDeps } from './chatService';
import { allTurns, TURN_KINDS, turnsAsText } from './allTurns.testutil';
import { initTown, townArrived, townOrder, townShown, townView } from '../town/town';
import { setCallActive } from '../voice/callState';
import type { TownDoing, TownSnapshot } from '../../shared/town';

const SUI = '66666666-6666-4666-8666-666666666666';
const PIP = '77777777-7777-4777-8777-777777777777';
let dir: string;
let doing: Record<string, TownDoing | null>;
let last: TownSnapshot | null;
type Block = { type: string; text?: string; cache_control?: unknown };
type Req = { system: Block[]; tools?: { name: string }[]; messages: { role: string; content: string | Block[] }[] };
const reqs = (): Req[] => spies.create.mock.calls.map((c) => c[0] as Req);
const deps = (over: Partial<ChatDeps> = {}): ChatDeps => ({ getLanState: () => ({ kind: 'closed' }), summon: vi.fn(async () => undefined), leaveGame: vi.fn(), ...over });
const text = (t: string) => ({ content: [{ type: 'text', text: t }] });
const calls = (t: string, input: unknown) => ({ content: [...(t ? [{ type: 'text', text: t }] : []), { type: 'tool_use', id: `u${Math.random()}`, name: 'island', input }] });
const say = (t: string, over: Record<string, unknown> = {}): ReturnType<typeof sendChatMessage> => sendChatMessage({ characterId: SUI, text: t, ...over }, deps());
const tail = (r: Req): string => { const m = r.messages.at(-1)!.content; return typeof m === 'string' ? m : (m.at(-1)?.text ?? ''); };

const fresh = async (): Promise<void> => {
  await drainScopedWrites();
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-town-'));
  _setUserDataOverride(dir);
  doing = {};
  last = null;
  spies.create.mockReset();
  spies.capture.mockClear();
  void townShown(true);
  initTown({
    config: spies.config,
    party: async () => [{ id: SUI, name: 'Sui', created: '1' }, { id: PIP, name: 'Pip', created: '2' }],
    doingOf: (id) => doing[id] ?? null,
    changed: (s) => { last = s; },
    gesture: () => {},
  });
};
const island = (on: boolean): void => { spies.config.mockImplementation(async () => ({ preferred_name: 'Mika', ...(on ? { home_view: 'island' } : {}) })); };

beforeEach(async () => {
  vi.stubEnv('VITE_SEI_ISLAND', '1');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 10, 3, 0) });
  spies.character.mockImplementation(async () => ({ id: SUI, name: 'Sui', persona: { source: 'gremlin', expanded: 'PERSONA' }, metadata: {} }));
  island(true);
  await fresh();
});
afterEach(async () => {
  await drainScopedWrites();
  initTown(null);
  setCallActive(SUI, false);
  _setUserDataOverride(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** What the clock stamp at the end of the messages says after the time. */
const NOW = 'Wed 10 Jun 2026, 03:00';
const facts = (r: Req): string => /\[now: \w{3} \d+ \w{3} \d{4}, \d\d:\d\d(?:\. ([^\]]*))?\]$/.exec(tail(r))?.[1] ?? '';
const knowsTown = (r: Req): boolean => /floating island|"name":"island"|on the island/.test(JSON.stringify(r)) || facts(r) !== '';

/** One conversation on every turn kind, as the requests that left. */
async function conversation(): Promise<Req[]> {
  spies.create.mockImplementation(async () => text('sure'));
  await allTurns({ sendChatMessage, sendVoiceGreetingTurn, sendCompanionVoiceTurn, sendVoiceIdleTurn }, SUI);
  expect(reqs()).toHaveLength(TURN_KINDS.length);
  return structuredClone(reqs());
}

/**
 * Written from e64d8439, the code before there was a town. When a prompt was
 * changed on purpose this is renewed with `npx vitest run
 * src/main/chat/chatService.town.test.ts -u`; the diff must then show that
 * change and nothing of the island.
 */
const BEFORE = './testdata/turns-without-town.txt';

describe('off', () => {
  // A whole conversation of every kind of turn each time: seconds on a computer that is busy with something else.
  it.each<[string, () => void]>([
    ['the classic home', () => island(false)],
    ['a build without the island', () => vi.stubEnv('VITE_SEI_ISLAND', '')],
    ['an app that never wired the town', () => initTown(null)],
    ['the graphics failed, or a guided tour shows Classic', () => void townShown(false)],
  ])('every turn is byte for byte what it was before there was a town: %s', async (_, set) => {
    await fresh();
    vi.stubEnv('VITE_SEI_ISLAND', '1');
    island(true);
    set();
    await drainScopedWrites();
    const said = turnsAsText(await conversation());
    expect(said).not.toMatch(/floating island/);
    await expect(said).toMatchFileSnapshot(BEFORE);
  }, 60_000);
  it('the setting alone is not enough: no town until the window shows it, and none after it is gone', async () => {
    spies.create.mockImplementation(async () => text('ok'));
    const town = (): boolean => knowsTown(reqs().at(-1)!);
    await say('hi');
    expect(town()).toBe(true);
    await townShown(false);
    await say('hi');
    expect(town()).toBe(false);
    expect(await townView({ seen: 'open', playerAt: 'bridge' })).toBeNull();
    await townShown(true);
    await say('hi');
    expect(town()).toBe(true);
  });
  it('on differs from off by the fixed text, the tool and where the clock is, and by nothing else', async () => {
    const on = await conversation();
    await fresh();
    island(false);
    const off = await conversation();
    expect(on).toHaveLength(off.length);
    on.forEach((r, i) => {
      expect(r.tools?.at(-1)?.name).toBe('island');
      const bare = structuredClone(r);
      bare.tools!.pop();
      const persona = bare.system[1];
      expect(persona.text).toMatch(/\n\nYou and the player also meet on a small floating island in Sei, as small figures\. [^\n]*$/);
      persona.text = persona.text!.replace(/\n\nYou and the player also meet on a small floating island[^\n]*$/, '');
      const strip = (q: Req): string => JSON.stringify(q, (k, v) => (k === 'cache_control' ? undefined : v));
      const flat = (q: Req): string => strip({ ...q, messages: q.messages.map((x) => ({ ...x, content: typeof x.content === 'string' ? [{ type: 'text', text: x.content }] : x.content })) });
      // The clock is in the stamp at the end, in typed chat too. With nothing to tell it is the stamp of a call.
      const status = bare.system.at(-1)!;
      expect(status.text).toContain('is the "now" stamp at the end of the latest message. It can also say what you did on the island.\n');
      expect(tail(r).endsWith(`[now: ${NOW}]`), `request ${i}`).toBe(true);
      const call = off[i].system.at(-1)!.text!.includes('"now" stamp');
      status.text = status.text!.replace(/^The current date and time is .*\n/, call ? 'The current date and time is the "now" stamp at the end of the latest message.\n' : `The current date and time is ${NOW}.\n`);
      if (!call) (bare.messages.at(-1)!.content as Block[]).pop();
      expect(flat(bare), `request ${i}`).toBe(flat(off[i]));
    });
  });
});

describe('the cache', () => {
  it('everything up to the last breakpoint is the same whatever happens in the town', async () => {
    const before = (r: Req): string => {
      const c = structuredClone(r);
      const m = c.messages.at(-1)!.content as Block[];
      expect(m.at(-1)!.cache_control).toBeUndefined();
      expect(facts(r)).toMatch(/^You are /);
      m.pop();
      return JSON.stringify(c);
    };
    const goTo = async (playerAt: 'bridge' | 'jetty'): Promise<void> => {
      spies.create.mockImplementation(async () => text('ok'));
      await townView({ seen: 'open', playerAt });
      await townOrder({ characterId: SUI, do: 'go', place: 'bridge' });
      townArrived({ characterId: SUI, walk: last!.figures[SUI].walk, outcome: 'arrived', at: 'bridge' });
      await say('one');
    };
    await goTo('jetty');
    expect(facts(reqs()[0])).toBe('You are on the bridge.');
    const a = before(reqs()[0]);
    await fresh();
    doing[PIP] = { kind: 'chess' };
    await goTo('bridge');
    expect(facts(reqs()[0])).toBe('You are on the bridge with the player.');
    expect(before(reqs()[0])).toBe(a);
  });
  it('the stamp is never stored, and what it said once is not said again', async () => {
    spies.create.mockImplementation(async () => text('ok'));
    await townView({ seen: 'open', playerAt: 'bridge' });
    await townOrder({ characterId: SUI, do: 'go', place: 'bridge' });
    await say('one');
    await say('two');
    townArrived({ characterId: SUI, walk: last!.figures[SUI].walk, outcome: 'arrived', at: 'bridge' });
    await say('three');
    await say('four');
    const going = 'You are walking to the bridge and not there yet.';
    expect(reqs().map(facts)).toEqual([going, going, 'You are on the bridge with the player.', '']);
    // One stamp a request: none of the earlier ones came back with the history.
    for (const r of reqs()) expect(JSON.stringify(r.messages).match(/\[now: /g)).toHaveLength(1);
  });
});

describe('the tool in a turn', () => {
  it('her line and a walk that started end the turn', async () => {
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    spies.create.mockResolvedValueOnce(calls('sure, wait for me', { do: 'go', what: 'campfire' }));
    const r = await say('come to the campfire');
    expect(spies.create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(r)).toContain('sure, wait for me');
    expect(last!.figures[SUI]).toMatchObject({ at: 'campfire', walking: true, by: 'player' });
    expect(last!.figures[PIP].walking).toBe(false);
    expect(spies.capture).toHaveBeenCalledWith('town_action', { action: 'go', via: 'tool', by: 'player', surface: 'chat', outcome: 'walking', ok: true, place: 'campfire' });
    townArrived({ characterId: SUI, walk: last!.figures[SUI].walk, outcome: 'arrived', at: 'campfire' });
    spies.create.mockResolvedValueOnce(text('nice here'));
    await say('nice, isnt it');
    expect(facts(reqs()[1])).toBe('You are sitting at the campfire.');
  });
  it('a place that is not here: she hears it, and only what she says then is shown', async () => {
    spies.create.mockResolvedValueOnce(calls('ok on my way to the cinema', { do: 'go', what: 'cinema' })).mockResolvedValueOnce(text('wait, we have no cinema'));
    const r = await say('lets go to the cinema');
    expect(spies.create).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(reqs()[1].messages.at(-1))).toContain('There is no such place here. The places are: campfire');
    expect(JSON.stringify(r)).toContain('no cinema');
    expect(JSON.stringify(r)).not.toContain('on my way');
    expect(JSON.stringify(spies.capture.mock.calls)).not.toContain('cinema');
  });
  it('a look gets another round, and only what she says then is shown', async () => {
    spies.create.mockResolvedValueOnce(calls('let me see', { do: 'look' })).mockResolvedValueOnce(text('all at home, it seems'));
    const r = JSON.stringify(await say('who is around?'));
    expect(JSON.stringify(reqs()[1].messages.at(-1))).toMatch(/You look around\. You are [^"]+\. (?:[^"]* )?Pip is /);
    expect(r).toContain('all at home');
    expect(r).not.toContain('let me see');
  });
  it('without a line there is another round for it', async () => {
    spies.create.mockResolvedValueOnce(calls('', { do: 'go', what: 'bridge' })).mockResolvedValueOnce(text('here I am'));
    await say('go to the bridge');
    expect(JSON.stringify(reqs()[1].messages.at(-1))).toContain('You are on the bridge now.');
  });
  it('on a call her own idea never undoes what the player asked for', async () => {
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    setCallActive(SUI, true);
    doing[SUI] = { kind: 'call' };
    spies.create.mockResolvedValueOnce(calls('ok', { do: 'go', what: 'bridge' }));
    await say('go to the bridge', { voiceCall: true });
    spies.create.mockResolvedValueOnce(calls('hm, the jetty', { do: 'go', what: 'jetty' }));
    spies.create.mockResolvedValueOnce(text('ok, I stay here'));
    expect(JSON.stringify(await sendVoiceIdleTurn(SUI, 30))).toMatch(/I stay here/);
    expect(last!.figures[SUI].at).toBe('bridge');
    expect(spies.capture).toHaveBeenCalledWith('town_action', expect.objectContaining({ by: 'self', surface: 'call', outcome: 'player_order' }));
  });
  /** The turns nobody asked for: one call each, and what is spoken comes after it. */
  const alone: [string, () => Promise<unknown>][] = [
    ['greeting', () => sendVoiceGreetingTurn(SUI, [], { plan: null })],
    ['answer to a companion', () => sendCompanionVoiceTurn(SUI, { speakerName: 'Pip', text: 'where are you?', peers: ['Pip'] })],
    ['silence', () => sendVoiceIdleTurn(SUI, 30, ['Pip'])],
  ];
  it.each(alone)('%s: a walk that starts costs no second call', async (_kind, turn) => {
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    setCallActive(SUI, true);
    spies.create.mockResolvedValueOnce(calls('coming!', { do: 'go', what: 'bridge' }));
    expect(JSON.stringify(await turn())).toContain('coming!');
    expect(spies.create).toHaveBeenCalledTimes(1);
    expect(last!.figures[SUI]).toMatchObject({ at: 'bridge', walking: true, by: 'self' });
  });
  it.each(alone)('%s: a place that is not here is told to her before anything is spoken', async (_kind, turn) => {
    setCallActive(SUI, true);
    spies.create.mockResolvedValueOnce(calls('coming!', { do: 'go', what: 'cinema' })).mockResolvedValueOnce(text('hm, no cinema here'));
    const said = JSON.stringify(await turn());
    expect(said).toContain('no cinema here');
    expect(said).not.toContain('coming!');
    expect(spies.create).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(reqs()[1].messages.at(-1))).toContain('There is no such place here.');
  });
  // 261231: a line before a lookup is spoken at once (onLead). Not one that says she goes where she does not.
  it.each<[string, (onLead: () => void) => Promise<unknown>]>([
    ['greeting', (onLead) => sendVoiceGreetingTurn(SUI, [], { plan: null, onLead })],
    ['answer to a companion', (onLead) => sendCompanionVoiceTurn(SUI, { speakerName: 'Pip', text: 'where are you?', peers: ['Pip'], onLead })],
    ['silence', (onLead) => sendVoiceIdleTurn(SUI, 30, ['Pip'], { onLead })],
  ])('%s: a line before a lookup goes out early, a walk that failed does not', async (_kind, turn) => {
    setCallActive(SUI, true);
    const onLead = vi.fn();
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    // With someone to hand a lead line to, the request goes out as a stream.
    spies.stream.mockImplementation((params: unknown) => ({ on() {}, async *[Symbol.asyncIterator]() {}, finalMessage: () => spies.create(params) }));
    spies.create.mockResolvedValueOnce(calls('coming!', { do: 'go', what: 'cinema' })).mockResolvedValueOnce(text('hm, no cinema here'));
    expect(JSON.stringify(await turn(onLead))).not.toContain('coming!');
    expect(onLead).not.toHaveBeenCalled();
    const go = calls('on my way, let me check', { do: 'go', what: 'bridge' });
    (go.content as unknown[]).push({ type: 'tool_use', id: 'w1', name: 'search', input: { query: 'bridges' } });
    spies.create.mockResolvedValueOnce(go).mockResolvedValueOnce(text('found it'));
    const rest = JSON.stringify(await turn(onLead));
    expect(JSON.stringify(onLead.mock.calls)).toContain('let me check');
    expect(rest).toContain('found it');
    expect(rest).not.toContain('let me check');
    expect(last!.figures[SUI]).toMatchObject({ at: 'bridge', walking: true });
  });
  it.each(alone)('%s: what a look says is told to her before anything is spoken', async (_kind, turn) => {
    setCallActive(SUI, true);
    spies.create.mockResolvedValueOnce(calls('hm, where am I', { do: 'look' })).mockResolvedValueOnce(text('here I am'));
    const said = JSON.stringify(await turn());
    expect(said).toContain('here I am');
    expect(said).not.toContain('where am I');
    expect(JSON.stringify(reqs()[1].messages.at(-1))).toContain('You look around. You are ');
  });
  it.each(alone)('%s: a gesture nobody can see costs no second call', async (_kind, turn) => {
    await townView({ seen: 'covered', playerAt: 'yourHouse' });
    setCallActive(SUI, true);
    spies.create.mockResolvedValueOnce(calls('hey you!', { do: 'gesture', what: 'wave' }));
    expect(JSON.stringify(await turn())).toContain('hey you!');
    expect(spies.create).toHaveBeenCalledTimes(1);
  });
});

describe('where there is no town', () => {
  it('in a game, at a board and with a shared screen', async () => {
    spies.create.mockImplementation(async () => text('ok'));
    for (const d of [{ kind: 'game', game: 'Minecraft' }, { kind: 'chess' }, { kind: 'draw' }, { kind: 'board', game: 'Fleet Battle' }, { kind: 'share' }] as TownDoing[]) {
      doing[SUI] = d;
      await say(d.kind);
      expect(knowsTown(reqs().at(-1)!)).toBe(false);
    }
    doing[SUI] = null;
    await sendChatMessage({ characterId: SUI, text: 'x' }, deps({ isInGame: () => true }));
    expect(knowsTown(reqs().at(-1)!)).toBe(false);
  });
});

it('what is saved holds places and times, and lies in the profile', async () => {
  spies.create.mockResolvedValueOnce(calls('ok', { do: 'go', what: 'bridge' }));
  await say('my secret: go to the bridge');
  initTown(null);
  await drainScopedWrites();
  const { paths } = await import('../paths');
  const raw = await readFile(paths.townPath(), 'utf8');
  expect(JSON.parse(raw).beings[SUI]).toMatchObject({ at: 'bridge', order: { do: 'go', by: 'player' } });
  expect(raw).not.toMatch(/secret|Pip|Mika/);
});
