/**
 * 261130 world wait: a summon with no open world waits for it ("waiting_world")
 * and joins once it opens; a stop cancels the wait at once; the cap gives up
 * with the old error. A live session whose world closed goes back to waiting
 * and summons again instead of ending with LAN_NOT_OPEN. Fake child rig from
 * botSupervisor.sessionEnd.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { getCharacterSpy, getAiBackendKindSpy, loadConfigSpy, forkSpy, channelSpy, skinSpy } = vi.hoisted(() => ({
  skinSpy: vi.fn(),
  getCharacterSpy: vi.fn(),
  getAiBackendKindSpy: vi.fn(),
  loadConfigSpy: vi.fn(),
  forkSpy: vi.fn(),
  channelSpy: vi.fn(),
}));

vi.mock('electron', () => ({
  utilityProcess: { fork: forkSpy },
  MessageChannelMain: channelSpy,
  app: { getPath: (_n: string) => '/tmp/sei-default' },
}));
vi.mock('./characterStore', () => ({
  getCharacter: getCharacterSpy,
  patchCharacter: vi.fn(async () => null),
}));
vi.mock('./apiKeyStore', () => ({
  loadApiKey: vi.fn(async () => 'k'),
  hasApiKey: vi.fn(async () => true),
  getAiBackendKind: getAiBackendKindSpy,
}));
vi.mock('./chat/continuity', () => ({
  buildLaunchContinuity: vi.fn(async () => null),
}));
vi.mock('./configStore', () => ({
  loadConfig: loadConfigSpy,
  saveConfig: vi.fn(async () => {}),
  addPlaytimeMs: vi.fn(async () => {}),
}));
vi.mock('./lanWatcher', () => ({ watchLan: vi.fn() }));
vi.mock('./skinGeneration', () => ({ ensureMinecraftSkin: skinSpy, skinAtJoin: () => 'making' }));
vi.mock('./logRouter', () => ({
  createLogRouter: vi.fn(async () => ({ append: vi.fn(), close: vi.fn(async () => {}) })),
}));

import { createBotSupervisor, type WorldWaitEvent } from './botSupervisor';
import { registerGameModule, clearGameModulesForTests } from './games';
import { createMinecraftGameModule } from './games/minecraft';

const A = 'char-aaaa';

type Status = { kind: string; stage?: string; error?: string; endReason?: string };

/**
 * Fake UtilityProcess child + MessageChannelMain port pair, wired into the
 * hoisted fork/channel spies. Lets a test drive the full lifecycle: feed
 * stderr/stdout, deliver port messages (summon-ready), and end the child
 * with an arbitrary exit code.
 */
function armFakeChild(): {
  emitSpawn: () => void;
  emitExit: (code: number) => void;
  writeStderr: (t: string) => void;
  writeStdout: (t: string) => void;
  emitPortMessage: (data: unknown) => void;
  childPostMessage: ReturnType<typeof vi.fn>;
  forkAt: () => number;
} {
  const handlers: Record<string, Array<(...a: never[]) => void>> = {};
  const add = (ev: string, cb: (...a: never[]) => void): void => {
    (handlers[ev] ??= []).push(cb);
  };
  const dataSinks: Record<'stdout' | 'stderr', Array<(c: Buffer) => void>> = {
    stdout: [],
    stderr: [],
  };
  const child = {
    stdout: { on: (_e: string, cb: (c: Buffer) => void) => dataSinks.stdout.push(cb) },
    stderr: { on: (_e: string, cb: (c: Buffer) => void) => dataSinks.stderr.push(cb) },
    once: add,
    on: add,
    postMessage: vi.fn(),
    kill: vi.fn(),
  };
  const msgHandlers: Array<(e: { data: unknown }) => void> = [];
  const port1 = {
    on: (ev: string, cb: (e: { data: unknown }) => void) => {
      if (ev === 'message') msgHandlers.push(cb);
    },
    start: vi.fn(),
    postMessage: vi.fn(),
    close: vi.fn(),
  };
  let forkAt = NaN;
  forkSpy.mockImplementationOnce(() => {
    forkAt = Date.now();
    return child;
  });
  channelSpy.mockImplementationOnce(function (this: Record<string, unknown>) {
    this.port1 = port1;
    this.port2 = {};
  });
  return {
    emitSpawn: () => handlers['spawn']?.forEach((f) => (f as () => void)()),
    emitExit: (code: number) => handlers['exit']?.forEach((f) => (f as (c: number) => void)(code)),
    writeStderr: (t: string) => dataSinks.stderr.forEach((f) => f(Buffer.from(t))),
    writeStdout: (t: string) => dataSinks.stdout.forEach((f) => f(Buffer.from(t))),
    emitPortMessage: (data: unknown) => msgHandlers.forEach((f) => f({ data })),
    childPostMessage: child.postMessage,
    forkAt: () => forkAt,
  };
}

