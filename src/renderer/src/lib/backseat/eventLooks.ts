/**
 * 261213 (QA R3-R5): when an event trigger turns into a look.
 *
 * Two arms report "something happened": the gain arm (the sound jumped) and
 * the HUD arm (something appeared in one region and stayed, or the banner it
 * fired on was rewritten, hudSignal.ts). They often report the SAME moment:
 * the shot is the bang, the kill banner lands a second later. Before 261213
 * the gain look fired on the bang, so the grid held the shot and not the
 * banner, and the companion asked what just happened about a kill the player
 * could already read.
 *
 * 261213b (second QA pass): triggers gather into a BURST. The burst's one
 * look is taken a settle time after its NEWEST trigger (GAIN_LOOK_DELAY_MS
 * after a bang, HUD_LOOK_SETTLE_MS after a HUD fire), but never later than
 * EVENT_BURST_MAX_MS after its first, so a triple kill is one look whose grid
 * holds all three banners instead of a look at the first and nothing after.
 * A trigger within EVENT_COALESCE_MS of the last look is that look's event
 * (261213e: only the same kind in the same region, sameEventAs).
 *
 * And a look is deferred, not lost. Main turns an event tick away when she
 * spoke under MIN_SPEAK_GAP_MS ago or a turn is still running ('busy'); the
 * second pass lost 4/10 kills, most deaths and two game-overs to that. Now
 * the burst waits for `gapLeftMs()` to reach zero, and a look main still
 * calls busy comes back through `refused()`. Either way it is taken with a
 * fresh grid, as long as its newest trigger is under EVENT_DEFER_MAX_MS old.
 *
 * Whether the look is allowed at all (a pause, a stop) is the caller's:
 * `onLook` returns false when it did not look, and the burst is then dropped.
 * 261213c (QA3): the player holding the floor is NOT a reason to drop it any
 * more. The caller folds the floor into `gapLeftMs`, so the burst waits for
 * them like it waits out the speak gap (bounded by EVENT_DEFER_MAX_MS), and
 * a look the floor overtook while its grid was made comes back through
 * `refused()`. The player's own line still cancels it (their turn has its
 * own grid). Pure over injected timers so it can be tested and replayed
 * offline.
 */
import { HUD_BLOCK_COLS } from './hudSignal';
import {
  EVENT_BURST_MAX_MS,
  EVENT_COALESCE_MS,
  EVENT_DEFER_MAX_MS,
  EVENT_RETRY_MS,
  GAIN_LOOK_DELAY_MS,
  HUD_LOOK_SETTLE_MS,
  type EventCapClass,
} from '../../../../shared/backseatIpc';

export type EventLookReason = 'gain' | 'hud';

/** 261213c: what the HUD arm knew about a fire (hudSignal.ts). */
export interface HudFire {
  block?: number;
  /** The box reads as a banner, not a subtitle or a corner toast. */
  big?: boolean;
}

/** What a burst's look carries besides its reason and time. */
export interface EventLookInfo {
  /** Any HUD fire in the burst was a banner. */
  big: boolean;
  /** The HUD blocks that fired, for marking them routine after a silent look. */
  blocks: number[];
  /** 261213e: the burst began with (or took in) a loud moment. */
  gain?: boolean;
}

export interface EventLooks {
  gain(): void;
  hud(fire?: HudFire): void;
  /** Main called the look's tick busy: take it again once that clears. */
  refused(): void;
  /** Drop a waiting look (pause, stop, the player started talking). */
  cancel(): void;
  pending(): boolean;
}

interface Burst {
  reason: EventLookReason;
  firstAt: number;
  lastAt: number;
  dueAt: number;
  big: boolean;
  blocks: number[];
  /** 261213e: a gain trigger is part of this burst. */
  gain: boolean;
  /** 261213e: a HUD fire with no block is part of it. */
  hudAnywhere: boolean;
}

/** 261213e: HUD blocks this close (in blocks, either axis) are one region. */
export const COALESCE_BLOCK_RADIUS = 1;

/**
 * 261213e (QA5 should-fix 4): whether a trigger right after a look is that
 * look's own event. Only the same kind in the same place is: the bang after
 * a bang, a banner still filling in where the look was taken. A kill feed
 * line at the top right 0.2 s after a look at the storm banner in the middle
 * used to be dropped as "that look's event" (QA5 br-storm), so a different
 * kind, or a HUD fire in another region, starts its own burst.
 */
export function sameEventAs(look: Pick<Burst, 'gain' | 'blocks' | 'hudAnywhere'>, reason: EventLookReason, fire?: HudFire): boolean {
  if (reason === 'gain') return look.gain;
  if (look.hudAnywhere) return true;
  if (fire?.block === undefined) return look.blocks.length > 0;
  const c = fire.block % HUD_BLOCK_COLS;
  const r = Math.floor(fire.block / HUD_BLOCK_COLS);
  return look.blocks.some(
    (b) =>
      Math.abs((b % HUD_BLOCK_COLS) - c) <= COALESCE_BLOCK_RADIUS &&
      Math.abs(Math.floor(b / HUD_BLOCK_COLS) - r) <= COALESCE_BLOCK_RADIUS,
  );
}

/**
 * 261214 (QA6 fix-next 2): the event cap class of a burst's look, the
 * renderer's copy of main's eventGate.eventCapClass for the tick it will
 * send: a banner, a loud moment (a gain look, or a HUD look whose burst took
 * one in, sent with eventGain), or a small HUD change.
 */
