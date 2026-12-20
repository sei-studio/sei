/**
 * The popup watch (261220, T742 round 2): which looks could have a message
 * popup on them, and where it is. Pure, so the worker, the tests and the
 * offline harness run this exact code.
 *
 * Why: round 1 asked a small model about every look she took on her own
 * ("is anything private on these pictures?"). That stopped private messages
 * being read out, but it added a call to every look, and the model called
 * game mail (a quartermaster, a rival leader) private, so she went quiet on
 * the game. Most looks have no popup at all. This says which ones might, so only
 * those are asked, and it hands over a crop of each new box, so the question
 * is asked about the box alone, at the source's own resolution.
 *
 * What a popup looks like to the pixels: a box that appears in one go (a
 * slide or fade of a few hundred ms), and then holds still while the game
 * behind it keeps moving. So, per pixel of the grey HUD_FINE_W x HUD_FINE_H
 * frame the worker already makes ten times a second:
 *
 *   - when it last changed (more than POPUP_PIX_CHANGE grey levels against
 *     its value at its previous change, so a slow drift adds up and counts);
 *   - a pixel is NEW when that change was a jump (POPUP_JUMP) between
 *     POPUP_HOLD_MS and POPUP_MAX_AGE_MS ago: it changed in one go, and has
 *     held since. A HUD that was always there never changed; the moving
 *     game keeps changing, and scenery drifting slowly changes in small steps;
 *   - tiles with enough new pixels are joined into boxes, neighbours whose
 *     changes happened at about the same moment (POPUP_ONSET_TOL_MS). A toast
 *     is one box; a toast that comes while the scene has just settled is a
 *     separate box from the scene, because it changed at a different moment;
 *   - a box that is most of the screen is the scene settling (a cut, a
 *     camera stop, a menu), not a popup, and is left alone; so is one too
 *     narrow to hold a line of text;
 *   - a box stays known while its own pixels still look as they did when it
 *     was found (probe pixels, so the game moving behind a translucent box
 *     does not count as it leaving), and is kept for BUFFER_MS once gone, so
 *     a look whose older cells still show it knows it was there.
 *
 * Boxes in the middle of the screen are marked `central`: message popups
 * from other apps and other players land at the edges (OS toasts in a
 * corner, overlay toasts in a corner, chat at a side), while a letter, a
 * quest window or a dialogue the game opens sits in the middle.
 */

import { HUD_FINE_H, HUD_FINE_W } from './hudSignal';
import type { NowRect } from './nowFrame';

export const POPUP_W = HUD_FINE_W;
export const POPUP_H = HUD_FINE_H;
/** Grey levels a pixel must move from its last value to count as changed. */
export const POPUP_PIX_CHANGE = 18;
/** ...and the change was a jump of at least this many: a box drawn over the
 *  game, not a slow drift stepping past POPUP_PIX_CHANGE. */
export const POPUP_JUMP = 40;
/** A new pixel has held at least this long (a slide-in is over by then).
 *  Panning scenery holds still for moments too, shorter than this. */
export const POPUP_HOLD_MS = 700;
/** The hold at a look itself (detectPopups' `holdMs`): a toast that came a
 *  moment before the look (the HUD arm woke it) is asked about too. */
export const POPUP_HOLD_AT_LOOK_MS = 300;
/** ...and changed no longer ago than this. Boxes are found within a second
 *  of appearing and tracked from then on, so this only bounds the search. */
export const POPUP_MAX_AGE_MS = 10_000;
/** Tile side, in fine px (48 x 27 tiles). */
export const POPUP_TILE = 8;
/** New pixels a tile needs (of 64): a line of 13 px text at 1080p has more. */
export const POPUP_TILE_MIN_PX = 6;
/** Neighbouring tiles join one box when their changes are this close in time. */
export const POPUP_ONSET_TOL_MS = 700;
/** A tile's new pixels must have changed within this much of one another
 *  (middle half). A popup lands in one go; an edge of the scene sweeping across
 *  a flat patch during a pan changes it a column at a time, spread out. */