beforeEach(() => {
  getCharacterSpy.mockReset();
  getCharacterSpy.mockResolvedValue({ id: A, name: 'Sui', username: 'Sui', persona: { source: 's', expanded: 'e' }, metadata: {} });
  getAiBackendKindSpy.mockReset();
  getAiBackendKindSpy.mockResolvedValue('local');
  loadConfigSpy.mockReset();
  loadConfigSpy.mockResolvedValue({ preferred_name: 'Player' });
  forkSpy.mockReset();
  channelSpy.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

function rig(worldWaitMs?: number) {
  let port: number | null = null;
  const statuses: Status[] = [];
  const events: WorldWaitEvent[] = [];
  const onSummonFailure = vi.fn();
  const onOllamaNotice = vi.fn();
  const sup = createBotSupervisor({
    getLanPort: () => port,
    sendStatus: (s) => statuses.push(s as Status),
    sendLog: vi.fn(),
    getSkinServerBaseUrl: () => null,
    cloudOverLimit: vi.fn(async () => false),
    emitHardStop: vi.fn(),
    onSummonFailure,
    onOllamaNotice,
    onWorldWait: (ev) => events.push(ev),
    ...(worldWaitMs != null ? { worldWaitMs } : {}),
  });
  return {
    sup,
    statuses,
    events,
    onSummonFailure,
    onOllamaNotice,
    openWorld: () => { port = 25565; },
    closeWorld: () => { port = null; },
  };
}

const waiting = (s: Status[]): Status[] => s.filter((x) => x.kind === 'connecting' && x.stage === 'waiting_world');
const ended = (e: WorldWaitEvent[]) => e.filter((x) => x.phase === 'ended') as Extract<WorldWaitEvent, { phase: 'ended' }>[];

describe('summon with no open world (261130)', () => {
  it('waits, then joins as soon as the world opens', async () => {
    const r = rig();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(waiting(r.statuses)).toHaveLength(1));
    expect(r.sup.isWaitingForWorld(A)).toBe(true);
    expect(r.sup.isActive(A)).toBe(true);
    expect(forkSpy).not.toHaveBeenCalled();
    expect(r.events[0]).toMatchObject({ phase: 'started', trigger: 'summon', game: 'minecraft' });

    r.openWorld();
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    expect(r.sup.isWaitingForWorld(A)).toBe(false);
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    expect(r.statuses.some((s) => s.kind === 'error')).toBe(false);
    expect(ended(r.events)).toEqual([
      expect.objectContaining({ outcome: 'joined', trigger: 'summon', worldOpened: true }),
    ]);
    expect(r.onSummonFailure).not.toHaveBeenCalled();
  });

  it('does not wait (or announce) when the world is already open', async () => {
    const r = rig();
    r.openWorld();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1));
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    expect(waiting(r.statuses)).toHaveLength(0);
    expect(r.events).toHaveLength(0);
  });

  // 261231 (T891): the bot's word on the player's own model.
  it.each([['ollama', 'local', 1], ['openai', 'local', 0], ['ollama', 'cloud-proxy', 0]])('an ollama-notice is passed on only from a session on Ollama (%s, %s)', async (provider, backend, times) => {
    getAiBackendKindSpy.mockResolvedValue(backend);
    loadConfigSpy.mockResolvedValue({ preferred_name: 'Player', provider, provider_config: { ollama: { model: 'qwen3:8b' }, openai: { model: 'gpt-5-mini' } } });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(
      String(url).endsWith('/api/show') ? { capabilities: ['completion', 'tools'] } : { models: [{ name: 'qwen3:8b', model: 'qwen3:8b' }] },
    ))));
    try {
      const r = rig();
      r.openWorld();
      const fake = armFakeChild();
      const p = r.sup.summon(A);
      p.catch(() => {});
      await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1), { timeout: 5_000 });
      const msg = { type: 'ollama-notice', reason: 'slow', model: 'qwen3:8b', base_url: 'http://localhost:11434' };
      fake.emitPortMessage(msg);
      expect(r.onOllamaNotice).toHaveBeenCalledTimes(times);
      if (times) expect(r.onOllamaNotice).toHaveBeenCalledWith(A, msg);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a stop cancels the wait at once and goes idle', async () => {
    const r = rig();
    const p = r.sup.summon(A);
    p.catch(() => {});
    await vi.waitFor(() => expect(waiting(r.statuses)).toHaveLength(1));
    const t0 = Date.now();
    await r.sup.stop(A);
    expect(Date.now() - t0).toBeLessThan(1_000);
    await expect(p).rejects.toThrow('SUMMON_CANCELLED');
    expect(r.statuses.at(-1)).toMatchObject({ kind: 'idle', endReason: 'user_stop' });
    expect(r.sup.isActive(A)).toBe(false);
    r.openWorld();
    await new Promise((res) => setTimeout(res, 50));
    expect(forkSpy).not.toHaveBeenCalled();
    expect(ended(r.events)).toEqual([expect.objectContaining({ outcome: 'cancelled', worldOpened: false })]);
    expect(r.onSummonFailure).not.toHaveBeenCalled();
  });

  it('gives up at the cap with the old error and one diagnostic', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = rig(60_000);
    const p = r.sup.summon(A);
    p.catch(() => {});
    await vi.waitFor(() => expect(waiting(r.statuses)).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(65_000);
    await expect(p).rejects.toThrow('LAN_NOT_OPEN');
    expect(r.statuses.at(-1)).toMatchObject({ kind: 'error', error: 'LAN_NOT_OPEN' });
    expect(r.onSummonFailure).toHaveBeenCalledTimes(1);
    expect(r.onSummonFailure.mock.calls[0][0]).toMatchObject({ phase: 'pre_gate', errorClass: 'LAN_NOT_OPEN' });
    expect(ended(r.events)).toEqual([expect.objectContaining({ outcome: 'gave_up', worldOpened: false })]);
    expect(forkSpy).not.toHaveBeenCalled();
  });
});

