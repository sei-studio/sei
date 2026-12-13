/**
 * Backseat HUD signal (261213) — the third local wake, for events that happen
 * in ONE PART of the screen: a kill banner, a loot or achievement toast, a
 * level-up line, a boss health bar sliding in, an alert box.
 *
 * Why the existing arms cannot see these. The colour arm asks "did the picture
 * change a lot", over a 32x18 thumbnail split into 4x3 blocks, against a bar
 * of at least JOLT_COLOR_FLOOR (0.15). Measured on the 261213 QA scenes a kill
 * banner moves that number 0.079, a loot toast 0.058, a level-up 0.069, a city
 * alert 0.072: a banner covers a sliver of one big block, and the block mean
 * divides it down into ordinary camera sway. The gain arm hears the shot, not
 * the banner, and fires before it is drawn. So 0/15 kill banners got a look of
 * their own in that pass.
 *
 * What this arm looks for is the SHAPE of a HUD event rather than its size: a
 * small region that changed against a second ago and has held still since.
 *
 *   - a finer thumbnail (HUD_THUMB_W x HUD_THUMB_H, 64x36) split into 8x6
 *     blocks, so a banner fills a real fraction of a block;
 *   - per block, the change against HUD_LOOKBACK_MS ago ("it is new") MINUS
 *     the change against HUD_SETTLE_MS ago ("it is moving") MINUS the median
 *     change across all blocks ("the camera moved"). A banner that popped in
 *     and stays scores its full change; a pan scores about zero everywhere,
 *     and so does an enemy running across one block, a muzzle flash, or a
 *     video playing, because those are still moving at the short lookback;
 *   - the bar is relative (median + HUD_MAD * MAD of this score over the last
 *     HUD_BASELINE_MS, never below HUD_FLOOR), the colour arm's lesson: no
 *     absolute number is right for a calm and a busy game at once;
 *   - it must be LOCAL: when more than HUD_MAX_FRACTION of the blocks clear
 *     the bar, the whole screen changed, and that is the colour arm's switch;
 *   - a banner that goes away is a change of the same shape as one that
 *     appears. A fire whose block now looks like it did just before the last
 *     fire, within HUD_REVERT_MS, is that banner leaving and is swallowed, so
 *     one event is one look, not two.
 *
 * Pure over explicit state like signals.ts, so the worker, the tests and the
 * offline harnesses run this exact code.
 */

export const HUD_THUMB_W = 64;
export const HUD_THUMB_H = 36;
export const HUD_BLOCK_COLS = 8;
export const HUD_BLOCK_ROWS = 6;
/** "It is new": how far back the before picture is taken. A banner that fades
 *  in over half a second is fully drawn inside this. */
export const HUD_LOOKBACK_MS = 1_200;
/** "It has held": a region still changing against this recent a frame is
 *  motion, not a HUD element. */
export const HUD_SETTLE_MS = 300;
/** Motion is discounted at the ratio of the two lookbacks: a region moving
 *  steadily changes about this many times more over HUD_LOOKBACK_MS than over
 *  HUD_SETTLE_MS, so a slow pan or drift scores near zero, while a step (an
 *  element that appeared and holds) changes once and keeps its full score. */
export const HUD_MOTION_K = 4;
/** How much score history the bar is drawn from. */
export const HUD_BASELINE_MS = 15_000;
/** Bar = median + HUD_MAD * MAD of the trailing score, floored. */
export const HUD_MAD = 6;
/** The absolute floor of the bar (0..1, per-block mean channel distance). */
export const HUD_FLOOR = 0.05;
/** More than this share of blocks over the bar = a whole-screen change. */
export const HUD_MAX_FRACTION = 0.34;
/** No HUD fire while the screen as a whole is changing this much (median
 *  block change over the lookback): that is a cut or a camera swing, the
 *  colour arm's business, and a HUD look on top of its switch look would be
 *  two lines about one moment. */