export const POPUP_TILE_SPREAD_MS = 250;
/** How far (fine px) the game may have slid since just before a box's moment,
 *  and how many of its pixels must then match for it to be the game. */
export const POPUP_SHIFT_RANGE = 16;
export const POPUP_SHIFT_MATCH = 0.75;
const POPUP_SHIFT_PROBES = 160;
const POPUP_SHIFT_EDGE = 20;
const POPUP_SHIFT_MIN_EDGES = 32;
/** Growing a box to its full extent: a neighbouring row or column joins when
 *  this share of its tiles changed at the box's moment, at most this many
 *  steps. */
export const POPUP_GROW_HIT = 0.75;
export const POPUP_GROW_MAX = 8;
/** Pieces of one moment this many tiles apart or closer are one box. */
export const POPUP_MERGE_GAP = 1;
/** Within this much of a box's moment, pixels elsewhere that last changed then
 *  mean the whole scene changed at once (a cut, the camera stopping). */
export const POPUP_SCENE_TOL_MS = 150;
/** A frame where this share of the pixels jumped at once is a cut. */
export const POPUP_CUT_FRACTION = 0.25;
/** A camera stop: more pixels outside the box settled at its moment than this
 *  many times its own, and than POPUP_SCENE_MIN of the frame, and few of them
 *  (under POPUP_SCENE_STILL as many) changed again after it. */
export const POPUP_SCENE_RATIO = 2;
export const POPUP_SCENE_MIN = 0.02;
export const POPUP_SCENE_STILL = 0.25;
/** Narrowest box, in tiles (32 fine px, about 8% of the width): a short line
 *  of text. A character that stops walking is narrower. */
export const POPUP_MIN_W_TILES = 3;
/** Fewest tiles in a box. */
export const POPUP_MIN_TILES = 3;
/** A box with more than this share of all tiles is the scene settling. */
export const POPUP_MAX_FRACTION = 0.2;
/** ...and so is one taller or wider than this share of the frame. */
export const POPUP_MAX_H = 0.6;
export const POPUP_MAX_W = 0.75;
/** Before this much history the watch cannot tell what is new. */
export const POPUP_WARMUP_MS = 1_500;
/** A probe pixel still within this of its value counts as the box being there. */
export const POPUP_PRESENT_TOL = 24;
/** ...and the box is there while at least this share of its probes are. */
export const POPUP_PRESENT_MIN = 0.5;
/** Most probe pixels kept per box. */
export const POPUP_PROBES = 320;
/** A gone box is remembered this long (the frame ring's span, BUFFER_MS). */
export const POPUP_GONE_KEEP_MS = 9_000;
/** How often the worker looks for new boxes between looks. */
export const POPUP_DETECT_INTERVAL_MS = 500;
/** A box whose centre lies inside this region is `central`. */
export const POPUP_CENTRAL_X: [number, number] = [0.25, 0.75];
export const POPUP_CENTRAL_Y: [number, number] = [0.2, 0.8];
/** How often a whole frame is kept, and for how long, so a box knows what
 *  was under it (the revert check: the game showing again where a box went
 *  away is that box leaving, not a new one). */
export const POPUP_SNAP_INTERVAL_MS = 1_000;
const POPUP_SNAP_KEEP_MS = POPUP_MAX_AGE_MS + 2_000;
/** Most boxes kept (oldest dropped first past this). */
const POPUP_BOXES_KEPT = 16;

const COLS = POPUP_W / POPUP_TILE;
const ROWS = POPUP_H / POPUP_TILE;

