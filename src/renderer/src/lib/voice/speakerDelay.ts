/**
 * How late the speakers play (261227, T847).
 *
 * An AirPlay speaker plays 1 to 2 seconds behind the app, some Bluetooth ones
 * half a second, and nothing in the browser says so reliably. The echo gate
 * has to know: once her clip has ended for the app, her voice can still reach
 * the mic for that long (echoGate.ts, ECHO_TAIL_MS).
 *
 * This measures it. The loudness of what was played (playbackReference.ts) is
 * laid over the loudness of what the mic heard, at every delay up to
 * DELAY_MAX_MS, and the delay where the two rise and fall together is the
 * speakers'. Pure arithmetic on levels: no audio is kept, and no words are
 * looked at (a player repeating her words reads the same as a late echo).
 *
 * A delay that is too long silently drops real answers, which is worse than
 * the echo it stops, so one match is not believed:
 *   - only moments when she was really playing are compared, in chunks of
 *     CHUNK_SAMPLES. Pauses are left out of BOTH sides, which is also what
 *     keeps "she talks, then the player talks" from looking like an echo;
 *   - a chunk matches when one delay stands out (CLEAR_R, CLEAR_LEAD);
 *   - a delay counts when two chunks agree on it (or one and the unfinished
 *     one after it, REST_SAMPLES) AND it still explains the recent chunks on
 *     average (SUPPORT_R). So it needs three to five seconds of her voice, and
 *     a wrong or outdated one is gone after a few more lines.
 *
 * Chosen on simulated rooms (levels only): a true delay read 0.8 to 0.95 in
 * nearly every chunk, over noise, music or a second voice. With nothing of
 * her in the mic a chunk matched somewhere at most 1 time in 100. The worst
 * case is speech that never stops, such as a television.
 */
import { ENV_STEP_MS, pushEnv, type EnvSample } from './echoGate';

/** The mic hears nothing early; the slack is for how both sides are stamped. */
const DELAY_MIN_MS = -128;
/** AirPlay buffers two seconds; the rest is the mic's own path. */
export const DELAY_MAX_MS = 2_600;
/** Two seconds of her voice. */
const CHUNK_SAMPLES = 62;
/** What is left over after the last whole chunk can back it up from here on, so
 *  that one line of about three seconds is enough. */
const REST_SAMPLES = 31;
/** How well the best delay has to fit... */
const CLEAR_R = 0.7;
/** ...and by how much it has to beat every delay not next to it. */
const CLEAR_LEAD = 0.25;
const NEXT_TO_MS = 160;
/** Two chunks mean the same delay. */
const AGREE_MS = 96;
/** The chunks that decide, newest last, and how well the delay has to fit
 *  them on average. */
const RECENT_CHUNKS = 8;
const SUPPORT_R = 0.4;
/** Below its peak by more than this, a level is the room and not her. */
const RANGE_DB = 25;
/** A chunk compares against the mic only where the mic was open. */
const MIN_COVERAGE = 0.9;
/** Mic levels are kept this long, and her older samples are not waited for. */
const KEEP_MS = 60_000;

const DELAYS: number[] = [];
for (let d = DELAY_MIN_MS; d <= DELAY_MAX_MS; d += ENV_STEP_MS) DELAYS.push(d);

export interface SpeakerDelay {
  /** One mic level, as it arrives. */
  mic(t: number, db: number): void;
  /** One level of her voice, stamped with when the app played it. */
  played(t: number, db: number): void;
  /** The output changed: nothing measured so far holds. */
  reset(now: number): void;
  /** The delay the speakers are known to have, ms, or null. */
  delayMs(): number | null;
  /** Chunks compared, and how many of them matched something (analytics). */
  counts(): { checks: number; matches: number };
}

interface Chunk {
  ref: EnvSample[];
  /** When the last of it was played. */
  end: number;
  /** Fit at each of DELAYS; null = the mic has not got there, or was closed. */
  fit: Array<number | null>;
  /** The delay that stands out, if one does. */
  clear: number | null;
}

/** Level of `samples` (oldest first) nearest to `t`, or null in a gap. */
function levelAt(samples: readonly EnvSample[], t: number): number | null {
  let lo = 0;
  let hi = samples.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const near = lo > 0 && t - samples[lo - 1].t < samples[lo].t - t ? samples[lo - 1] : samples[lo];
  return Math.abs(near.t - t) <= ENV_STEP_MS * 2 ? near.db : null;
}

/** Levels less their mean, the quiet end cut off at RANGE_DB below the peak. */
function shape(db: number[]): number[] {
  let peak = -Infinity;
  for (const v of db) peak = Math.max(peak, v);
  const cut = db.map((v) => Math.max(v, peak - RANGE_DB));
  const mean = cut.reduce((a, v) => a + v, 0) / cut.length;
  return cut.map((v) => v - mean);
}