/** 261227: the paid skin starts at the launch and nothing waits for it. */
describe('Minecraft skin at launch (261227)', () => {
  const never = (): Promise<never> => new Promise(() => {});
  afterEach(() => {
    clearGameModulesForTests();
    skinSpy.mockReset();
  });
  /** The real Minecraft module, with this file's switchable world. */
  function useRealModule(isOpen: () => boolean): void {
    const mod = createMinecraftGameModule();
    registerGameModule({
      ...mod,
      getWorldState: () =>
        isOpen()
          ? { game: 'minecraft', kind: 'open', port: 25565, motd: 'w', lastSeenAt: Date.now() }
          : { game: 'minecraft', kind: 'closed' },
      getJoinTarget: () => (isOpen() ? { port: 25565, motd: 'w', mc_username: '', skinServerBaseUrl: null } : null),
    } as typeof mod);
  }

  it('world open: the skin starts and the bot is forked while it is still being made', async () => {
    skinSpy.mockImplementation(never);
    useRealModule(() => true);
    const r = rig();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect(skinSpy).toHaveBeenCalledWith(A);
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
  });

  it('no world yet: the skin starts when the wait does, not when the world opens', async () => {
    skinSpy.mockImplementation(never);
    let open = false;
    useRealModule(() => open);
    const r = rig();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(waiting(r.statuses)).toHaveLength(1));
    await vi.waitFor(() => expect(skinSpy).toHaveBeenCalledWith(A));
    expect(forkSpy).not.toHaveBeenCalled();
    open = true;
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
  });

  it('a skin step that throws does not stop the launch', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    skinSpy.mockRejectedValue(new Error('boom'));
    useRealModule(() => true);
    const r = rig();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    warn.mockRestore();
  });

  it('a launch refused before the world check (name already in the game) makes no skin', async () => {
    useRealModule(() => true);
    const r = rig();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    skinSpy.mockClear();
    getCharacterSpy.mockResolvedValue({ id: 'char-bbbb', name: 'Sui', username: 'Sui', persona: { source: 's', expanded: 'e' }, metadata: {} });
    await expect(r.sup.summon('char-bbbb')).rejects.toThrow();
    expect(skinSpy).not.toHaveBeenCalled();
  });
});