export interface PopupBox {
  /** Unique for the worker's lifetime, so main can remember a verdict per box. */
  id: number;
  /** Fractions of the frame, end exclusive. */
  rect: NowRect;
  /** When it was found and when its pixels last looked as they did then. */
  foundAt: number;
  seenAt: number;
  /** When its pixels moved on, or null while it is there. */
  goneAt: number | null;
  /** When it appeared (the median change time of its pixels). */
  onsetAt: number;
  central: boolean;
  /** Probe pixel indices into the fine frame, and their values when found. */
  probes: Uint32Array;
  probeVals: Uint8Array;
  /** The newest kept frame from before it came (null when none was kept). */
  before: Uint8Array | null;
}

export interface PopupWatchState {
  /** Each pixel's value at its last change. */
  ref: Uint8Array | null;
  /** When each pixel last changed (-Infinity = not since the watch began). */
  changedAt: Float64Array;
  /** How big that change was (grey levels). */
  jump: Uint8Array;
  startedAt: number;
  lastFrameAt: number;
  lastDetectAt: number;
  boxes: PopupBox[];
  /** Whole frames every POPUP_SNAP_INTERVAL_MS, oldest first. */
  snaps: Array<[number, Uint8Array]>;
  /** When most of the frame jumped at once (a cut, a menu, a loading screen). */
  cuts: number[];
}

let nextBoxId = 1;

export function createPopupWatch(): PopupWatchState {
  return {
    ref: null,
    changedAt: new Float64Array(POPUP_W * POPUP_H).fill(-Infinity),
    jump: new Uint8Array(POPUP_W * POPUP_H),
    startedAt: 0,
    lastFrameAt: 0,
    lastDetectAt: 0,
    boxes: [],
    snaps: [],
    cuts: [],
  };
}

export function resetPopupWatch(st: PopupWatchState): void {
  st.ref = null;
  st.changedAt.fill(-Infinity);
  st.jump.fill(0);
  st.startedAt = 0;
  st.lastFrameAt = 0;
  st.lastDetectAt = 0;
  st.boxes.length = 0;
  st.snaps.length = 0;
  st.cuts.length = 0;
}

/** Feed one grey fine frame (the HUD arm's, POPUP_W x POPUP_H). */
export function pushPopupFrame(st: PopupWatchState, now: number, fine: Uint8Array): void {
  if (fine.length !== POPUP_W * POPUP_H) return;
  if (!st.ref) {
    st.ref = new Uint8Array(fine);
    st.changedAt.fill(-Infinity);
    st.startedAt = now;
    st.lastFrameAt = now;
    st.snaps.push([now, new Uint8Array(fine)]);
    return;
  }
  const lastSnap = st.snaps[st.snaps.length - 1];
  if (!lastSnap || now - lastSnap[0] >= POPUP_SNAP_INTERVAL_MS) {
    st.snaps.push([now, new Uint8Array(fine)]);
    while (st.snaps.length > 1 && now - st.snaps[0][0] > POPUP_SNAP_KEEP_MS) st.snaps.shift();
  }
  const ref = st.ref;
  const at = st.changedAt;
  let big = 0;
  for (let i = 0; i < fine.length; i++) {
    const d = fine[i] - ref[i];
    if (d > POPUP_PIX_CHANGE || d < -POPUP_PIX_CHANGE) {
      ref[i] = fine[i];
      at[i] = now;
      const j = d < 0 ? -d : d;
      st.jump[i] = j;
      if (j >= POPUP_JUMP) big++;
    }
  }
  if (big >= POPUP_CUT_FRACTION * fine.length) st.cuts.push(now);
  while (st.cuts.length && now - st.cuts[0] > POPUP_MAX_AGE_MS + POPUP_SCENE_TOL_MS) st.cuts.shift();
  st.lastFrameAt = now;
}

/** True once the watch has seen enough to tell what is new. */
export function popupWatchReady(st: PopupWatchState, now: number): boolean {
  return !!st.ref && now - st.startedAt >= POPUP_WARMUP_MS;
}

/**
 * Look for new boxes and check the known ones are still there, against the
 * newest frame pushed (`fine`). Returns the boxes found this time.
 */
