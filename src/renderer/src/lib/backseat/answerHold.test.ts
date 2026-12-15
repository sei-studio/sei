/**
 * 261215 (backseat QA8): a look behind her answer is held (a banner) or not
 * taken at all (anything else), and a held banner gets exactly one fresh
 * look as the answer ends, unless the player has spoken since.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ANSWER_DEFER_LEFT_MS,
  ANSWER_PENDING_MAX_MS,
  createAnswerHold,
  FOLLOW_UP_LEAD_MS,
  FOLLOW_UP_MAX_TRIES,
  followsUp,
  type HeldMoment,
} from './answerHold';
import { createStaleGate, QUEUED_LINE_MAX_AGE_MS } from './staleGate';
import { createAudioQueue } from '../voice/audioQueue';
import type { EventLookInfo } from './eventLooks';

const BANNER: EventLookInfo = { big: true, blocks: [27], gain: true };
const QUIET_BANNER: EventLookInfo = { big: true, blocks: [27], gain: false };
const LOUD: EventLookInfo = { big: false, blocks: [], gain: true };
const SMALL: EventLookInfo = { big: false, blocks: [3], gain: false };

/** A fake answer: `endsAt` on the shared clock, or null for none playing. */
function rig(opts: { endsAt?: number | null } = {}) {
  let t = 1_000_000;
  let endsAt: number | null = opts.endsAt === undefined ? null : opts.endsAt;
  let userAt: number | null = null;
  let holding = false;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let seq = 0;
  const followUps: Array<{ m: HeldMoment; agoMs: number; at: number }> = [];
  const hold = createAnswerHold({
    answerLeftMs: () => (endsAt === null || endsAt <= t ? null : endsAt - t),
    lastUserLineAt: () => userAt,
    playerHolding: () => holding,
    onFollowUp: (m, agoMs) => followUps.push({ m, agoMs, at: t }),
    now: () => t,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number): void => {
    const until = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > until) break;
      timers.shift();
      t = next.at;
      next.fn();
    }
    t = until;
  };
  return {
    hold,
    followUps,
    advance,
    now: () => t,
    answerFor: (ms: number | null) => {
      endsAt = ms === null ? null : t + ms;
    },
    playerSpeaks: () => {
      userAt = t;
    },
    setHolding: (h: boolean) => {
      holding = h;
    },
  };
}

