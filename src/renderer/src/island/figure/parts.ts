import type { Mats, Side } from './types';
import raw from './parts.json';
import { Layer, W, H } from './grid';
export interface Painted {
  kind: string;
  dirs: Record<Side, string[]>;
}
/** Painted parts, 48 rows of 32 characters per side. extra.ts adds the ones made in code. */
export const PARTS: Record<string, Painted> = { ...(raw as Record<string, Painted>) };
// part -> layer; mats = {main,sec,met,gls,skin}; keep(x,y) filters
export function part(name: string, dir: Side, mats: Mats, { dy = 0, keep = null, skin = false }: { dy?: number; keep?: ((x: number, y: number) => boolean | undefined) | null; skin?: boolean } = {}): Layer {
  const l = new Layer(),
    r = PARTS[name]?.dirs[dir];
  if (!r) return l;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c = r[y][x];
      if (c === '.') continue;
      if (keep && !keep(x, y)) continue;
      const n = c.charCodeAt(0);
      let m: string, t: number;
      if (n < 58) {
        m = mats.main;
        t = n - 48;
      } else {
        const k = n - 97,
          g = (k / 6) | 0;
        t = k % 6;
        m = [mats.sec, mats.met, mats.gls, 'skin'][g];
        if (g === 3 && !skin) continue;
      }
      l.set(x, y + dy, m, t);
    }
  return l;
}