/** Pearson r of the two contours; null when the mic was closed for much of it. */
function fitAt(ref: readonly EnvSample[], mic: readonly EnvSample[], delay: number): number | null {
  const a: number[] = [];
  const b: number[] = [];
  for (const s of ref) {
    const m = levelAt(mic, s.t + delay);
    if (m === null) continue;
    a.push(s.db);
    b.push(m);
  }
  if (a.length < ref.length * MIN_COVERAGE) return null;
  const x = shape(a);
  const y = shape(b);
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < x.length; i += 1) {
    xy += x[i] * y[i];
    xx += x[i] * x[i];
    yy += y[i] * y[i];
  }
  // A steady level (a silent room, a fan) has no shape to compare.
  if (xx < x.length || yy < y.length) return 0;
  return xy / Math.sqrt(xx * yy);
}

function clearDelay(fit: ReadonlyArray<number | null>): number | null {
  let best = -1;
  for (let i = 0; i < fit.length; i += 1) if ((fit[i] ?? -1) > (best < 0 ? 0 : fit[best]!)) best = i;
  if (best < 0 || fit[best]! < CLEAR_R) return null;
  for (let i = 0; i < fit.length; i += 1) {
    if (Math.abs(DELAYS[i] - DELAYS[best]) > NEXT_TO_MS && (fit[i] ?? 0) > fit[best]! - CLEAR_LEAD) return null;
  }
  return DELAYS[best];
}

/** The best fit a chunk has within AGREE_MS of `delay`. */
function fitNear(c: Chunk, delay: number): number {
  let r = 0;
  for (let i = 0; i < DELAYS.length; i += 1) {
    if (Math.abs(DELAYS[i] - delay) <= AGREE_MS) r = Math.max(r, c.fit[i] ?? 0);
  }
  return r;
}

export function createSpeakerDelay(): SpeakerDelay {
  const micLevels: EnvSample[] = [];
  let waiting: EnvSample[] = [];
  /** Played, and the mic has not yet had DELAY_MAX_MS to hear it. */
  let open: Chunk[] = [];
  let recent: Chunk[] = [];
  let since = 0;
  let checks = 0;
  let matches = 0;

  /** Compare what the mic has reached. A chunk's far delays come later. */
  function compare(c: Chunk): void {
    const heardTo = micLevels.at(-1)?.t ?? 0;
    c.fit = DELAYS.map((d, i) => c.fit[i] ?? (c.end + d <= heardTo ? fitAt(c.ref, micLevels, d) : null));
    c.clear = clearDelay(c.fit);
  }

  /** Does the unfinished chunk say `delay` too? */
  function restFits(delay: number): boolean {
    if (waiting.length < REST_SAMPLES) return false;
    return DELAYS.some((d) => Math.abs(d - delay) <= AGREE_MS && (fitAt(waiting, micLevels, d) ?? 0) >= CLEAR_R);
  }

  function settle(t: number): void {
    while (open.length && open[0].end + DELAY_MAX_MS <= t) {
      const c = open.shift()!;
      compare(c);
      // Muted all through: it says nothing either way.
      if (c.fit.every((r) => r === null)) continue;
      checks += 1;
      if (c.clear !== null) matches += 1;
      recent.push(c);
      if (recent.length > RECENT_CHUNKS) recent.shift();
    }
  }

  return {
    mic(t, db) {
      pushEnv(micLevels, t, db, KEEP_MS);
      settle(t);
    },
    played(t, db) {
      if (t <= since) return;
      if (waiting.length && t - waiting[0].t > KEEP_MS / 2) waiting = waiting.filter((s) => t - s.t <= KEEP_MS / 2);
      waiting.push({ t, db });
      if (waiting.length < CHUNK_SAMPLES) return;
      open.push({ ref: waiting, end: Math.max(...waiting.map((s) => s.t)), fit: [], clear: null });
      waiting = [];
      if (open.length > RECENT_CHUNKS) open.shift(); // the mic is off: nothing closes them
    },
    reset(now) {
      since = now;
      waiting = [];
      open = [];
      recent = [];
    },
    delayMs() {
      // A chunk still open already counts when it matches: the first lines of
      // a call are when it matters. One that does not may only be early.
      for (const c of open) compare(c);
      const all = [...recent, ...open.filter((c) => c.clear !== null)].slice(-RECENT_CHUNKS);
      let best: { delay: number; support: number } | null = null;
      for (const c of all) {
        if (c.clear === null) continue;
        const same = all.filter((o) => o.clear !== null && Math.abs(o.clear - c.clear!) <= AGREE_MS);
        if (same.length < 2 && !restFits(c.clear)) continue;
        const support = all.reduce((a, o) => a + fitNear(o, c.clear!), 0) / all.length;
        if (support < SUPPORT_R || (best && support < best.support)) continue;
        const sorted = same.map((o) => o.clear!).sort((a, b) => a - b);
        best = { delay: sorted[sorted.length >> 1], support };
      }
      return best ? Math.max(0, best.delay) : null;
    },
    counts: () => ({ checks, matches }),
  };
}
