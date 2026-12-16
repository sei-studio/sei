/**
 * Matching main's tick outcome pushes to the looks that asked (261216, T698).
 *
 * Main answers every tick but the opening look at once, so a turn never holds
 * up capture (main/backseat/tickReply.ts). An event or switch look still has
 * to know how it went: 'busy' means take it again shortly, 'spoke' feeds the
 * event-cap mirror, 'silent' on a small HUD look marks that region routine.
 * So such a look is sent with a fresh `tickId`, and main pushes
 * `backseat:tick-outcome` with that id when the turn is over.
 *
 * The look's own task (never the capture loop) awaits `outcome`. It resolves
 * with the pushed outcome, or with undefined when none came within
 * TICK_OUTCOME_MAX_WAIT_MS or capture stopped: the same as before this
 * existed, when every look acted as if no outcome came. A push for an id that
 * is unknown, already settled or given up on is ignored, so a late or
 * duplicate push never acts on a look that has moved on.
 */
import { TICK_OUTCOME_MAX_WAIT_MS, type BackseatTickOutcome } from '../../../../shared/backseatIpc';

export type TickOutcomeResult = BackseatTickOutcome | undefined;

export interface TickOutcomes {
  /** A new id to send on the tick, and its outcome once main pushes it. */
  expect(): { tickId: string; outcome: Promise<TickOutcomeResult> };
  /** Main's push. False when nobody is waiting for that id any more. */
  settle(tickId: string, outcome: BackseatTickOutcome): boolean;
  /** Stop waiting for one tick and resolve it with `outcome` (the send
   *  failed, or main answered the outcome inline). */
  abandon(tickId: string, outcome?: TickOutcomeResult): void;
  /** Stop waiting for all of them (capture stopped). */
  clear(): void;
  /** How many outcomes are still awaited. */
  pending(): number;
  /** Counts for the perf log: pushes matched, given up on (timeout), and
   *  pushes ignored (late, unknown or duplicate). */
  readonly counts: { arrived: number; timedOut: number; ignored: number };
}

export function createTickOutcomes(opts: {
  maxWaitMs?: number;
  newId?: () => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  log?: (line: string) => void;
} = {}): TickOutcomes {
  const maxWait = opts.maxWaitMs ?? TICK_OUTCOME_MAX_WAIT_MS;
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const setT: (fn: () => void, ms: number) => unknown = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT: (id: unknown) => void = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const log = opts.log ?? (() => {});
  const waiting = new Map<string, { resolve: (o: TickOutcomeResult) => void; timer: unknown }>();
  const counts = { arrived: 0, timedOut: 0, ignored: 0 };

  const finish = (tickId: string, outcome: TickOutcomeResult): boolean => {
    const w = waiting.get(tickId);
    if (!w) return false;
    waiting.delete(tickId);
    clearT(w.timer);
    w.resolve(outcome);
    return true;
  };

  return {
    expect() {
      const tickId = newId();
      let resolve!: (o: TickOutcomeResult) => void;
      const outcome = new Promise<TickOutcomeResult>((r) => (resolve = r));
      const timer = setT(() => {
        if (!waiting.has(tickId)) return;
        counts.timedOut++;
        log(`tick outcome not back after ${Math.round(maxWait / 1000)}s: going on without it`);
        finish(tickId, undefined);
      }, maxWait);
      waiting.set(tickId, { resolve, timer });
      return { tickId, outcome };
    },
    settle(tickId, outcome) {
      if (finish(tickId, outcome)) {
        counts.arrived++;
        return true;
      }
      counts.ignored++;
      return false;
    },
    abandon(tickId, outcome) {
      finish(tickId, outcome);
    },
    clear() {
      for (const id of [...waiting.keys()]) finish(id, undefined);
    },
    pending: () => waiting.size,
    counts,
  };
}