export function detectPopups(
  st: PopupWatchState,
  now: number,
  fine: Uint8Array,
  holdMs: number = POPUP_HOLD_MS,
): PopupBox[] {
  st.lastDetectAt = now;
  if (!st.ref || fine.length !== POPUP_W * POPUP_H) return [];

  // Known boxes: still there?
  for (const b of st.boxes) {
    if (b.goneAt !== null) continue;
    let ok = 0;
    for (let k = 0; k < b.probes.length; k++) {
      const d = fine[b.probes[k]] - b.probeVals[k];
      if (d <= POPUP_PRESENT_TOL && d >= -POPUP_PRESENT_TOL) ok++;
    }
    if (b.probes.length && ok / b.probes.length >= POPUP_PRESENT_MIN) b.seenAt = now;
    else b.goneAt = now;
  }
  for (let i = st.boxes.length - 1; i >= 0; i--) {
    const g = st.boxes[i].goneAt;
    if (g !== null && now - g > POPUP_GONE_KEEP_MS) st.boxes.splice(i, 1);
  }
  if (!popupWatchReady(st, now)) return [];

  // Tiles with enough new pixels, and when they changed (median).
  const at = st.changedAt;
  const jump = st.jump;
  const lo = now - POPUP_MAX_AGE_MS;
  const hi = now - holdMs;
  const onset = new Float64Array(COLS * ROWS).fill(NaN);
  const times: number[] = [];
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      times.length = 0;
      for (let y = r * POPUP_TILE; y < (r + 1) * POPUP_TILE; y++) {
        const row = y * POPUP_W;
        for (let x = c * POPUP_TILE; x < (c + 1) * POPUP_TILE; x++) {
          const t = at[row + x];
          if (t >= lo && t <= hi && jump[row + x] >= POPUP_JUMP) times.push(t);
        }
      }
      if (times.length >= POPUP_TILE_MIN_PX) {
        times.sort((a, b) => a - b);
        const q1 = times[times.length >> 2];
        const q3 = times[(times.length * 3) >> 2];
        if (q3 - q1 <= POPUP_TILE_SPREAD_MS) onset[r * COLS + c] = times[times.length >> 1];
      }
    }

  // Join neighbours that changed at about the same moment.
  const seen = new Uint8Array(COLS * ROWS);
  const stack: number[] = [];
  const comps: Comp[] = [];
  for (let start = 0; start < COLS * ROWS; start++) {
    if (seen[start] || Number.isNaN(onset[start])) continue;
    seen[start] = 1;
    stack.length = 0;
    const members: number[] = [];
    stack.push(start);
    while (stack.length) {
      const t = stack.pop()!;
      members.push(t);
      const tr = Math.floor(t / COLS);
      const tc = t % COLS;
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          const nr = tr + dr;
          const nc = tc + dc;
          if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
          const n = nr * COLS + nc;
          if (seen[n] || Number.isNaN(onset[n])) continue;
          if (Math.abs(onset[n] - onset[t]) > POPUP_ONSET_TOL_MS) continue;
          seen[n] = 1;
          stack.push(n);
        }
    }
    // Most of the screen at once is the scene settling.
    if (members.length > POPUP_MAX_FRACTION * COLS * ROWS) continue;
    comps.push(compOf(members, onset));
  }
  // One box can come apart where its plate matches the game behind it: join
  // pieces of the same moment that sit next to each other (each big enough
  // to count on its own, so specks of the moving game do not add up).
  for (let merged = true; merged; ) {
    merged = false;
    for (let a = 0; a < comps.length && !merged; a++)
      for (let b = a + 1; b < comps.length && !merged; b++) {
        const A = comps[a];
        const B = comps[b];
        if (A.members.length < POPUP_MIN_TILES || B.members.length < POPUP_MIN_TILES) continue;
        if (Math.abs(A.onsetAt - B.onsetAt) > POPUP_ONSET_TOL_MS) continue;
        const gapC = Math.max(A.c0, B.c0) - Math.min(A.c1, B.c1);
        const gapR = Math.max(A.r0, B.r0) - Math.min(A.r1, B.r1);
        if (gapC > POPUP_MERGE_GAP || gapR > POPUP_MERGE_GAP) continue;
        comps[a] = compOf([...A.members, ...B.members], onset);
        comps.splice(b, 1);
        merged = true;
      }
  }

  const found: PopupBox[] = [];
  for (const { members, c0, c1, r0, r1, onsetAt } of comps) {
    if (members.length < POPUP_MIN_TILES || members.length > POPUP_MAX_FRACTION * COLS * ROWS) continue;
    if (c1 - c0 < POPUP_MIN_W_TILES) continue;
    if ((r1 - r0) / ROWS > POPUP_MAX_H || (c1 - c0) / COLS > POPUP_MAX_W) continue;
    const rect = grown(st, c0, r0, c1, r1, onsetAt);
    // Already known: the same element, still there.
    if (st.boxes.some((b) => b.goneAt === null && sameBox(b.rect, rect))) continue;
    const idx = boxPixels(st, members, now, onsetAt, holdMs);
    if (!idx.length) continue;
    if (sceneMoment(st, rect, onsetAt, idx.length)) continue;
    if (movedScene(st, idx, fine, onsetAt)) continue;
    // Where a box went away: what is left of it (its own moment), or the game
    // showing again as it was before it came.
    if (
      st.boxes.some(
        (b) =>
          b.goneAt !== null &&
          sameBox(b.rect, rect) &&
          (Math.abs(onsetAt - b.onsetAt) <= POPUP_ONSET_TOL_MS || revertedTo(b, idx, fine)),
      )
    )
      continue;
    found.push(makeBox(st, fine, idx, rect, now, onsetAt));
  }
  for (const b of found) st.boxes.push(b);
  while (st.boxes.length > POPUP_BOXES_KEPT) st.boxes.shift();
  return found;
}

