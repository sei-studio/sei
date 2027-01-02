/**
 * 261227: opening the Minecraft launch panel makes no paid skin; the Launch
 * press does. No DOM library in this repo, so the panel's hook runs on a
 * minimal React dispatcher: state in an array, effects run during render.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as React from 'react';

const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  effects: [] as Array<{ deps: unknown[]; cleanup?: () => void }>,
  effectAt: 0,
  sei: {
    ensureSkin: vi.fn(),
    skinProgress: vi.fn(),
    summon: vi.fn(async () => {}),
    getConfig: vi.fn(async () => ({})),
    getCharacter: vi.fn(async () => null),
    track: vi.fn(),
    lanCheckNow: vi.fn(),
  },
}));
vi.mock('./ipcClient', () => ({ sei: h.sei }));

const dispatcher = {
  useState: (init: unknown) => {
    const i = h.at++;
    if (!(i in h.slots)) h.slots[i] = init;
    return [
      h.slots[i],
      (v: unknown) => {
        h.slots[i] = typeof v === 'function' ? (v as (c: unknown) => unknown)(h.slots[i]) : v;
      },
    ];
  },
  useRef: (init: unknown) => {
    const i = h.at++;
    if (!(i in h.slots)) h.slots[i] = { current: init };
    return h.slots[i];
  },
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => {
    const i = h.effectAt++;
    const prev = h.effects[i];
    if (prev && prev.deps.every((d, k) => d === deps[k])) return;
    prev?.cleanup?.();
    h.effects[i] = { deps };
    h.effects[i].cleanup = fn() ?? undefined;
  },
  // How zustand reads its stores.
  useSyncExternalStore: (_sub: unknown, snap: () => unknown) => snap(),
  useCallback: (f: unknown) => f,
  useDebugValue: () => {},
};
const internals = (React as unknown as Record<string, { H: unknown }>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const { useMinecraftSkinPrep } = await import('./skinGeneration');
const { summonFlows } = await import('./summonFlow');
const { useUiStore } = await import('./stores/useUiStore');
const { useDataStore } = await import('./stores/useDataStore');

const ID = '550e8400-e29b-41d4-a716-446655440000';
const render = (): ReturnType<typeof useMinecraftSkinPrep> => {
  h.at = 0;
  h.effectAt = 0;
  internals.H = dispatcher;
  try {
    return useMinecraftSkinPrep(ID);
  } finally {
    internals.H = null;
  }
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  h.slots = [];
  h.effects = [];
  for (const f of Object.values(h.sei)) f.mockClear();
  h.sei.ensureSkin.mockResolvedValue({ outcome: 'generated', skin: null });
  h.sei.skinProgress.mockResolvedValue({ outcome: 'skipped', skin: null });
  h.sei.lanCheckNow.mockResolvedValue({ kind: 'closed' });
  useDataStore.setState({
    summons: {},
    characters: [{ id: ID, name: 'Nova', kind: 'unique', is_default: false, owner: null, metadata: { skin_pending: true } }],
  } as never);
  useUiStore.setState({ pendingSummonId: null } as never);
});
afterEach(() => {
  vi.useRealTimers();
  for (const e of h.effects) e?.cleanup?.();
});

describe('opening the launch panel', () => {
  it('makes no skin and shows no progress line', async () => {
    render();
    await settle();
    expect(render()).toEqual({ kind: 'idle' });
    expect(h.sei.ensureSkin).not.toHaveBeenCalled();
    expect(h.sei.skinProgress).toHaveBeenCalledTimes(1);
  });

  it('after Launch it asks again, says a skin is being made, then clears', async () => {
    vi.useFakeTimers();
    render();
    await vi.advanceTimersByTimeAsync(0);
    let done!: (r: unknown) => void;
    h.sei.skinProgress.mockReturnValue(new Promise((r) => (done = r)));
    useDataStore.setState({ summons: { [ID]: { kind: 'connecting', characterId: ID, stage: 'starting' } } } as never);
    render();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(render()).toEqual({ kind: 'running' });
    done({ outcome: 'generated', skin: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(render()).toEqual({ kind: 'done', outcome: 'generated' });
    expect(h.sei.ensureSkin).not.toHaveBeenCalled();
  });

  it('a failure is reported on the panel, not left as progress', async () => {
    h.sei.skinProgress.mockResolvedValue({ outcome: 'insufficient_credits', skin: null });
    render();
    await settle();
    expect(render()).toEqual({ kind: 'done', outcome: 'insufficient_credits' });
  });
});

describe('pressing Launch', () => {
  it('with no open world: one skin request, and the attempt is parked at once', async () => {
    h.sei.ensureSkin.mockReturnValue(new Promise(() => {}));
    await summonFlows.minecraft.attempt(ID);
    expect(h.sei.ensureSkin).toHaveBeenCalledTimes(1);
    expect(h.sei.ensureSkin).toHaveBeenCalledWith(ID);
    expect(useUiStore.getState().pendingSummonId).toBe(ID);
    expect(h.sei.summon).not.toHaveBeenCalled();
  });

  it('with an open world the summon goes out; main starts the skin', async () => {
    h.sei.lanCheckNow.mockResolvedValue({
      kind: 'open',
      port: 1,
      motd: '',
      host: { client: 'fabric', forgeModCount: null, seiSkinMod: true, otherModCount: 0 },
    });
    await summonFlows.minecraft.attempt(ID);
    expect(h.sei.summon).toHaveBeenCalledWith(ID, 'minecraft');
    expect(h.sei.ensureSkin).not.toHaveBeenCalled();
  });
});