export const HUD_GLOBAL_MAX = 0.1;
/** Minimum gap between two HUD fires. Short: two different toasts a few
 *  seconds apart are two events. Chatter is capped in main, not here.
 *  261213b: 3 s to 1.2 s, so a second kill 2.5 s after the first can fire;
 *  eventLooks.ts folds a burst into one look either way. */
export const HUD_REFRACTORY_MS = 1_200;
/** 261213b (second QA pass): a region that keeps firing is UI churn, not an
 *  event. A card game's hover highlight fired every few seconds, and its
 *  lines used up the event cap so the win screen after it went unremarked.
 *  A fire with HUD_CHURN_MAX earlier fires (suppressed ones included, so the
 *  churn stays quiet while it lasts) within HUD_CHURN_RADIUS blocks in the
 *  last HUD_CHURN_WINDOW_MS is swallowed. A triple kill is three fires and
 *  still gets through. */
export const HUD_CHURN_WINDOW_MS = 60_000;
export const HUD_CHURN_RADIUS = 2;
export const HUD_CHURN_MAX = 3;
/** ...and so is a fire with HUD_CHURN_RATE_MAX earlier fires ANYWHERE in the
 *  last HUD_CHURN_RATE_WINDOW_MS: a highlight hopping along a whole row of
 *  cards leaves any one region, but no game has six real events in 30 s
 *  that a companion should call out one by one. */
export const HUD_CHURN_RATE_WINDOW_MS = 30_000;
export const HUD_CHURN_RATE_MAX = 5;
/** 261213b: the banner watch. At 64x36 a banner's TEXT changing (the second
 *  kill of a multi-kill rewrites the name in the same box) scores about zero,
 *  so after a fire the region it fired on is watched at this finer, grey
 *  resolution for HUD_WATCH_MS, split into HUD_DETAIL_TILE px tiles, and a
 *  tile that changed and held (the same long-minus-motion score) re-fires. */
export const HUD_DETAIL_W = 192;
export const HUD_DETAIL_H = 108;
export const HUD_DETAIL_TILE = 6;
export const HUD_WATCH_MS = 8_000;
/** Above the slow drift of a health bar and a scene swaying behind a
 *  translucent box (0.08-0.12 on the synthetic set); a name rewritten in a
 *  kill banner scores 0.23. */
export const HUD_RETRIGGER_BAR = 0.15;
/** At most this many re-fires per watch (a triple kill). A box whose text
 *  keeps changing (subtitles, a chat line) is not a run of events. */
export const HUD_RETRIGGER_MAX = 2;
/** A re-fire's weight in the churn log: a triple kill is two fires' worth,
 *  so the next kill in that spot a minute later still gets through, and a
 *  subtitle box rewriting itself goes quiet after a couple of lines. */
const HUD_RETRIGGER_WEIGHT = 0.5;
const HUD_DETAIL_TRACE_MS = HUD_LOOKBACK_MS + HUD_SETTLE_MS + 400;
/** A fire that restores the pre-change look of the last fire's block within
 *  this long is that element going away, not a new event. */
export const HUD_REVERT_MS = 30_000;
/** How many recent fires the revert check remembers. */
const HUD_FIRES_KEPT = 4;
/**
 * 261213c (QA3 must-fix 2): a region whose look came back with nothing to say
 * (a subtitle line, a pickup toast, a tooltip: the model answered silence) is
 * routine for this long, and a fire within HUD_ROUTINE_RADIUS blocks of it is
 * not looked at. Saves the model call and the event allowance both.
 */
export const HUD_ROUTINE_MS = 180_000;
export const HUD_ROUTINE_RADIUS = 1;
/** A fire's box this many block columns wide or more, centred away from the
 *  bottom row and the top strip, reads as a banner (a kill, a win, a new
 *  quest) rather than a subtitle line or a corner toast (fireBox). */
export const HUD_BIG_MIN_COLS = 3;
/** Thumbnails kept: the lookback plus slack. */
const HUD_TRACE_MS = HUD_LOOKBACK_MS + 600;