/**
 * Did much of the rest of the frame settle at the box's moment too? A popup
 * lands on its own while the game around it keeps moving (or was already
 * still); a cut or a camera stop leaves pixels all over the frame last changed
 * at that same moment.
 */
function sceneMoment(st: PopupWatchState, rect: NowRect, onsetAt: number, own: number): boolean {
  if (st.cuts.some((t) => Math.abs(t - onsetAt) <= 2 * POPUP_SCENE_TOL_MS)) return true;
  const at = st.changedAt;
  const x0 = Math.floor(rect.x0 * POPUP_W) - POPUP_TILE;
  const x1 = Math.ceil(rect.x1 * POPUP_W) + POPUP_TILE;
  const y0 = Math.floor(rect.y0 * POPUP_H) - POPUP_TILE;
  const y1 = Math.ceil(rect.y1 * POPUP_H) + POPUP_TILE;
  // Outside the box: settled at its moment (give or take, a box's moment is
  // the middle of its tiles'), and changed again after it.
  let then = 0;
  let after = 0;
  for (let y = 0; y < POPUP_H; y++) {
    const row = y * POPUP_W;
    const inY = y >= y0 && y < y1;
    for (let x = 0; x < POPUP_W; x++) {
      if (inY && x >= x0 && x < x1) continue;
      const d = at[row + x] - onsetAt;
      if (d > 2 * POPUP_SCENE_TOL_MS) after++;
      else if (d >= -2 * POPUP_SCENE_TOL_MS) then++;
    }
  }
  return then > Math.max(own * POPUP_SCENE_RATIO, POPUP_SCENE_MIN * POPUP_W * POPUP_H) && after < POPUP_SCENE_STILL * then;
}