describe('live world closes (261130)', () => {
  async function live(r: ReturnType<typeof rig>) {
    r.openWorld();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1));
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    return fake;
  }
  const worldClosed = { type: 'error', error: 'LAN_NOT_OPEN', message: 'Lost connection to the LAN world', endReason: 'world_closed' };

  it('goes back to waiting and rejoins when the world opens again', async () => {
    const r = rig();
    const fake = await live(r);
    r.closeWorld();
    fake.emitPortMessage(worldClosed);
    expect(r.statuses.at(-1)).toMatchObject({ kind: 'connecting', stage: 'waiting_world' });
    const second = armFakeChild();
    fake.emitPortMessage({ type: 'summon-stopped', reason: 'error' });
    fake.emitExit(0);
    await vi.waitFor(() => expect(r.events.some((e) => e.phase === 'started')).toBe(true));
    expect(r.events[0]).toMatchObject({ phase: 'started', trigger: 'world_closed' });
    expect(r.sup.isActive(A)).toBe(true);
    // No terminal push in between: the player only ever sees "waiting".
    expect(r.statuses.some((s) => s.kind === 'error' || s.kind === 'idle')).toBe(false);

    r.openWorld();
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    second.emitPortMessage({ type: 'summon-ready' });
    await vi.waitFor(() =>
      expect(ended(r.events)).toEqual([expect.objectContaining({ outcome: 'joined', trigger: 'world_closed' })]),
    );
    expect(r.onSummonFailure).not.toHaveBeenCalled();
  });

  it('the rejoin tells the bot it is a rejoin, so it does not greet again (T595)', async () => {
    const r = rig();
    const fake = await live(r);
    fake.emitSpawn();
    await vi.waitFor(() => expect(fake.childPostMessage).toHaveBeenCalled());
    expect(fake.childPostMessage.mock.calls[0][0]).not.toHaveProperty('rejoin');
    r.closeWorld();
    fake.emitPortMessage(worldClosed);
    const second = armFakeChild();
    fake.emitPortMessage({ type: 'summon-stopped', reason: 'error' });
    fake.emitExit(0);
    await vi.waitFor(() => expect(r.events.some((e) => e.phase === 'started')).toBe(true));
    r.openWorld();
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    second.emitSpawn();
    await vi.waitFor(() => expect(second.childPostMessage).toHaveBeenCalled());
    expect(second.childPostMessage.mock.calls[0][0]).toMatchObject({ rejoin: 'world_reopened' });
    second.emitPortMessage({ type: 'summon-ready' });
  });

  it('a stop before the old bot exits ends the session, no rejoin', async () => {
    const r = rig();
    const fake = await live(r);
    r.closeWorld();
    fake.emitPortMessage(worldClosed);
    const stopping = r.sup.stop(A);
    fake.emitExit(0);
    await stopping;
    await new Promise((res) => setTimeout(res, 50));
    expect(r.statuses.at(-1)).toMatchObject({ kind: 'idle' });
    expect(r.events).toHaveLength(0);
    expect(r.sup.isActive(A)).toBe(false);
  });

  it('a stop during the rejoin wait cancels it', async () => {
    const r = rig();
    const fake = await live(r);
    r.closeWorld();
    fake.emitPortMessage(worldClosed);
    fake.emitExit(0);
    await vi.waitFor(() => expect(r.sup.isWaitingForWorld(A)).toBe(true));
    await r.sup.stop(A);
    expect(r.statuses.at(-1)).toMatchObject({ kind: 'idle', endReason: 'user_stop' });
    expect(ended(r.events)).toEqual([expect.objectContaining({ outcome: 'cancelled', trigger: 'world_closed' })]);
    expect(forkSpy).toHaveBeenCalledTimes(1);
  });

  it('a kick (not a closed world) still ends with the error', async () => {
    const r = rig();
    const fake = await live(r);
    fake.emitPortMessage({ type: 'error', error: 'LAN_NOT_OPEN', message: 'kicked', endReason: 'kicked' });
    fake.emitExit(0);
    await new Promise((res) => setTimeout(res, 50));
    expect(r.statuses.some((s) => s.kind === 'error' && s.error === 'LAN_NOT_OPEN')).toBe(true);
    expect(r.events).toHaveLength(0);
    expect(forkSpy).toHaveBeenCalledTimes(1);
  });

  it('quitting the app never rejoins', async () => {
    const r = rig();
    const fake = await live(r);
    r.closeWorld();
    const down = r.sup.shutdown();
    fake.emitPortMessage(worldClosed);
    fake.emitExit(0);
    await down;
    await new Promise((res) => setTimeout(res, 50));
    expect(r.events).toHaveLength(0);
    expect(forkSpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * 261213 (T684): a DST game paused in the Esc menu or map still heartbeats,
 * so every rejoin found the world "open", the new body sat in the frozen
 * world and the bot ended it as world_closed ~10 s later, forever. A session
 * that lived under 30 s without a word from its body (linkSilent) now makes
 * the next rejoin wait 5 s / 15 s / 45 s, and the 4th such end stops.
 */
describe('rejoin backoff after quick silent sessions (261213)', () => {
  const silentClose = {
    type: 'error', error: 'LAN_NOT_OPEN', message: 'Lost connection to the LAN world', endReason: 'world_closed', linkSilent: true,
  };
  /** The live session ends link-silent; returns the next fake child. */
  function silentEnd(fake: ReturnType<typeof armFakeChild>, close: Record<string, unknown> = silentClose) {
    fake.emitPortMessage(close);
    const next = armFakeChild();
    fake.emitExit(0);
    return next;
  }
  async function firstLive(r: ReturnType<typeof rig>) {
    r.openWorld(); // the paused world keeps reading open
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1));
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    return fake;
  }
  /** Advance past `ms` and expect the n-th fork only after it. */
  async function expectForkAfter(n: number, ms: number) {
    await vi.advanceTimersByTimeAsync(ms - 1_000);
    expect(forkSpy).toHaveBeenCalledTimes(n - 1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(forkSpy).toHaveBeenCalledTimes(n);
  }

  it('waits 5 s, 15 s, 45 s before the rejoins, then stops with the error and no fifth bot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = rig();
    let fake = await firstLive(r);
    for (const [n, backoff] of [[2, 5_000], [3, 15_000], [4, 45_000]] as const) {
      fake = silentEnd(fake);
      await expectForkAfter(n, backoff);
      fake.emitPortMessage({ type: 'summon-ready' });
    }
    // (the child armed here is the one the player's Play below forks)
    const again = silentEnd(fake);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(forkSpy).toHaveBeenCalledTimes(4);
    // Minecraft has no worldPausedError: the module's missing-world error.
    expect(r.statuses.at(-1)).toMatchObject({ kind: 'error', error: 'LAN_NOT_OPEN' });
    expect(r.sup.isActive(A)).toBe(false);
    // QA bug 1: a world that is there but never ticks is not a summon failure.
    expect(r.onSummonFailure).not.toHaveBeenCalled();

    // The player's own Play starts clean: no backoff carried over.
    const p2 = r.sup.summon(A);
    await vi.advanceTimersByTimeAsync(500);
    expect(forkSpy).toHaveBeenCalledTimes(5);
    again.emitPortMessage({ type: 'summon-ready' });
    await p2;
  });

  it("the player's Play during a backoff wait looks for the world now (QA bug 3)", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = rig();
    let fake = await firstLive(r);
    fake = silentEnd(fake);
    await vi.advanceTimersByTimeAsync(5_000 + 1_000);
    expect(forkSpy).toHaveBeenCalledTimes(2);
    fake.emitPortMessage({ type: 'summon-ready' });
    fake = silentEnd(fake); // streak 2: a 15 s wait
    await vi.advanceTimersByTimeAsync(1_000);
    expect(forkSpy).toHaveBeenCalledTimes(2);
    const play = r.sup.summon(A);
    await vi.advanceTimersByTimeAsync(500);
    expect(forkSpy).toHaveBeenCalledTimes(3);
    fake.emitPortMessage({ type: 'summon-ready' });
    await play;
    // ...and the streak is gone: the next quick end waits 5 s again.
    silentEnd(fake);
    await expectForkAfter(4, 5_000);
  });

  it('a session that lived 30 s (or whose body talked) rejoins at once and resets the streak', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = rig();
    let fake = await firstLive(r);
    fake = silentEnd(fake); // streak 1: 5 s
    await expectForkAfter(2, 5_000);
    fake.emitPortMessage({ type: 'summon-ready' });
    await vi.advanceTimersByTimeAsync(40_000); // a real session
    fake = silentEnd(fake);
    await vi.advanceTimersByTimeAsync(500);
    expect(forkSpy).toHaveBeenCalledTimes(3); // no backoff
    fake.emitPortMessage({ type: 'summon-ready' });
    fake = silentEnd(fake, { ...silentClose, linkSilent: false }); // short, but the body talked
    await vi.advanceTimersByTimeAsync(500);
    expect(forkSpy).toHaveBeenCalledTimes(4);
    fake.emitPortMessage({ type: 'summon-ready' });
    fake = silentEnd(fake); // streak starts over at 5 s, not 15 s
    await expectForkAfter(5, 5_000);
  });
});

