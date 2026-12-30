// Hair, cloaks and tails follow the step a little late: the lower a row hangs, the more it lags and swings.
import type { Ctx } from './types';
import { Layer, W, H } from './grid';
export function flow(l: Layer, X: Pick<Ctx, 'P' | 'd'>, from: number, { amp = 1.3, len = 15 } = {}): Layer {
  const { P, d } = X,
    b = P.bob;
  if (P.kind === 'idle' && P.f === 1) {
    const c = new Layer();
    for (let y = 0; y < H; y++) {
      const k = (y - from - b) / len;
      const dx = k > 0.45 ? (d === 's' ? -1 : 1) : 0;
      for (let x = 0; x < W; x++) {
        const m = l.get(x, y);
        if (m != null) c.set(x + dx, y, m, l.tone(x, y));
      }
    }
    return c;
  }
  if (P.kind !== 'walk' && !(P.carry && P.f)) return l;
  const ph = P.ph ?? (P.f === 1 ? 0 : Math.PI),
    c = new Layer();
  for (let y = 0; y < H; y++) {
    const k = Math.max(0, Math.min(1.2, (y - from - b) / len));
    let dx = 0;
    if (k > 0)
      dx =
        d === 's'
          ? -Math.round(k * 1.1 + ((k * 0.9 * (1 + Math.sin(ph * 2 - 1.6 * k))) / 2) * amp)
          : Math.round(amp * Math.min(1, k * 1.25) * Math.sin(ph + 0.5 - 1.3 * k));
    for (let x = 0; x < W; x++) {
      const m = l.get(x, y);
      if (m != null) c.set(x + dx, y, m, l.tone(x, y));
    }
  }
  return c;
}