/**
 * The box's full extent: its tiles are where pixels jumped, but a plate close
 * in shade to the game behind it changes by less (a dark toast over a dark
 * scene shows as its avatar and a few letters). Grow the box over neighbouring
 * rows and columns of tiles where pixels changed at all, at its moment.
 */
function grown(st: PopupWatchState, c0: number, r0: number, c1: number, r1: number, onsetAt: number): NowRect {
  const at = st.changedAt;
  const tileHit = (r: number, c: number): boolean => {
    let n = 0;
    for (let y = r * POPUP_TILE; y < (r + 1) * POPUP_TILE; y++)
      for (let x = c * POPUP_TILE; x < (c + 1) * POPUP_TILE; x++) {
        const d = at[y * POPUP_W + x] - onsetAt;
        if (d <= POPUP_SCENE_TOL_MS && d >= -POPUP_SCENE_TOL_MS && ++n >= POPUP_TILE_MIN_PX) return true;
      }
    return false;
  };
  const strip = (r0s: number, r1s: number, c0s: number, c1s: number): boolean => {
    let hit = 0;
    let n = 0;
    for (let r = r0s; r < r1s; r++)
      for (let c = c0s; c < c1s; c++) {
        n++;
        if (tileHit(r, c)) hit++;
      }
    return n > 0 && hit / n >= POPUP_GROW_HIT;
  };
  for (let k = 0; k < POPUP_GROW_MAX; k++) {
    let more = false;
    if (c0 > 0 && strip(r0, r1, c0 - 1, c0)) { c0--; more = true; }
    if (c1 < COLS && strip(r0, r1, c1, c1 + 1)) { c1++; more = true; }
    if (r0 > 0 && strip(r0 - 1, r0, c0, c1)) { r0--; more = true; }
    if (r1 < ROWS && strip(r1, r1 + 1, c0, c1)) { r1++; more = true; }
    if (!more) break;
  }
  return { x0: c0 / COLS, y0: r0 / ROWS, x1: c1 / COLS, y1: r1 / ROWS };
}

interface Comp {
  members: number[];
  c0: number;
  c1: number;
  r0: number;
  r1: number;
  /** The middle of its tiles' moments. */
  onsetAt: number;
}

function compOf(members: number[], onset: Float64Array): Comp {
  let c0 = COLS;
  let c1 = 0;
  let r0 = ROWS;
  let r1 = 0;
  const ons: number[] = [];
  for (const m of members) {
    const mr = Math.floor(m / COLS);
    const mc = m % COLS;
    c0 = Math.min(c0, mc);
    c1 = Math.max(c1, mc + 1);
    r0 = Math.min(r0, mr);
    r1 = Math.max(r1, mr + 1);
    ons.push(onset[m]);
  }
  ons.sort((a, b) => a - b);
  return { members, c0, c1, r0, r1, onsetAt: ons[ons.length >> 1] };
}

/**
 * Is what is there now just the game moved a little? A pan slowly sliding an
 * edge across a flat patch changes it in one go and then holds, like a popup;
 * but the new picture was there a moment before, a few pixels off. A popup's
 * text and plate were nowhere near.
 */
