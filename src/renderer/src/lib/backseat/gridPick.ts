/**
 * Which ring samples make the grid (261213). Pure over the ring so the worker,
 * the QA replay and the tests all run the same rule.
 *
 * One cell per GRID_OFFSETS_S entry, oldest first, each resolved against
 * wall-clock time (a capture hiccup leaves a cell out, it never shifts one).
 *
 * Near-duplicate runs collapse to one cell, and since 261213 the run is shown
 * by its NEWEST member. It used to be the oldest ("preserves when the state
 * began"), which on a still screen shipped a single cell six seconds old with
 * capturedAt set to it: the companion was told it was looking at the present
 * while holding a frame from before the boss walked in (QA 261213, R2). The
 * comparison is still against the run's FIRST frame, so a slow drift breaks
 * into a new cell once it has moved past the bar, exactly as before.
 *
 * `anchorAt` (the player's speech onset, or when they started typing) pulls
 * the oldest cell back to that moment when it is older than the oldest offset,
 * so a long sentence still shows what they were looking at when they began,
 * as history, while the newest cell is the screen as they finished. If the
 * ring no longer reaches that far, `pinned` (the sample the worker kept at
 * onset) stands in for it.
 *
 * 261213e: a target newer than the newest sample is held on that sample
 * (sample-and-hold). A source that stopped delivering frames is still showing
 * its last one, so a stall never empties the grid; capturedAt stays the
 * newest sample's real time, so the frame age is honest.
 *
 * `notBefore` (261213b, a hard cut seen 1.5 s ago) keeps every cell at or
 * after that moment: on a fast switch the older offsets landed on the screen
 * the player had just left (the chat app after an alt-tab), and the model
 * talked about that half. Those offsets are simply left out, so the grid is
 * fewer cells, all of the new screen. The anchor and the pin are ignored with
 * it (they are for a player's sentence, which never sets notBefore).
 */
import { GRID_DUPLICATE_DELTA, GRID_OFFSETS_S, SAMPLE_TOLERANCE_MS } from '../../../../shared/backseatIpc';
import { blockMaxDelta } from './signals';

export interface GridSample {
  at: number;
  thumb: Uint8ClampedArray;
}

/** A pinned onset sample counts for the anchor only this close to it. */
export const PIN_MATCH_MS = 1_500;

export function pickGridSamples<S extends GridSample>(
  ring: readonly S[],
  now: number,
  opts: {
    anchorAt?: number | null;
    pinned?: S | null;
    notBefore?: number | null;
    offsetsS?: readonly number[];
    dupDelta?: number;
  } = {},
): S[] {
  const offsets = opts.offsetsS ?? GRID_OFFSETS_S;
  const dupDelta = opts.dupDelta ?? GRID_DUPLICATE_DELTA;
  const candidates: S[] = [];
  const push = (s: S | null): void => {
    if (!s) return;
    // The same sample winning two adjacent offsets is a duplicate by identity.
    if (candidates.length && candidates[candidates.length - 1].at >= s.at) return;
    candidates.push(s);
  };

  let targets = offsets.map((o) => now - o * 1000);
  const notBefore = opts.notBefore ?? null;
  if (notBefore !== null) {
    const after = ring.filter((s) => s.at >= notBefore);
    for (const target of targets) {
      if (target < notBefore - SAMPLE_TOLERANCE_MS) continue;
      const hit = nearest(after, Math.max(target, notBefore));
      if (!hit || Math.abs(hit.at - Math.max(target, notBefore)) > SAMPLE_TOLERANCE_MS) continue;
      push(hit);
    }
    // Always the newest post-cut frame, even if every offset missed.
    if (!candidates.length && after.length) push(after[after.length - 1]);
    return collapse(candidates, dupDelta);
  }
  const anchor = opts.anchorAt ?? null;
  if (anchor !== null && anchor < targets[0]) {
    if (ring.length && ring[0].at <= anchor + SAMPLE_TOLERANCE_MS) {
      targets = [anchor, ...targets.slice(1)];
    } else if (opts.pinned && Math.abs(opts.pinned.at - anchor) <= PIN_MATCH_MS) {
      push(opts.pinned);
      targets = targets.slice(1);
    }
  }
  const newest = ring.length ? ring[ring.length - 1] : null;
  for (const target of targets) {
    const hit = nearest(ring, target);
    if (hit && Math.abs(hit.at - target) <= SAMPLE_TOLERANCE_MS) push(hit);
    // 261213e (QA5 must-fix 1): past the newest sample the screen is still
    // showing it. A window capture that repaints only on change (a static
    // window, a paused game, a board game between moves) delivers no frame
    // while nothing moves, so the newest sample IS the screen now. Without
    // this every offset missed, the grid came back empty, and the player's
    // spoken question was never sent.
    else if (newest && target > newest.at) push(newest);
  }

  return collapse(candidates, dupDelta);
}