describe('answerHold (261215, backseat QA8)', () => {
  it('only a banner is followed up', () => {
    expect(followsUp('hud', BANNER)).toBe(true);
    expect(followsUp('hud', QUIET_BANNER)).toBe(true);
    expect(followsUp('gain', LOUD)).toBe(false);
    expect(followsUp('hud', SMALL)).toBe(false);
  });

  it('no answer playing: the look is taken as before', () => {
    const r = rig();
    expect(r.hold.defer('hud', r.now(), BANNER)).toBe('look');
    expect(r.hold.defer('hud', r.now(), SMALL)).toBe('look');
    expect(r.hold.blocksLook()).toBe(false);
    r.advance(30_000);
    expect(r.followUps).toEqual([]);
  });

  it('an answer about to end does not hold anything: the line plays right after it', () => {
    const r = rig();
    r.answerFor(ANSWER_DEFER_LEFT_MS - 500);
    expect(r.hold.defer('hud', r.now(), BANNER)).toBe('look');
  });

  it('a banner during an answer: exactly one follow-up look, as the answer ends', () => {
    const r = rig();
    r.answerFor(11_000);
    const at = r.now();
    expect(r.hold.defer('hud', at, BANNER)).toBe('held');
    r.advance(11_000 - FOLLOW_UP_LEAD_MS - 300);
    expect(r.followUps).toEqual([]);
    r.advance(600);
    expect(r.followUps).toHaveLength(1);
    expect(r.followUps[0].m.eventAt).toBe(at);
    expect(r.followUps[0].m.info.big).toBe(true);
    // Taken about a round trip before the answer ends, never after it.
    expect(r.followUps[0].at).toBeGreaterThanOrEqual(at + 11_000 - FOLLOW_UP_LEAD_MS);
    expect(r.followUps[0].at).toBeLessThan(at + 11_000);
    r.advance(30_000);
    expect(r.followUps).toHaveLength(1);
  });

  it('two banners in one answer fold into one follow-up', () => {
    const r = rig();
    r.answerFor(12_000);
    const first = r.now();
    expect(r.hold.defer('hud', first, QUIET_BANNER)).toBe('held');
    r.advance(3_000);
    const second = r.now();
    expect(r.hold.defer('hud', second, BANNER)).toBe('held');
    r.advance(30_000);
    expect(r.followUps).toHaveLength(1);
    expect(r.followUps[0].m.eventAt).toBe(second);
    expect(r.followUps[0].m.firstAt).toBe(first);
    expect(r.followUps[0].agoMs).toBe(r.followUps[0].at - first);
    expect(r.followUps[0].m.info.gain).toBe(true);
  });

  it('a non-banner event during an answer is not looked at and gets no follow-up', () => {
    const r = rig();
    r.answerFor(10_000);
    expect(r.hold.defer('hud', r.now(), SMALL)).toBe('skipped');
    expect(r.hold.defer('gain', r.now(), LOUD)).toBe('skipped');
    r.advance(30_000);
    expect(r.followUps).toEqual([]);
  });

  it('the player speaking after the moment means no follow-up (their turn answers it)', () => {
    const r2 = rig();
    r2.answerFor(10_000);
    expect(r2.hold.defer('hud', r2.now(), BANNER)).toBe('held');
    r2.advance(4_000);
    r2.playerSpeaks();
    r2.advance(20_000);
    expect(r2.followUps).toEqual([]);
  });

  it('the player talking as the answer ends: it waits, and their line cancels it', () => {
    const r = rig();
    r.answerFor(9_000);
    expect(r.hold.defer('hud', r.now(), BANNER)).toBe('held');
    r.advance(6_000);
    r.setHolding(true);
    r.advance(4_000);
    expect(r.followUps).toEqual([]);
    // Their line goes out (captureController cancels the hold and starts a turn).
    r.playerSpeaks();
    r.hold.cancel();
    r.setHolding(false);
    r.advance(20_000);
    expect(r.followUps).toEqual([]);
  });

  it('a moment held through a very long answer is let go', () => {
    const r = rig();
    r.answerFor(40_000);
    expect(r.hold.defer('hud', r.now(), BANNER)).toBe('held');
    r.advance(60_000);
    expect(r.followUps).toEqual([]);
    expect(r.hold.held()).toBeNull();
  });

  it('while the player\'s line is still being answered, a banner is held until the answer has played', () => {
    const r = rig();
    r.hold.userTurnStarted();
    r.hold.userTurnEnded(true); // main answers fire and forget
    r.advance(500);
    const at = r.now();
    expect(r.hold.defer('hud', at, BANNER)).toBe('held');
    expect(r.hold.defer('hud', at, SMALL)).toBe('skipped');
    r.advance(2_500);
    expect(r.followUps).toEqual([]);
    r.answerFor(10_000); // the answer reaches the queue
    r.advance(10_000 - FOLLOW_UP_LEAD_MS - 300);
    expect(r.followUps).toEqual([]);
    r.advance(600);
    expect(r.followUps).toHaveLength(1);
  });

  it('a line that never got sent, or an answer that never came, stops blocking', () => {
    const r = rig();
    r.hold.userTurnStarted();
    expect(r.hold.blocksLook()).toBe(true);
    r.hold.userTurnEnded(false);
    expect(r.hold.blocksLook()).toBe(false);
    r.hold.userTurnStarted();
    r.hold.userTurnEnded(true);
    r.advance(ANSWER_PENDING_MAX_MS - 100);
    expect(r.hold.blocksLook()).toBe(true);
    r.advance(200);
    expect(r.hold.blocksLook()).toBe(false);
  });

  it('a follow-up main turned away for time is tried again, a bounded number of times', () => {
    const r = rig();
    r.answerFor(8_000);
    r.hold.defer('hud', r.now(), BANNER);
    r.advance(8_000);
    expect(r.followUps).toHaveLength(1);
    for (let i = 0; i < FOLLOW_UP_MAX_TRIES + 2; i++) {
      const last = r.followUps.at(-1)!;
      r.hold.retry(last.m);
      r.advance(1_500);
    }
    expect(r.followUps).toHaveLength(FOLLOW_UP_MAX_TRIES);
  });

  it('deferring avoids a paid look whose line would be stale before it could play', () => {
    // Baseline (no hold): a look taken 1 s into an 11 s answer. Its line
    // (frame = now) reaches the playhead when the answer ends, 10 s later,
    // and the stale gate drops it there.
    let t = 5_000_000;
    const frame = t;
    const gate = createStaleGate('Oof, the top guard spotted you.', frame, {
      sceneChangeSince: () => 0.1,
      newestFrameAt: () => t,
      now: () => t,
      log: () => {},
    });
    expect(gate('arrival')).toBe(false);
    t += 10_000;
    expect(gate('playhead')).toBe(true);
    expect(10_000).toBeGreaterThanOrEqual(QUEUED_LINE_MAX_AGE_MS);
    // With the hold: no look (no model call) for a small change, and the
    // banner's one look is taken FOLLOW_UP_LEAD_MS before the answer ends,
    // so its line can start well inside QUEUED_LINE_MAX_AGE_MS of its frame.
    const r = rig();
    r.answerFor(10_000);
    const looks: string[] = [];
    if (r.hold.defer('hud', r.now(), SMALL) === 'look') looks.push('small');
    if (r.hold.defer('hud', r.now(), BANNER) === 'look') looks.push('banner');
    expect(looks).toEqual([]);
    r.advance(20_000);
    expect(r.followUps).toHaveLength(1);
    expect(FOLLOW_UP_LEAD_MS).toBeLessThan(QUEUED_LINE_MAX_AGE_MS);
  });
});