/**
 * 261213 (T684, item 3): PostHog showed what looked like two bodies for one
 * character after a rejoin. These pin that the supervisor never forks two
 * bots for one character across a world-closed rejoin.
 */
describe('one rejoin per character (261213)', () => {
  async function live(r: ReturnType<typeof rig>) {
    r.openWorld();
    const fake = armFakeChild();
    const p = r.sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1));
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    return fake;
  }
  const worldClosed = { type: 'error', error: 'LAN_NOT_OPEN', message: 'Lost connection to the LAN world', endReason: 'world_closed' };

  it('two world-closed errors from one bot start one rejoin', async () => {
    const r = rig();
    const fake = await live(r);
    r.closeWorld();
    fake.emitPortMessage(worldClosed);
    fake.emitPortMessage(worldClosed);
    const second = armFakeChild();
    armFakeChild(); // a would-be third bot, never expected
    fake.emitExit(0);
    await vi.waitFor(() => expect(r.events.filter((e) => e.phase === 'started')).toHaveLength(1));
    r.openWorld();
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    second.emitPortMessage({ type: 'summon-ready' });
    await new Promise((res) => setTimeout(res, 2_500));
    expect(forkSpy).toHaveBeenCalledTimes(2);
  });

  it("the player's Play during the rejoin wait joins that wait (one bot)", async () => {
    const r = rig();
    const fake = await live(r);
    r.closeWorld();
    fake.emitPortMessage(worldClosed);
    const second = armFakeChild();
    armFakeChild();
    fake.emitExit(0);
    await vi.waitFor(() => expect(r.sup.isWaitingForWorld(A)).toBe(true));
    const manual = r.sup.summon(A, 'minecraft');
    r.openWorld();
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    second.emitPortMessage({ type: 'summon-ready' });
    await manual;
    await new Promise((res) => setTimeout(res, 2_500));
    expect(forkSpy).toHaveBeenCalledTimes(2);
  });

  it("the player's Play between the world-closed error and the old bot's exit starts no second bot", async () => {
    const r = rig();
    const fake = await live(r);
    fake.emitPortMessage(worldClosed); // the world still reads open (the DST pause case)
    const second = armFakeChild();
    armFakeChild();
    const manual = r.sup.summon(A, 'minecraft');
    manual.catch(() => {});
    fake.emitExit(0);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    second.emitPortMessage({ type: 'summon-ready' });
    await new Promise((res) => setTimeout(res, 2_500));
    expect(forkSpy).toHaveBeenCalledTimes(2);
  });
});

describe('dst-session port message (261213)', () => {
  it('goes to onDstSession raw and is not a status', async () => {
    const onDstSession = vi.fn();
    const statuses: Status[] = [];
    const sup = createBotSupervisor({
      getLanPort: () => 25565,
      sendStatus: (s) => statuses.push(s as Status),
      sendLog: vi.fn(),
      getSkinServerBaseUrl: () => null,
      cloudOverLimit: vi.fn(async () => false),
      emitHardStop: vi.fn(),
      onDstSession,
    });
    const fake = armFakeChild();
    const p = sup.summon(A);
    await vi.waitFor(() => expect(forkSpy).toHaveBeenCalledTimes(1));
    fake.emitPortMessage({ type: 'summon-ready' });
    await p;
    const before = statuses.length;
    const msg = { type: 'dst-session', run: 'r1', linkActive: true, pausedMs: 0, pauses: 0 };
    fake.emitPortMessage(msg);
    expect(onDstSession).toHaveBeenCalledWith(A, msg);
    expect(statuses).toHaveLength(before);
  });
});