export interface HudState {
  trace: Array<[number, Uint8ClampedArray]>;
  /** Per-block scores over HUD_BASELINE_MS: [t, one score per block]. */
  scoreTrace: Array<[number, number[]]>;
  lastFireAt: number;
  /** Recent fires, newest last: the picture before and at each, so the same
   *  element going away can be recognised (HUD_REVERT_MS). */
  fires: Array<{ at: number; before: Uint8ClampedArray; after: Uint8ClampedArray }>;
  /** 261213b: every fire in the last HUD_CHURN_WINDOW_MS, suppressed or not. */
  churn: Array<{ at: number; block: number; w: number }>;
  /** 261213b: grey HUD_DETAIL_W x HUD_DETAIL_H frames, for the banner watch. */
  detailTrace: Array<[number, Uint8Array]>;
  watch: HudWatch | null;
  /** 261213c: regions whose last look found nothing worth saying. */
  routine: Array<{ block: number; until: number }>;
}

/** 261213b: the region of the last fire, watched for its text changing. */
export interface HudWatch {
  until: number;
  /** In detail pixels, end exclusive. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  block: number;
  /** The region before the first fire and right after the newest one. */
  before: Uint8Array | null;
  after: Uint8Array | null;
  /** The HUD thumbnails either side of the first fire. */
  thumbBefore: Uint8ClampedArray;
  thumbAfter: Uint8ClampedArray;
  refires: number;
  /** 261213c: the box reads as a banner (HUD_BIG_MIN_COLS). */
  big: boolean;
}

export function createHudState(): HudState {
  return { trace: [], scoreTrace: [], lastFireAt: -Infinity, fires: [], churn: [], detailTrace: [], watch: null, routine: [] };
}

/** Empty a state in place (the worker's stop). */
export function resetHudState(st: HudState): void {
  st.trace.length = 0;
  st.scoreTrace.length = 0;
  st.fires.length = 0;
  st.churn.length = 0;
  st.detailTrace.length = 0;
  st.watch = null;
  st.routine.length = 0;
  st.lastFireAt = -Infinity;
}

/** 261213c: the look at this fire found it routine (see HUD_ROUTINE_MS). */
export function markHudRoutine(st: HudState, block: number, now: number): void {
  st.routine = st.routine.filter((r) => r.until > now && r.block !== block);
  st.routine.push({ block, until: now + HUD_ROUTINE_MS });
}

function isRoutine(st: HudState, now: number, block: number): boolean {
  const c = block % HUD_BLOCK_COLS;
  const r = Math.floor(block / HUD_BLOCK_COLS);
  return st.routine.some(
    (x) =>
      x.until > now &&
      Math.abs((x.block % HUD_BLOCK_COLS) - c) <= HUD_ROUTINE_RADIUS &&
      Math.abs(Math.floor(x.block / HUD_BLOCK_COLS) - r) <= HUD_ROUTINE_RADIUS,
  );
}

/** RGBA to the grey detail frame the banner watch reads. */
export function toGrey(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  return out;
}

/** Per-block mean channel distance between two RGBA images of w x h, in a
 *  cols x rows split, row-major. The last block in each direction absorbs the
 *  remainder. 0..1. */
export function gridBlockDeltas(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  w: number,
  h: number,
  cols: number,
  rows: number,
): number[] {
  const out: number[] = [];
  const bw = Math.floor(w / cols);
  const bh = Math.floor(h / rows);
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      let sum = 0;
      let n = 0;
      const x1 = bc === cols - 1 ? w : (bc + 1) * bw;
      const y1 = br === rows - 1 ? h : (br + 1) * bh;
      for (let y = br * bh; y < y1; y++) {
        for (let x = bc * bw; x < x1; x++) {
          const i = (y * w + x) * 4;
          sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
          n++;
        }
      }
      out.push(n ? sum / (n * 3 * 255) : 0);
    }
  }
  return out;
}

function hudBlockDeltas(a: Uint8ClampedArray, b: Uint8ClampedArray): number[] {
  return gridBlockDeltas(a, b, HUD_THUMB_W, HUD_THUMB_H, HUD_BLOCK_COLS, HUD_BLOCK_ROWS);
}