describe('answerHold with the real audio queue: answers are still never cut', () => {
  class FakeAudio {
    static instances: FakeAudio[] = [];
    src: string;
    volume = 1;
    muted = false;
    paused = true;
    currentTime = 0;
    duration = NaN;
    listeners = new Map<string, Array<() => void>>();
    constructor(url?: string) {
      this.src = url ?? '';
      FakeAudio.instances.push(this);
    }
    addEventListener(type: string, fn: () => void): void {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    removeEventListener(): void {}
    dispatch(type: string): void {
      for (const fn of this.listeners.get(type) ?? []) fn();
    }
    play(): Promise<void> {
      this.paused = false;
      return Promise.resolve();
    }
    pause(): void {
      this.paused = true;
    }
  }
  beforeEach(() => {
    FakeAudio.instances = [];
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('the follow-up line waits behind the answer and plays after it', async () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const answerDone = vi.fn();
    const a = q.enqueueStream('sui', 'The vault is on the right side, past the wall.', 1, { blob: true, turn: 'A', onDone: answerDone });
    a.push(new ArrayBuffer(8));
    a.end();
    const answer = FakeAudio.instances.at(-1)!;
    answer.duration = 11;
    answer.currentTime = 1;

    const followUps: HeldMoment[] = [];
    const hold = createAnswerHold({
      answerLeftMs: () => q.answerLeftMs('sui'),
      lastUserLineAt: () => null,
      playerHolding: () => false,
      onFollowUp: (m) => followUps.push(m),
    });
    expect(hold.defer('hud', Date.now(), BANNER)).toBe('held');
    // 8 s later the answer has 2 s left: the follow-up look is taken.
    answer.currentTime = 9;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(followUps).toHaveLength(1);

    // Its line (a loud banner line: cut-in flagged, said on her own) arrives
    // while the answer still plays. The answer is not cut.
    const lineDone = vi.fn();
    const l = q.enqueueStream('sui', 'Oof, they spotted you.', 1, {
      blob: true,
      turn: 'B',
      cutIn: true,
      unprompted: true,
      onDone: lineDone,
    });
    l.push(new ArrayBuffer(8));
    l.end();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(answer.paused).toBe(false);
    expect(answerDone).not.toHaveBeenCalled();
    answer.dispatch('ended');
    expect(answerDone).toHaveBeenCalledExactlyOnceWith(true);
    const spoken = onSpeak.mock.calls.filter((c) => c[0] === true).map((c) => c[2]);
    expect(spoken.at(-1)).toBe('Oof, they spotted you.');
    q.stop();
  });
});

describe('answerHold waits out main\'s speak gap (event ticks are fire and forget in the app)', () => {
  it('the follow-up is taken once the mirrored gap is open, not turned away', () => {
    let t = 0;
    let gapUntil = 0;
    const timers: Array<{ at: number; fn: () => void }> = [];
    const fired: number[] = [];
    const hold = createAnswerHold({
      // The answer reaches the queue at 0.5 s and plays 4 s.
      answerLeftMs: () => (t >= 500 && t < 4_500 ? 4_500 - t : null),
      lastUserLineAt: () => null,
      playerHolding: () => false,
      gapLeftMs: () => Math.max(0, gapUntil - t),
      onFollowUp: () => fired.push(t),
      now: () => t,
      setTimer: (fn, ms) => timers.push({ at: t + ms, fn }),
      clearTimer: () => {},
    });
    hold.userTurnStarted();
    expect(hold.defer('hud', t, BANNER)).toBe('held');
    // The answer's line was pushed at 0.4 s (gap 3.5 s after a reply).
    gapUntil = 3_900;
    while (timers.length && t < 30_000) {
      timers.sort((a, b) => a.at - b.at);
      const n = timers.shift()!;
      t = n.at;
      n.fn();
    }
    expect(fired).toHaveLength(1);
    // The answer alone would let it go at 2 s (2.5 s left).
    expect(fired[0]).toBeGreaterThanOrEqual(3_900);
  });
});

describe('answerHold: one look after an answer, whatever else happens near its end', () => {
  it('while a moment is held, a later event is folded in or skipped and other looks are blocked', () => {
    const r = rig();
    r.answerFor(9_000);
    expect(r.hold.defer('hud', r.now(), BANNER)).toBe('held');
    r.advance(5_000); // 4 s left: below ANSWER_DEFER_LEFT_MS
    expect(r.hold.blocksLook()).toBe(true);
    expect(r.hold.defer('hud', r.now(), SMALL)).toBe('skipped');
    const late = r.now();
    expect(r.hold.defer('hud', late, QUIET_BANNER)).toBe('held');
    r.advance(20_000);
    expect(r.followUps).toHaveLength(1);
    expect(r.followUps[0].m.eventAt).toBe(late);
    // Taken: the next look is ordinary again.
    expect(r.hold.blocksLook()).toBe(false);
    expect(r.hold.defer('hud', r.now(), SMALL)).toBe('look');
  });
});