function movedScene(st: PopupWatchState, idx: number[], fine: Uint8Array, onsetAt: number): boolean {
  let before: Uint8Array | null = null;
  for (const [t, f] of st.snaps) if (t < onsetAt - 150) before = f;
  if (!before) return false;
  // Its edges only (text, borders, icons): a plain plate matches any dark or
  // light patch of the game nearby.
  const edges: number[] = [];
  for (const i of idx) {
    const x = i % POPUP_W;
    const y = Math.floor(i / POPUP_W);
    if (x + 1 >= POPUP_W || y + 1 >= POPUP_H) continue;
    const e = Math.max(Math.abs(fine[i + 1] - fine[i]), Math.abs(fine[i + POPUP_W] - fine[i]));
    if (e >= POPUP_SHIFT_EDGE) edges.push(i);
  }
  if (edges.length < POPUP_SHIFT_MIN_EDGES) return false;
  const step = Math.max(1, Math.floor(edges.length / POPUP_SHIFT_PROBES));
  const px: number[] = [];
  for (let k = 0; k < edges.length; k += step) px.push(edges[k]);
  const R = POPUP_SHIFT_RANGE;
  for (let dy = -R; dy <= R; dy++)
    for (let dx = -R; dx <= R; dx++) {
      let ok = 0;
      let n = 0;
      for (const i of px) {
        const x = (i % POPUP_W) + dx;
        const y = Math.floor(i / POPUP_W) + dy;
        if (x < 0 || x >= POPUP_W || y < 0 || y >= POPUP_H) continue;
        n++;
        const d = fine[i] - before[y * POPUP_W + x];
        if (d <= POPUP_PRESENT_TOL && d >= -POPUP_PRESENT_TOL) ok++;
      }
      if (n >= 0.75 * px.length && ok >= POPUP_SHIFT_MATCH * n) return true;
    }
  return false;
}

/** The pixels `idx` look as they did before the gone box `b` came. */
function revertedTo(b: PopupBox, idx: number[], fine: Uint8Array): boolean {
  const before = b.before;
  if (!before) return false;
  let ok = 0;
  for (const i of idx) {
    const d = fine[i] - before[i];
    if (d <= POPUP_PRESENT_TOL && d >= -POPUP_PRESENT_TOL) ok++;
  }
  return ok / idx.length >= POPUP_PRESENT_MIN;
}

function sameBox(a: NowRect, b: NowRect): boolean {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const area = (r: NowRect): number => (r.x1 - r.x0) * (r.y1 - r.y0);
  return inter > 0 && inter / Math.min(area(a), area(b)) >= 0.6;
}

/** A box's own pixels: new, and changed with the rest of it. */
function boxPixels(st: PopupWatchState, members: number[], now: number, onsetAt: number, holdMs: number): number[] {
  const at = st.changedAt;
  const lo = now - POPUP_MAX_AGE_MS;
  const hi = now - holdMs;
  const idx: number[] = [];
  for (const m of members) {
    const r = Math.floor(m / COLS);
    const c = m % COLS;
    for (let y = r * POPUP_TILE; y < (r + 1) * POPUP_TILE; y++)
      for (let x = c * POPUP_TILE; x < (c + 1) * POPUP_TILE; x++) {
        const i = y * POPUP_W + x;
        const t = at[i];
        if (t >= lo && t <= hi && st.jump[i] >= POPUP_JUMP && Math.abs(t - onsetAt) <= POPUP_ONSET_TOL_MS) idx.push(i);
      }
  }
  return idx;
}

function makeBox(st: PopupWatchState, fine: Uint8Array, idx: number[], rect: NowRect, now: number, onsetAt: number): PopupBox {
  const step = Math.max(1, Math.floor(idx.length / POPUP_PROBES));
  const probes: number[] = [];
  for (let k = 0; k < idx.length && probes.length < POPUP_PROBES; k += step) probes.push(idx[k]);
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  // The newest kept frame from before it came.
  let before: Uint8Array | null = null;
  for (const [t, f] of st.snaps) if (t < onsetAt - 150) before = f;
  return {
    id: nextBoxId++,
    rect,
    foundAt: now,
    seenAt: now,
    goneAt: null,
    onsetAt,
    central: cx >= POPUP_CENTRAL_X[0] && cx <= POPUP_CENTRAL_X[1] && cy >= POPUP_CENTRAL_Y[0] && cy <= POPUP_CENTRAL_Y[1],
    probes: Uint32Array.from(probes),
    probeVals: Uint8Array.from(probes.map((i) => fine[i])),
    before,
  };
}

/** The boxes on any picture from `since` on: there now, or gone after it. */
export function popupsSince(st: PopupWatchState, since: number): PopupBox[] {
  return st.boxes.filter((b) => b.goneAt === null || b.goneAt >= since);
}

