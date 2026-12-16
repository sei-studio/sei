/**
 * 261216 (T698): the renderer side of the pushed tick outcome. A look gets
 * its outcome when main pushes it; a push nobody waits for (late, unknown,
 * duplicate) is ignored; a missing one resolves undefined, as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TICK_OUTCOME_MAX_WAIT_MS } from '../../../../shared/backseatIpc';
import { createTickOutcomes, type TickOutcomeResult } from './tickOutcomes';

let n = 0;
const newId = (): string => `t${++n}`;

/** Settled state of a promise without awaiting it. */
async function peek(p: Promise<TickOutcomeResult>): Promise<{ done: boolean; value?: TickOutcomeResult }> {
  const marker = Symbol('pending');
  const v = await Promise.race([p, Promise.resolve(marker)]);
  return v === marker ? { done: false } : { done: true, value: v as TickOutcomeResult };
}

describe('createTickOutcomes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves a look with the outcome pushed for its id', async () => {
    const reg = createTickOutcomes({ newId });
    const a = reg.expect();
    const b = reg.expect();
    expect(reg.pending()).toBe(2);
    // Out of order: b's turn ends first.
    expect(reg.settle(b.tickId, 'spoke')).toBe(true);
    expect(await peek(a.outcome)).toEqual({ done: false });
    expect(await b.outcome).toBe('spoke');
    expect(reg.settle(a.tickId, 'busy')).toBe(true);
    expect(await a.outcome).toBe('busy');
    expect(reg.pending()).toBe(0);
    expect(reg.counts).toEqual({ arrived: 2, timedOut: 0, ignored: 0 });
  });

  it('ignores a push for an unknown id and a second push for the same id', async () => {
    const reg = createTickOutcomes({ newId });
    const a = reg.expect();
    expect(reg.settle('not-a-tick-of-ours', 'spoke')).toBe(false);
    expect(await peek(a.outcome)).toEqual({ done: false });
    expect(reg.settle(a.tickId, 'silent')).toBe(true);
    expect(reg.settle(a.tickId, 'spoke')).toBe(false);
    expect(await a.outcome).toBe('silent');
    expect(reg.counts).toEqual({ arrived: 1, timedOut: 0, ignored: 2 });
  });

  it('gives up after TICK_OUTCOME_MAX_WAIT_MS and ignores the late push', async () => {
    const reg = createTickOutcomes({ newId });
    const a = reg.expect();
    await vi.advanceTimersByTimeAsync(TICK_OUTCOME_MAX_WAIT_MS - 1);
    expect(await peek(a.outcome)).toEqual({ done: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(await a.outcome).toBeUndefined();
    expect(reg.settle(a.tickId, 'busy')).toBe(false);
    expect(reg.pending()).toBe(0);
    expect(reg.counts).toEqual({ arrived: 0, timedOut: 1, ignored: 1 });
  });

  it('a push that lands in time clears its timer', async () => {
    const reg = createTickOutcomes({ newId });
    const a = reg.expect();
    reg.settle(a.tickId, 'spoke');
    await vi.advanceTimersByTimeAsync(TICK_OUTCOME_MAX_WAIT_MS * 2);
    expect(reg.counts.timedOut).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clear() (capture stopped) resolves every waiting look with undefined; later pushes are ignored', async () => {
    const reg = createTickOutcomes({ newId });
    const a = reg.expect();
    const b = reg.expect();
    reg.clear();
    expect(await a.outcome).toBeUndefined();
    expect(await b.outcome).toBeUndefined();
    expect(reg.settle(a.tickId, 'spoke')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('abandon() resolves one look with what the send itself answered', async () => {
    const reg = createTickOutcomes({ newId });
    const a = reg.expect();
    const b = reg.expect();
    reg.abandon(a.tickId, 'failed');
    expect(await a.outcome).toBe('failed');
    expect(await peek(b.outcome)).toEqual({ done: false });
    expect(reg.settle(a.tickId, 'spoke')).toBe(false);
  });

  it('never blocks the caller: expect() is synchronous and a send flow with an immediate ack carries on', async () => {
    const reg = createTickOutcomes({ newId });
    const log: string[] = [];
    // The shape captureController.sendLook has: send (main acks at once),
    // then only the look's own task waits for the push.
    const ipc = async (): Promise<undefined> => undefined;
    const look = (async () => {
      const { tickId, outcome } = reg.expect();
      const ack = await ipc();
      log.push('acked');
      if (ack !== undefined) reg.abandon(tickId, ack);
      const o = await outcome;
      log.push(`outcome ${o}`);
      return tickId;
    })();
    // The capture loop keeps running while the turn is still in flight.
    await vi.advanceTimersByTimeAsync(5_000);
    log.push('capture tick');
    expect(log).toEqual(['acked', 'capture tick']);
    expect(reg.pending()).toBe(1);
    reg.settle('t' + n, 'busy');
    await look;
    expect(log).toEqual(['acked', 'capture tick', 'outcome busy']);
  });

  it('uses crypto.randomUUID ids by default', () => {
    const reg = createTickOutcomes();
    const { tickId } = reg.expect();
    expect(tickId).toMatch(/^[0-9a-f-]{36}$/);
    reg.clear();
  });
});