export function burstCapClass(b: { reason: EventLookReason; big: boolean; gain: boolean }): EventCapClass {
  if (b.reason === 'hud' && b.big) return 'banner';
  return b.reason === 'gain' || b.gain ? 'big' : 'small';
}

/** 261214: a big event for the speak gap (eventGate.isBigEvent). */
export function burstIsBig(b: { reason: EventLookReason; big: boolean; gain: boolean }): boolean {
  return burstCapClass(b) !== 'small';
}

export function createEventLooks(opts: {
  /** `eventAt` is the burst's newest trigger, sent up as the tick's eventAt. */
  onLook: (reason: EventLookReason, eventAt: number, info: EventLookInfo) => boolean;
  /** How long until main would take an event tick (its speak gap for this
   *  burst, or a recheck while the player has the floor). 261213d: a big
   *  burst (a loud moment, a banner) waits a shorter gap than a small one. */
  gapLeftMs?: (burst: { reason: EventLookReason; big: boolean; gain: boolean }) => number;
  gainDelayMs?: number;
  hudSettleMs?: number;
  burstMaxMs?: number;
  coalesceMs?: number;
  deferMaxMs?: number;
  retryMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  log?: (line: string) => void;
}): EventLooks {
  const now = opts.now ?? Date.now;
  const setT: (fn: () => void, ms: number) => unknown = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT: (id: unknown) => void = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const gapLeft = (b: Burst): number => Math.max(0, opts.gapLeftMs?.({ reason: b.reason, big: b.big, gain: b.gain }) ?? 0);
  const settle = (r: EventLookReason): number =>
    r === 'hud' ? (opts.hudSettleMs ?? HUD_LOOK_SETTLE_MS) : (opts.gainDelayMs ?? GAIN_LOOK_DELAY_MS);
  const burstMax = opts.burstMaxMs ?? EVENT_BURST_MAX_MS;
  const coalesce = opts.coalesceMs ?? EVENT_COALESCE_MS;
  const deferMax = opts.deferMaxMs ?? EVENT_DEFER_MAX_MS;
  const retryMs = opts.retryMs ?? EVENT_RETRY_MS;
  const log = opts.log ?? (() => {});
  let timer: unknown = null;
  let burst: Burst | null = null;
  /** The burst behind the last look, until its tick's outcome is known. */
  let looked: Burst | null = null;
  /** 261213e: the burst behind the last look taken, for coalescing. */
  let lastLook: Burst | null = null;
  let lastLookAt = -Infinity;

  const clear = (): void => {
    if (timer !== null) clearT(timer);
    timer = null;
  };
  const arm = (): void => {
    clear();
    if (!burst) return;
    const t = now();
    const wait = Math.max(0, burst.dueAt - t, gapLeft(burst));
    if (t + wait - burst.lastAt > deferMax) {
      log(`event look dropped: its newest trigger would be ${((t + wait - burst.lastAt) / 1000).toFixed(1)}s old`);
      burst = null;
      return;
    }
    timer = setT(fire, wait);
  };
  const fire = (): void => {
    timer = null;
    if (!burst) return;
    if (gapLeft(burst) > 0) {
      arm();
      return;
    }
    const b = burst;
    burst = null;
    if (opts.onLook(b.reason, b.lastAt, { big: b.big, blocks: [...b.blocks], gain: b.gain })) {
      lastLookAt = now();
      looked = b;
      lastLook = b;
    }
  };
  const trigger = (reason: EventLookReason, fire?: HudFire): void => {
    const t = now();
    if (!burst && t - lastLookAt < coalesce && lastLook && sameEventAs(lastLook, reason, fire)) return;
    if (!burst) {
      burst = { reason, firstAt: t, lastAt: t, dueAt: t + settle(reason), big: false, blocks: [], gain: false, hudAnywhere: false };
    } else {
      burst.lastAt = t;
      if (reason === 'hud') burst.reason = 'hud';
      burst.dueAt = Math.min(t + settle(reason), burst.firstAt + burstMax);
    }
    if (fire?.big) burst.big = true;
    if (reason === 'gain') burst.gain = true;
    else if (fire?.block === undefined) burst.hudAnywhere = true;
    if (fire?.block !== undefined && !burst.blocks.includes(fire.block)) burst.blocks.push(fire.block);
    arm();
  };

  return {
    gain: () => trigger('gain'),
    hud: (fire) => trigger('hud', fire),
    refused() {
      const b = looked;
      looked = null;
      if (!b) return;
      log(`${b.reason} look not taken (busy or the player): looking again`);
      // The look never happened, so it starts no coalescing window.
      lastLookAt = -Infinity;
      lastLook = null;
      const t = now();
      if (burst) {
        burst.firstAt = Math.min(burst.firstAt, b.firstAt);
        if (b.reason === 'hud') burst.reason = 'hud';
        burst.big = burst.big || b.big;
        burst.gain = burst.gain || b.gain;
        burst.hudAnywhere = burst.hudAnywhere || b.hudAnywhere;
        for (const k of b.blocks) if (!burst.blocks.includes(k)) burst.blocks.push(k);
      } else {
        burst = { ...b, dueAt: t + retryMs };
      }
      arm();
    },
    cancel() {
      clear();
      burst = null;
      looked = null;
      lastLook = null;
    },
    pending() {
      return burst !== null;
    },
  };
}
