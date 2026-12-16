/**
 * 261216 (T698): main answers a non-start tick at once and pushes its outcome
 * when the turn is over, tagged with the tick's id; the opening look keeps
 * its inline outcome.
 */
import { describe, expect, it, vi } from 'vitest';
import type { BackseatTickOutcome, BackseatTickOutcomePush } from '../../shared/backseatIpc';
import { replyToTick } from './tickReply';

const ID = '11111111-1111-4111-8111-111111111111';

function deferred(): { promise: Promise<BackseatTickOutcome>; resolve: (o: BackseatTickOutcome) => void; reject: (e: unknown) => void } {
  let resolve!: (o: BackseatTickOutcome) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<BackseatTickOutcome>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('replyToTick', () => {
  it('answers an event tick at once, before its turn is over, then pushes the outcome with its id', async () => {
    const turn = deferred();
    const pushes: BackseatTickOutcomePush[] = [];
    const reply = await replyToTick({ kind: 'jolt', characterId: 'c1', tickId: ID }, () => turn.promise, (o) => pushes.push(o));
    // The renderer got its answer while the turn is still running.
    expect(reply).toBeUndefined();
    expect(pushes).toEqual([]);
    turn.resolve('busy');
    await vi.waitFor(() => expect(pushes).toEqual([{ characterId: 'c1', tickId: ID, outcome: 'busy' }]));
  });

  it('never waits on a turn that never ends', async () => {
    const push = vi.fn();
    const reply = await replyToTick({ kind: 'jolt', characterId: 'c1', tickId: ID }, () => new Promise(() => {}), push);
    expect(reply).toBeUndefined();
    expect(push).not.toHaveBeenCalled();
  });

  it('pushes nothing for a tick sent without an id (idle looks, the player)', async () => {
    const push = vi.fn();
    const run = vi.fn(async (): Promise<BackseatTickOutcome> => 'spoke');
    expect(await replyToTick({ kind: 'idle', characterId: 'c1' }, run, push)).toBeUndefined();
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(push).not.toHaveBeenCalled();
  });

  it('a failed turn is pushed as failed, and a push that throws stays contained', async () => {
    const turn = deferred();
    const push = vi.fn(() => {
      throw new Error('Object has been destroyed');
    });
    const reply = await replyToTick({ kind: 'jolt', characterId: 'c1', tickId: ID }, () => turn.promise, push);
    expect(reply).toBeUndefined();
    turn.reject(new Error('network'));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith({ characterId: 'c1', tickId: ID, outcome: 'failed' }));
  });

  it('the opening look still answers inline with its outcome and pushes nothing', async () => {
    const push = vi.fn();
    expect(await replyToTick({ kind: 'start', characterId: 'c1', tickId: ID }, async () => 'silent', push)).toBe('silent');
    expect(await replyToTick({ kind: 'start', characterId: 'c1' }, () => Promise.reject(new Error('x')), push)).toBe('failed');
    expect(push).not.toHaveBeenCalled();
  });
});
