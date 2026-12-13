/**
 * 261213d (QA4 should-fix 8): how old the screen was when a tick reached
 * main. A tick's `capturedAt` is its newest drawn frame, so this is the delay
 * the player feels before her line even starts: the look's settle time, the
 * composite, and any stall in the source (a window that stopped repainting
 * leaves the ring on an old frame). Kept per tick class for backseat_ended,
 * numbers only.
 */
export type FrameAgeClass = 'user' | 'event' | 'other';

/** Most ages kept per class (a long session keeps its newest). */
const KEEP = 200;

export interface FrameAges {
  user: number[];
  event: number[];
  other: number[];
}

export function createFrameAges(): FrameAges {
  return { user: [], event: [], other: [] };
}

export function noteFrameAge(ages: FrameAges, cls: FrameAgeClass, capturedAt: number, now: number): void {
  if (!Number.isFinite(capturedAt) || capturedAt <= 0) return;
  const list = ages[cls];
  list.push(Math.max(0, Math.round(now - capturedAt)));
  if (list.length > KEEP) list.shift();
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** `frame_age_<class>_p50_ms` / `_max_ms`, only for classes that had ticks. */
export function frameAgeProps(ages: FrameAges): Record<string, number> {
  const out: Record<string, number> = {};
  for (const cls of ['user', 'event', 'other'] as const) {
    const list = ages[cls];
    if (!list.length) continue;
    out[`frame_age_${cls}_p50_ms`] = median(list);
    out[`frame_age_${cls}_max_ms`] = Math.max(...list);
  }
  return out;
}