/** One block's mean distance between two HUD thumbnails. */
function blockDistance(a: Uint8ClampedArray, b: Uint8ClampedArray, block: number): number {
  const bw = Math.floor(HUD_THUMB_W / HUD_BLOCK_COLS);
  const bh = Math.floor(HUD_THUMB_H / HUD_BLOCK_ROWS);
  const bc = block % HUD_BLOCK_COLS;
  const br = Math.floor(block / HUD_BLOCK_COLS);
  const x1 = bc === HUD_BLOCK_COLS - 1 ? HUD_THUMB_W : (bc + 1) * bw;
  const y1 = br === HUD_BLOCK_ROWS - 1 ? HUD_THUMB_H : (br + 1) * bh;
  let sum = 0;
  let n = 0;
  for (let y = br * bh; y < y1; y++) {
    for (let x = bc * bw; x < x1; x++) {
      const i = (y * HUD_THUMB_W + x) * 4;
      sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      n++;
    }
  }
  return n ? sum / (n * 3 * 255) : 0;
}

function med(xs: number[]): number {
  if (!xs.length) return NaN;
  const v = [...xs].sort((p, q) => p - q);
  return v[Math.floor(v.length / 2)];
}

/** Nearest retained thumbnail to `now - ageMs`, only once the trace reaches
 *  back that far (signals.thumbAt's rule). */
function hudThumbAt(st: HudState, now: number, ageMs: number): Uint8ClampedArray | null {
  const target = now - ageMs;
  let best: Uint8ClampedArray | null = null;
  let bestGap = Infinity;
  let reaches = false;
  for (const [t, th] of st.trace) {
    if (t <= target) reaches = true;
    const gap = Math.abs(t - target);
    if (gap < bestGap) {
      bestGap = gap;
      best = th;
    }
  }
  return reaches ? best : null;
}

export interface HudReading {
  /** The firing block's score: new-and-holding change above the screen's own motion. */
  score: number;
  /** Which block (row-major over HUD_BLOCK_COLS x HUD_BLOCK_ROWS). */
  block: number;
  /** Share of blocks whose score cleared their own bar. */
  fraction: number;
  /** The firing block's bar. */
  bar: number;
  /** 261213b: a re-fire from the banner watch (the text in the box changed). */
  retrigger?: boolean;
  /** 261213c: the changed box reads as a banner, not a subtitle or a toast. */
  big?: boolean;
}

/**
 * Each block's bar: median + HUD_MAD * MAD of THAT block's trailing score,
 * floored. Per block, because motion is not spread evenly: a barn edge
 * swaying in the sky, a minimap, a weapon bobbing at the bottom all score
 * steadily in their own blocks, and one bar for the whole screen would be set
 * by the busiest of them and hide a banner over calm ground.
 */
export function hudBars(st: HudState): number[] {
  const n = HUD_BLOCK_COLS * HUD_BLOCK_ROWS;
  if (st.scoreTrace.length < 8) return new Array<number>(n).fill(HUD_FLOOR);
  const out: number[] = [];
  for (let b = 0; b < n; b++) {
    const xs = st.scoreTrace.map((s) => s[1][b]);
    const m = med(xs);
    const spread = med(xs.map((x) => Math.abs(x - m)));
    out.push(Math.max(HUD_FLOOR, m + HUD_MAD * spread));
  }
  return out;
}

/** Per-block scores for the current thumbnail, or null while the trace is short. */
export function hudScores(
  st: HudState,
  now: number,
  thumb: Uint8ClampedArray,
): { scores: number[]; before: Uint8ClampedArray; global: number } | null {
  const before = hudThumbAt(st, now, HUD_LOOKBACK_MS);
  const recent = hudThumbAt(st, now, HUD_SETTLE_MS);
  const earlier = hudThumbAt(st, now, HUD_LOOKBACK_MS + HUD_SETTLE_MS);
  if (!before || !recent || !earlier) return null;
  const long = hudBlockDeltas(thumb, before);
  const short = hudBlockDeltas(thumb, recent);
  // The region was ALSO still just before the change: an element appearing
  // is a step between two steady pictures. A camera that pans and then stops
  // has the same "changed, now still" shape at the end, but was moving at
  // the start.
  const pre = hudBlockDeltas(before, earlier);
  const global = med(long);
  return {
    scores: long.map((d, i) => d - HUD_MOTION_K * Math.max(short[i], pre[i]) - global),
    before,
    global,
  };
}

