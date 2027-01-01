/** Where the labels of the town go when several are shown at once: over their place, or as near to it as there is room (T904). Pure. */
import { EDGE, overSpot, type Point, type Rect, type Size } from '../follow';

/** Air between two labels. */
const GAP = 4;
const STEP = 12;

export interface Label extends Size {
  /** What it is about: the point just over its roof or head. */
  at: Point;
}

const meets = (a: Rect, b: Rect): boolean => a.left < b.right + GAP && b.left < a.right + GAP && a.top < b.bottom + GAP && b.top < a.bottom + GAP;

/**
 * One spot for each label, in the same order. `taken`: what is on the town already (the player, the buttons). A label only lies over
 * something when there is no free spot at all in the window.
 */
export function spread(town: Size, labels: readonly Label[], taken: readonly Rect[], minTop = EDGE): Point[] {
  const used = [...taken];
  const out: Point[] = labels.map(() => ({ x: 0, y: 0 }));
  // From the back of the town to the front, so that neighbours keep their order.
  const order = labels.map((_, i) => i).sort((a, b) => labels[a].at.y - labels[b].at.y || a - b);
  for (const i of order) {
    const l = labels[i];
    const want = overSpot(town, l, l.at, minTop);
    const right = Math.max(EDGE, town.w - EDGE - l.w);
    const low = Math.max(EDGE, town.h - EDGE - l.h);
    let best = want;
    let least = Infinity;
    for (let dy = -Math.ceil(want.y / STEP); want.y + dy * STEP <= low; dy++) {
      const y = Math.max(EDGE, want.y + dy * STEP);
      for (let n = 0; n <= 40; n++) {
        for (const side of n ? [-1, 1] : [1]) {
          const x = want.x + side * n * STEP;
          // Sideways it soon looks like the label of the neighbour.
          const far = Math.abs(y - want.y) + Math.abs(x - want.x) * 1.4;
          if (far >= least || x < EDGE || x > right) continue;
          const r = { left: x, top: y, right: x + l.w, bottom: y + l.h };
          if (used.some((u) => meets(r, u))) continue;
          least = far;
          best = { x, y };
        }
      }
    }
    out[i] = best;
    used.push({ left: best.x, top: best.y, right: best.x + l.w, bottom: best.y + l.h });
  }
  return out;
}
