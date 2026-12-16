import { describe, expect, it } from 'vitest';
import { createEventLooks, sameEventAs, type EventLookInfo, type EventLookReason } from './eventLooks';

function harness(opts: { allow?: boolean; gapLeft?: (b: { reason: EventLookReason; big: boolean }) => number } = {}) {
  let t = 0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let nextId = 1;
  const looks: Array<[number, EventLookReason]> = [];
  const gate = { allow: opts.allow ?? true };
  const ev = createEventLooks({
    onLook: (r) => {
      if (!gate.allow) return false;
      looks.push([t, r]);
      return true;
    },
    gapLeftMs: opts.gapLeft,
    gainDelayMs: 2_000,
    hudSettleMs: 700,
    burstMaxMs: 4_000,
    coalesceMs: 1_500,
    deferMaxMs: 10_000,
    retryMs: 1_000,
    now: () => t,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number): void => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      t = next.at;
      next.fn();
    }
    t = end;
  };
  return { ev, looks, advance, gate, now: () => t };
}

describe('event looks (261213, QA R3-R5)', () => {
  it('takes the gain look after the delay, so the banner after the bang is in frame', () => {
    const h = harness();
    h.ev.gain();
    h.advance(1_900);
    expect(h.looks).toHaveLength(0);
    h.advance(200);
    expect(h.looks).toEqual([[2_000, 'gain']]);
  });

  it('a HUD event while a gain look waits makes it one HUD look, a settle time after the banner', () => {
    const h = harness();
    h.ev.gain();
    h.advance(600);
    h.ev.hud();
    h.advance(3_000);
    expect(h.looks).toEqual([[1_300, 'hud']]);
  });

  it('a trigger of the same kind in the same place just after a look is that look’s event', () => {
    const h = harness();
    h.ev.hud({ block: 19 });
    h.advance(700);
    expect(h.looks).toHaveLength(1);
    h.advance(500);
    h.ev.hud({ block: 20 }); // the banner still filling in, next block over
    h.advance(5_000);
    expect(h.looks).toHaveLength(1);
    // A bang right after a bang look is the same, too.
    h.ev.gain();
    h.advance(2_000);
    expect(h.looks).toHaveLength(2);
    h.advance(300);
    h.ev.gain();
    h.advance(5_000);
    expect(h.looks).toHaveLength(2);
  });

  // 261213e (QA5 should-fix 4): br-storm lost a kill 0.2 s after a look at
  // the storm banner.
  it('a trigger of another kind or in another region just after a look is a new event', () => {
    const h = harness();
    h.ev.hud({ block: 27, big: true }); // storm banner, middle
    h.advance(700);
    expect(h.looks).toHaveLength(1);
    h.advance(200);
    h.ev.hud({ block: 7 }); // kill feed, top right
    h.advance(1_000);
    expect(h.looks).toHaveLength(2);
    h.advance(300);
    h.ev.gain(); // a different kind after a HUD look
    h.advance(2_500);
    expect(h.looks).toHaveLength(3);
  });

  it('a cancelled look never fires', () => {
    const h = harness();
    h.ev.gain();
    h.ev.cancel();
    h.advance(5_000);
    expect(h.looks).toHaveLength(0);
    expect(h.ev.pending()).toBe(false);
  });

  it('when the caller declines (the player is talking) the burst is gone', () => {
    const h = harness({ allow: false });
    h.ev.hud();
    h.advance(1_000);
    h.gate.allow = true;
    h.advance(5_000);
    expect(h.looks).toHaveLength(0);
  });
});

describe('event bursts (261213b, QA2 multi-kills)', () => {
  it('a run of HUD fires is one look after the newest, so the grid holds the whole run', () => {
    const h = harness();
    h.ev.hud();
    h.advance(500);
    h.ev.hud();
    h.advance(500);
    h.ev.hud();
    h.advance(3_000);
    expect(h.looks).toEqual([[1_700, 'hud']]);
  });

  it('but never later than the burst cap after its first trigger', () => {
    const h = harness();
    h.ev.gain();
    for (let i = 0; i < 6; i++) {
      h.advance(900);
      h.ev.gain();
    }
    h.advance(5_000);
    expect(h.looks).toEqual([[4_000, 'gain']]);
  });
});

describe('deferred, not dropped (261213b, QA2 item 3)', () => {
  it('waits out the speak gap instead of firing into it', () => {
    const h = harness({ gapLeft: () => 6_000 - h.now() });
    h.ev.hud();
    h.advance(5_000);
    expect(h.looks).toHaveLength(0);
    h.advance(1_500);
    expect(h.looks).toEqual([[6_000, 'hud']]);
  });

  it('drops a burst whose newest trigger would be too old by the time the gap opens', () => {
    const h = harness({ gapLeft: () => 12_000 - h.now() });
    h.ev.hud();
    h.advance(20_000);
    expect(h.looks).toHaveLength(0);
    expect(h.ev.pending()).toBe(false);
  });

  it('a look main called busy is taken again with a fresh grid', () => {
    const h = harness();
    h.ev.hud();
    h.advance(700);
    expect(h.looks).toHaveLength(1);
    h.ev.refused();
    h.advance(900);
    expect(h.looks).toHaveLength(1);
    h.advance(200);
    expect(h.looks).toEqual([
      [700, 'hud'],
      [1_700, 'hud'],
    ]);
  });

  it('a refused look merges into a burst that started meanwhile, keeping its age', () => {
    const h = harness();
    h.ev.gain();
    h.advance(2_000);
    expect(h.looks).toEqual([[2_000, 'gain']]);
    h.advance(1_600);
    h.ev.hud();
    h.ev.refused();
    h.advance(3_000);
    // One look for both, at the HUD settle (the merged burst is not older than its cap).
    expect(h.looks).toEqual([
      [2_000, 'gain'],
      [4_300, 'hud'],
    ]);
  });

  it('gives up on a refused look once its trigger is too old', () => {
    const h = harness();
    h.ev.hud();
    for (let i = 0; i < 12; i++) {
      h.advance(1_000);
      h.ev.refused();
    }
    h.advance(5_000);
    // Retries every second until the trigger at 0 is over 10 s old.
    expect(h.looks.length).toBeLessThanOrEqual(11);
    expect(h.looks[h.looks.length - 1][0]).toBeLessThanOrEqual(10_000);
    expect(h.ev.pending()).toBe(false);
  });

  it('a refusal with no look behind it does nothing', () => {
    const h = harness();
    h.ev.refused();
    h.advance(5_000);
    expect(h.looks).toHaveLength(0);
  });
});