/** The reading for the current thumbnail against the current bars (no state change). */
export function hudReading(
  st: HudState,
  now: number,
  thumb: Uint8ClampedArray,
): (HudReading & { before: Uint8ClampedArray; scores: number[]; global: number }) | null {
  const sc = hudScores(st, now, thumb);
  if (!sc) return null;
  const bars = hudBars(st);
  let block = 0;
  let over = 0;
  for (let i = 0; i < sc.scores.length; i++) {
    if (sc.scores[i] >= bars[i]) over++;
    if (sc.scores[i] - bars[i] > sc.scores[block] - bars[block]) block = i;
  }
  return {
    score: sc.scores[block],
    block,
    fraction: over / sc.scores.length,
    bar: bars[block],
    before: sc.before,
    scores: sc.scores,
    global: sc.global,
  };
}

/**
 * Feed one HUD thumbnail (callers throttle to ~10 Hz, like pushThumb) and
 * decide whether a HUD event just landed. Returns the reading when it fires.
 * The bars are read before the current scores join the trace, and the trace
 * is updated before any early return, the same ordering decideJolt relies on.
 */
export function decideHud(
  st: HudState,
  now: number,
  thumb: Uint8ClampedArray,
  detail?: Uint8Array,
): HudReading | null {
  if (detail) {
    st.detailTrace.push([now, detail]);
    while (st.detailTrace.length && now - st.detailTrace[0][0] > HUD_DETAIL_TRACE_MS) st.detailTrace.shift();
  }
  const r = hudReading(st, now, thumb);
  st.trace.push([now, thumb]);
  while (st.trace.length && now - st.trace[0][0] > HUD_TRACE_MS) st.trace.shift();
  if (!r) return null;
  st.scoreTrace.push([now, r.scores]);
  while (st.scoreTrace.length && now - st.scoreTrace[0][0] > HUD_BASELINE_MS) st.scoreTrace.shift();
  // Not enough history for a bar that means anything yet.
  if (st.scoreTrace.length < 20) return null;
  if (r.global > HUD_GLOBAL_MAX) return null;
  if (now - st.lastFireAt < HUD_REFRACTORY_MS) return null;
  if (r.score >= r.bar && r.fraction <= HUD_MAX_FRACTION && !isRevert(st, now, thumb, r.block, r.bar)) {
    st.lastFireAt = now;
    st.fires.push({ at: now, before: r.before, after: thumb });
    while (st.fires.length > HUD_FIRES_KEPT) st.fires.shift();
    if (isChurn(st, now, r.block) || isRoutine(st, now, r.block)) {
      st.watch = null;
      return null;
    }
    const box = fireBox(thumb, r.before, r.block);
    st.watch = detail ? startWatch(st, now, thumb, r.before, r.block, detail, box) : null;
    return { score: r.score, block: r.block, fraction: r.fraction, bar: r.bar, ...(box.big ? { big: true } : {}) };
  }
  if (st.watch && detail) return watchStep(st, now, thumb, detail, r.fraction);
  return null;
}

/** The element of an earlier fire going away: the firing block had changed
 *  at that fire and now looks like it did just before it again. */
function isRevert(st: HudState, now: number, thumb: Uint8ClampedArray, block: number, bar: number): boolean {
  for (const f of st.fires) {
    if (now - f.at > HUD_REVERT_MS) continue;
    const changed = blockDistance(f.after, f.before, block);
    if (changed >= bar && blockDistance(thumb, f.before, block) < changed / 3) return true;
  }
  return false;
}