/** A box's rect grown by a margin (a slide-in that was not quite done, a
 *  drop shadow), clamped to the frame. */
export function popupPadded(rect: NowRect): NowRect {
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  // At least a toast's size: a plate close in shade to the game may show only
  // as its avatar and a few letters.
  const mx = Math.max(0.012, w * 0.06, (POPUP_PAD_MIN_W - w) / 2);
  const my = Math.max(0.02, h * 0.12, (POPUP_PAD_MIN_H - h) / 2);
  const span = (a: number, b: number): [number, number] => {
    // Shift back inside the frame rather than lose the far side.
    if (a < 0) return [0, Math.min(1, b - a)];
    if (b > 1) return [Math.max(0, a - (b - 1)), 1];
    return [a, b];
  };
  const [x0, x1] = span(rect.x0 - mx, rect.x1 + mx);
  const [y0, y1] = span(rect.y0 - my, rect.y1 + my);
  return { x0, y0, x1, y1 };
}
/** Smallest padded box, as a share of the frame. */
export const POPUP_PAD_MIN_W = 0.3;
export const POPUP_PAD_MIN_H = 0.14;

/** Largest crop sent to the glance, in pixels (about 200 image tokens). */
export const POPUP_CROP_MAX_AREA = 640 * 240;
/** Widest crop. */
export const POPUP_CROP_MAX_W = 720;

/**
 * Where to cut a box's crop from a srcW x srcH source, and the size to draw
 * it at: the padded box at the source's own resolution, scaled down only
 * past POPUP_CROP_MAX_AREA / POPUP_CROP_MAX_W.
 */
export function popupCropRect(
  rect: NowRect,
  srcW: number,
  srcH: number,
): { sx: number; sy: number; sw: number; sh: number; w: number; h: number } {
  const p = popupPadded(rect);
  const sx = Math.max(0, Math.floor(p.x0 * srcW));
  const sy = Math.max(0, Math.floor(p.y0 * srcH));
  const sw = Math.max(1, Math.min(srcW, Math.ceil(p.x1 * srcW)) - sx);
  const sh = Math.max(1, Math.min(srcH, Math.ceil(p.y1 * srcH)) - sy);
  const k = Math.min(1, Math.sqrt(POPUP_CROP_MAX_AREA / (sw * sh)), POPUP_CROP_MAX_W / sw);
  return { sx, sy, sw, sh, w: Math.max(1, Math.round(sw * k)), h: Math.max(1, Math.round(sh * k)) };
}

/** True when the box's centre lies inside `zone` (the notification corner). */
export function popupInZone(rect: NowRect, zone: NowRect | null): boolean {
  if (!zone) return false;
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  return cx >= zone.x0 && cx <= zone.x1 && cy >= zone.y0 && cy <= zone.y1;
}

/** What a look sends main about popups (BackseatTick.popups). */
export interface PopupPlan {
  /** Boxes to cover in the look's pictures: new boxes in the notification
   *  corner of a whole-screen share. Each with the span it was on screen. */
  cover: Array<{ rect: NowRect; from: number; to: number | null }>;
  /** Boxes the glance should look at (not central, not covered). */
  ask: PopupBox[];
}

/**
 * Sort the boxes on a look's pictures (`since` = its oldest cell) into the
 * ones to cover (notification corner of a whole-screen share, `zone`) and
 * the ones to ask about. Central boxes are neither: the game put them there.
 */
export function planPopups(st: PopupWatchState, since: number, zone: NowRect | null): PopupPlan {
  const plan: PopupPlan = { cover: [], ask: [] };
  for (const b of popupsSince(st, since)) {
    if (popupInZone(b.rect, zone)) {
      plan.cover.push({ rect: popupPadded(b.rect), from: b.onsetAt - 300, to: b.goneAt });
    } else if (!b.central) {
      plan.ask.push(b);
    }
  }
  return plan;
}