describe('event time (261213b)', () => {
  it('hands the burst newest trigger to the look, for main to tell news from covered', () => {
    let t = 0;
    const seen: number[] = [];
    const timers: Array<{ at: number; fn: () => void }> = [];
    const ev = createEventLooks({
      onLook: (_r, eventAt) => {
        seen.push(eventAt);
        return true;
      },
      hudSettleMs: 700,
      now: () => t,
      setTimer: (fn, ms) => timers.push({ at: t + ms, fn }),
      clearTimer: () => timers.splice(0),
    });
    ev.hud();
    t = 400;
    ev.hud();
    const next = timers.shift()!;
    t = next.at;
    next.fn();
    expect(seen).toEqual([400]);
  });
});

describe('what a look knows about its burst (261213c, QA3 must-fix 2)', () => {
  it('a burst is a banner when any of its HUD fires was, and lists the blocks', () => {
    let t = 0;
    const seen: EventLookInfo[] = [];
    const timers: Array<{ at: number; fn: () => void }> = [];
    const ev = createEventLooks({
      onLook: (_r, _at, info) => {
        seen.push(info);
        return true;
      },
      hudSettleMs: 700,
      now: () => t,
      setTimer: (fn, ms) => timers.push({ at: t + ms, fn }),
      clearTimer: () => timers.splice(0),
    });
    ev.gain();
    t = 100;
    ev.hud({ block: 40, big: false });
    t = 300;
    ev.hud({ block: 19, big: true });
    ev.hud({ block: 19 });
    const next = timers.shift()!;
    t = next.at;
    next.fn();
    expect(seen).toEqual([{ big: true, blocks: [40, 19], gain: true }]);
  });

  it('a look that waits for the player (folded into the gap) still happens after', () => {
    const floor = { holding: true };
    const h = harness({ gapLeft: () => (floor.holding ? 750 : 0) });
    h.ev.hud();
    h.advance(3_000);
    expect(h.looks).toHaveLength(0);
    floor.holding = false;
    h.advance(1_500);
    expect(h.looks).toHaveLength(1);
  });

  it('asks the gap for the burst it is about, so a banner waits the short one (261213d)', () => {
    const asked: Array<{ reason: EventLookReason; big: boolean }> = [];
    const h = harness({
      gapLeft: ((b: { reason: EventLookReason; big: boolean }) => {
        asked.push(b);
        return b.big ? 0 : 5_000;
      }),
    });
    h.ev.hud({ block: 3, big: true });
    h.advance(1_000);
    expect(h.looks).toHaveLength(1);
    expect(asked.some((b) => b.big && b.reason === 'hud')).toBe(true);
    h.advance(2_000);
    h.ev.hud({ block: 30 });
    h.advance(1_000);
    expect(h.looks).toHaveLength(1);
  });
});

describe('sameEventAs (261213e)', () => {
  const look = { gain: false, blocks: [27], hudAnywhere: false };
  it('is the same event only for the same kind in the same region', () => {
    expect(sameEventAs(look, 'hud', { block: 28 })).toBe(true);
    expect(sameEventAs(look, 'hud', { block: 36 })).toBe(true);
    expect(sameEventAs(look, 'hud', { block: 7 })).toBe(false);
    expect(sameEventAs(look, 'gain')).toBe(false);
    expect(sameEventAs({ ...look, gain: true }, 'gain')).toBe(true);
    expect(sameEventAs({ gain: true, blocks: [], hudAnywhere: false }, 'hud', { block: 3 })).toBe(false);
  });
});

describe('burstCapClass (261214, QA6 fix-next 2)', () => {
  it("matches main's eventCapClass for the tick the controller sends", async () => {
    const { burstCapClass, burstIsBig } = await import('./eventLooks');
    const { eventCapClass, isBigEvent } = await import('../../../../main/backseat/eventGate');
    for (const reason of ['gain', 'hud'] as const) {
      for (const big of [false, true]) {
        for (const gain of [false, true]) {
          // What captureController.eventLook sends for this burst.
          const tick = {
            kind: 'jolt' as const,
            joltReason: reason,
            ...(big ? { eventBig: true } : {}),
            ...(reason === 'hud' && gain ? { eventGain: true } : {}),
          };
          expect(burstCapClass({ reason, big, gain })).toBe(eventCapClass(tick));
          expect(burstIsBig({ reason, big, gain })).toBe(isBigEvent(tick));
        }
      }
    }
  });
});