/** Record this fire and say whether its region has been firing too often. */
function isChurn(st: HudState, now: number, block: number, w = 1): boolean {
  while (st.churn.length && now - st.churn[0].at > HUD_CHURN_WINDOW_MS) st.churn.shift();
  const c = block % HUD_BLOCK_COLS;
  const r = Math.floor(block / HUD_BLOCK_COLS);
  let near = 0;
  let recent = 0;
  for (const f of st.churn) {
    if (
      Math.abs((f.block % HUD_BLOCK_COLS) - c) <= HUD_CHURN_RADIUS &&
      Math.abs(Math.floor(f.block / HUD_BLOCK_COLS) - r) <= HUD_CHURN_RADIUS
    )
      near += f.w;
    if (now - f.at <= HUD_CHURN_RATE_WINDOW_MS) recent += f.w;
  }
  st.churn.push({ at: now, block, w });
  return near >= HUD_CHURN_MAX || recent >= HUD_CHURN_RATE_MAX;
}

function detailAt(st: HudState, now: number, ageMs: number): Uint8Array | null {
  const target = now - ageMs;
  let best: Uint8Array | null = null;
  let bestGap = Infinity;
  let reaches = false;
  for (const [t, d] of st.detailTrace) {
    if (t <= target) reaches = true;
    const gap = Math.abs(t - target);
    if (gap < bestGap) {
      bestGap = gap;
      best = d;
    }
  }
  return reaches ? best : null;
}

/** Mean grey distance over a rectangle of two detail frames, 0..1. */
function rectDistance(a: Uint8Array, b: Uint8Array, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * HUD_DETAIL_W + x;
      sum += Math.abs(a[i] - b[i]);
      n++;
    }
  }
  return n ? sum / (n * 255) : 0;
}

/** The fire's region in blocks: every touching block that changed at least
 *  half as much as the firing one (a banner spans several). Grown from the
 *  firing block: the banner, not every other thing that moved (a kill
 *  counter in the far corner would stretch the box over the scene). */
function fireBox(
  thumb: Uint8ClampedArray,
  before: Uint8ClampedArray,
  block: number,
): { c0: number; r0: number; c1: number; r1: number; big: boolean } {
  const top = blockDistance(thumb, before, block);
  let c0 = block % HUD_BLOCK_COLS;
  let r0 = Math.floor(block / HUD_BLOCK_COLS);
  let c1 = c0;
  let r1 = r0;
  const seen = new Set<number>([block]);
  const queue = [block];
  while (queue.length) {
    const b = queue.shift()!;
    const bc = b % HUD_BLOCK_COLS;
    const br = Math.floor(b / HUD_BLOCK_COLS);
    c0 = Math.min(c0, bc);
    c1 = Math.max(c1, bc);
    r0 = Math.min(r0, br);
    r1 = Math.max(r1, br);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const nc = bc + dc;
        const nr = br + dr;
        if (nc < 0 || nr < 0 || nc >= HUD_BLOCK_COLS || nr >= HUD_BLOCK_ROWS) continue;
        const nb = nr * HUD_BLOCK_COLS + nc;
        if (seen.has(nb)) continue;
        seen.add(nb);
        if (blockDistance(thumb, before, nb) >= top / 2) queue.push(nb);
      }
    }
  }
  // A banner: wide, and centred neither in the bottom row (where subtitle
  // lines sit, one or two lines reaching up into the row above) nor in the
  // top strip (tickers, objective bars). A corner toast is too narrow.
  const mid = (r0 + r1) / 2;
  const big = c1 - c0 + 1 >= HUD_BIG_MIN_COLS && mid >= 0.5 && mid < HUD_BLOCK_ROWS - 1.5;
  return { c0, r0, c1, r1, big };
}