/** Collapse runs of the same picture: compare against the run's first frame,
 *  show the run by its newest. */
function collapse<S extends GridSample>(candidates: readonly S[], dupDelta: number): S[] {
  const out: S[] = [];
  let head: S | null = null;
  for (const s of candidates) {
    if (head && blockMaxDelta(head.thumb, s.thumb) <= dupDelta) {
      out[out.length - 1] = s;
      continue;
    }
    head = s;
    out.push(s);
  }
  return out;
}

function nearest<S extends GridSample>(ring: readonly S[], target: number): S | null {
  let best: S | null = null;
  let bestGap = Infinity;
  for (const s of ring) {
    const gap = Math.abs(s.at - target);
    if (gap > bestGap) break;
    best = s;
    bestGap = gap;
  }
  return best;
}

/**
 * 261213 (QA R1): how far back the player's grid may reach to show the moment
 * they started typing. A typed start older than this is not about the same
 * moment any more, and the grid is the ordinary one.
 */
export const USER_ANCHOR_MAX_AGE_MS = 20_000;

/**
 * Where the player's grid opens. A spoken line uses its OWN start (mic.t0):
 * nothing armed by an earlier sound (a cough thrown away as junk, a filler
 * that never got its second half) can stand in for it, which is how a 20 s
 * old trench used to answer a question asked in the open. A typed line uses
 * the first keystroke. Null when too old: the grid is then the ordinary one,
 * newest frame first in importance either way.
 */
export function userGridAnchor(
  mic: { t0: number } | undefined | null,
  typedStartAt: number | null,
  now: number,
): number | null {
  const startedAt = mic ? mic.t0 : typedStartAt;
  if (startedAt === null || now - startedAt > USER_ANCHOR_MAX_AGE_MS) return null;
  return startedAt;
}

/**
 * 261213e (QA5 must-fix 1): how old a grid from an earlier look may be and
 * still stand in for the player's turn when no fresh one could be made.
 */
export const USER_FALLBACK_GRID_MAX_MS = 30_000;

/**
 * The picture a player's turn is sent with. The player's line is never
 * dropped for want of a grid: when the composite came back empty (an empty
 * ring, a worker that timed out or is busy) the last grid the worker made
 * stands in while it is recent, and otherwise the turn goes up with no
 * picture at all (null here) and main answers from what she already knows.
 */
export function userTickGrid<G extends { capturedAt: number }>(fresh: G | null, last: G | null, now: number): G | null {
  if (fresh) return fresh;
  if (last && now - last.capturedAt <= USER_FALLBACK_GRID_MAX_MS) return last;
  return null;
}

/**
 * 261213f (round 6, cost): grid cells this close to the now image are left out
 * of the grid. The now image is the newest (0.19 s) sample; this drops the
 * 0.375 s cell (0.19 s before it) and keeps the 0.75 s one (0.56 s before it).
 */
export const NOW_GRID_GAP_MS = 400;

/**
 * Splits picked samples into the grid and the now image. With a now image the
 * grid stops NOW_GRID_GAP_MS before it: the newest moment used to be drawn
 * twice (a small cell and the bigger image) and the 0.375 s cell next to it
 * added nothing, so a full grid is 2x2 instead of 2x3, about 1080 image tokens
 * instead of 1620, on every player turn and event look. Without a now image,
 * or when every other sample is too close to the newest one to split off, the
 * grid is all of them and there is no now image.
 */
export function splitGridForNow<S extends GridSample>(
  all: readonly S[],
  wantNow: boolean,
): { grid: S[]; now: S | null } {
  if (!all.length) return { grid: [], now: null };
  const newest = all[all.length - 1];
  if (!wantNow || all.length < 2) return { grid: [...all], now: null };
  const older = all.filter((s) => newest.at - s.at >= NOW_GRID_GAP_MS);
  return older.length ? { grid: older, now: newest } : { grid: [...all], now: null };
}
