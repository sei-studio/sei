/**
 * 261213 (T684): the runtime's world query. Its body link went silent; main
 * answers from the watcher's heartbeat: fresh = open (a paused game), stale =
 * closed. `paused` passes through from helper 0.3.7+.
 */
import { describe, expect, it, vi } from 'vitest';
import { handleDstPortMessage } from './listenGlue';
import type { DstHeartbeat } from '../../../shared/dstIpc';

function args(hb: Partial<DstHeartbeat> | null | (() => never)) {
  const reply = vi.fn();
  const module = {
    setSummonOffer: vi.fn(async () => ({ ok: true })),
    watcherDst: { latestHeartbeat: typeof hb === 'function' ? hb : () => hb as DstHeartbeat | null },
  };
  return { reply, a: { module: module as never, characterId: 'c1', data: { type: 'dst-world-query' }, reply, warn: vi.fn() } };
}

describe('handleDstPortMessage: dst-world-query', () => {
  it('a fresh heartbeat that still reports the body answers open', async () => {
    const { reply, a } = args({ bot: 118466 } as Partial<DstHeartbeat>);
    expect(await handleDstPortMessage(a)).toBe(true);
    expect(reply).toHaveBeenCalledWith({ type: 'dst-world', open: true });
  });

  it('a fresh heartbeat without the body answers closed (an old helper lost the body silently)', async () => {
    const { reply, a } = args({ players: [] } as Partial<DstHeartbeat>);
    await handleDstPortMessage(a);
    expect(reply).toHaveBeenCalledWith({ type: 'dst-world', open: false });
  });

  it('a stale heartbeat (null) answers closed', async () => {
    const { reply, a } = args(null);
    await handleDstPortMessage(a);
    expect(reply).toHaveBeenCalledWith({ type: 'dst-world', open: false });
  });

  it("passes the helper's paused flag through", async () => {
    const { reply, a } = args({ bot: 1, paused: true } as Partial<DstHeartbeat>);
    await handleDstPortMessage(a);
    expect(reply).toHaveBeenCalledWith({ type: 'dst-world', open: true, paused: true });
  });

  it('a throwing watcher or no module answers closed, never throws', async () => {
    const { reply, a } = args(() => { throw new Error('boom'); });
    await handleDstPortMessage(a);
    expect(reply).toHaveBeenCalledWith({ type: 'dst-world', open: false });
    const reply2 = vi.fn();
    expect(await handleDstPortMessage({ module: null, characterId: 'c1', data: { type: 'dst-world-query' }, reply: reply2, warn: vi.fn() })).toBe(true);
    expect(reply2).toHaveBeenCalledWith({ type: 'dst-world', open: false });
  });
});