/** The banner watch over the fire's box, in detail pixels. */
function startWatch(
  st: HudState,
  now: number,
  thumb: Uint8ClampedArray,
  before: Uint8ClampedArray,
  block: number,
  detail: Uint8Array,
  box: { c0: number; r0: number; c1: number; r1: number; big: boolean },
): HudWatch {
  const { c0, r0, c1, r1 } = box;
  const bw = HUD_DETAIL_W / HUD_BLOCK_COLS;
  const bh = HUD_DETAIL_H / HUD_BLOCK_ROWS;
  return {
    until: now + HUD_WATCH_MS,
    x0: Math.round(c0 * bw),
    y0: Math.round(r0 * bh),
    x1: Math.round((c1 + 1) * bw),
    y1: Math.round((r1 + 1) * bh),
    block,
    before: detailAt(st, now, HUD_LOOKBACK_MS),
    after: detail,
    thumbBefore: before,
    thumbAfter: thumb,
    refires: 0,
    big: box.big,
  };
}

/** One frame of the banner watch: re-fire when a tile in the region changed
 *  and has held since (its text was rewritten), end it when the region is
 *  back to how it looked before the first fire (the banner went away). */
function watchStep(
  st: HudState,
  now: number,
  thumb: Uint8ClampedArray,
  detail: Uint8Array,
  fraction: number,
): HudReading | null {
  const w = st.watch!;
  if (now > w.until || w.refires >= HUD_RETRIGGER_MAX) {
    st.watch = null;
    return null;
  }
  // A rewrite is invisible at HUD resolution (text too small to move a
  // 64x36 block); the banner leaving, or something else covering it, is not.
  // Once the coarse block has moved off how it looked after the fire, this
  // is a different picture and the HUD arm proper decides about it.
  const shownCoarse = blockDistance(w.thumbAfter, w.thumbBefore, w.block);
  if (blockDistance(thumb, w.thumbAfter, w.block) > shownCoarse / 2) {
    st.watch = null;
    return null;
  }
  if (w.before && w.after) {
    const shown = rectDistance(w.after, w.before, w.x0, w.y0, w.x1, w.y1);
    if (rectDistance(detail, w.before, w.x0, w.y0, w.x1, w.y1) < shown / 3) {
      st.watch = null;
      return null;
    }
  }
  const long = detailAt(st, now, HUD_LOOKBACK_MS);
  const recent = detailAt(st, now, HUD_SETTLE_MS);
  const earlier = detailAt(st, now, HUD_LOOKBACK_MS + HUD_SETTLE_MS);
  // Held for twice the settle time: a background swaying behind a
  // translucent banner is briefly still at each turn of the sway.
  const held = detailAt(st, now, 2 * HUD_SETTLE_MS);
  if (!long || !recent || !earlier || !held) return null;
  // Per tile: the HUD arm's own score, less the region's median change (the
  // scene behind a translucent banner moving with the camera).
  const longs: number[] = [];
  const scores: number[] = [];
  for (let y = w.y0; y + HUD_DETAIL_TILE <= w.y1; y += HUD_DETAIL_TILE) {
    for (let x = w.x0; x + HUD_DETAIL_TILE <= w.x1; x += HUD_DETAIL_TILE) {
      const x1 = x + HUD_DETAIL_TILE;
      const y1 = y + HUD_DETAIL_TILE;
      const l = rectDistance(detail, long, x, y, x1, y1);
      longs.push(l);
      scores.push(
        l -
          HUD_MOTION_K *
            Math.max(
              rectDistance(detail, recent, x, y, x1, y1),
              rectDistance(detail, held, x, y, x1, y1) / 2,
              rectDistance(long, earlier, x, y, x1, y1),
            ),
      );
    }
  }
  const base = med(longs);
  const best = scores.length ? Math.max(...scores) - (Number.isNaN(base) ? 0 : base) : -Infinity;
  if (best < HUD_RETRIGGER_BAR) return null;
  st.lastFireAt = now;
  if (isChurn(st, now, w.block, HUD_RETRIGGER_WEIGHT)) {
    st.watch = null;
    return null;
  }
  w.until = now + HUD_WATCH_MS;
  w.after = detail;
  w.refires++;
  return { score: best, block: w.block, fraction, bar: HUD_RETRIGGER_BAR, retrigger: true, ...(w.big ? { big: true } : {}) };
}
