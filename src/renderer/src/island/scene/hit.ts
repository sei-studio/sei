/** What a click means. Works on the numbers the picture was drawn with, so it is as exact as the picture. No drawing here. */
import { unproject, type Cam, type Origin } from './camera';
import { WATER, FALLS, type Item } from './layout';
import type { WalkMap } from './walkmap';
import type { Hit } from './index';

/** One pixel of the finished picture: which thing it shows (255 nothing, 0 land, 200 and up water) and how far away it is. */
export interface Sample { id: number; depth: number }
export type Look = (x: number, y: number) => Sample | null;

/** A drawn figure: where its cell lies in the picture and which of its pixels are painted. */
export interface Drawn { id: string; x: number; y: number; w: number; h: number; footY: number; depth: number; solid: (x: number, y: number) => boolean }

/** ids of water in the picture; must agree with the engine */
export const WATER_ID = 200, FALL_ID = 220, SKY = 255;
if (WATER.length > FALL_ID - WATER_ID || FALLS.length > SKY - FALL_ID) throw new Error('island: too much water');

/** The same test the figure shader makes: is this pixel of the figure in front of the picture? */
export const inFront = (d: Drawn, y: number, scene: number): boolean => d.depth - 0.25 - (Math.max(d.footY - y, 0) / 29.39) * 0.5 < scene;

/** Rings of pixels, nearest first. */
function rings(n: number): [number, number][] {
  const o: [number, number][] = [];
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) <= n + 0.5) o.push([i, j]);
  return o.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
}

export interface Scene { /** the picture before things faded */ faded?: Look; items: Item[]; map: WalkMap; people: Drawn[]; cam: Cam; origin: Origin }

/**
 * x, y: whole picture pixels. `reach`: how many pixels beside a thing still count when the click itself lands on nothing useful.
 */
export function hitAt(x: number, y: number, reach: number, look: Look, s: Scene): Hit | null {
  const person = (px: number, py: number): string | null => {
    let best: Drawn | null = null;
    for (const d of s.people) {
      const lx = px - d.x, ly = py - d.y;
      if (lx < 0 || ly < 0 || lx >= d.w || ly >= d.h || !d.solid(lx, ly) || !inFront(d, py, look(px, py)?.depth ?? 99)) continue;
      if (!best || d.depth < best.depth) best = d;
    }
    return best && best.id;
  };
  const building = (px: number, py: number, from = look): Hit | null => {
    const id = from(px, py)?.id ?? SKY, b = id > 0 && id <= s.items.length ? s.items[id - 1].building : undefined;
    return b ? { kind: 'building', id: b } : null;
  };
  const exact = person(x, y);
  if (exact) return { kind: 'person', id: exact };
  const at = building(x, y);
  if (at) return at;
  const pale = s.faded && building(x, y, s.faded); // a see-through building can still be clicked
  if (pale) return pale;
  // Figures are thin: two pixels beside one still means it.
  const around = rings(reach);
  for (const [i, j] of around) if (Math.hypot(i, j) <= Math.min(2, reach)) { const p = person(x + i, y + j); if (p) return { kind: 'person', id: p }; }
  const g = groundAt(x, y, look, s);
  if (g) return g;
  for (const [i, j] of around) { const b = building(x + i, y + j); if (b) return b; }
  return null;
}

function groundAt(x: number, y: number, look: Look, s: Scene): Hit | null {
  const q = look(x, y);
  if (!q || q.id >= WATER_ID) return null;
  const p = unproject(x + 0.5, y + 0.5, q.depth, s.cam, s.origin), near = (px: number, py: number, z: number, r: number): Hit | null => {
    const f = s.map.nearest(px, py, z, r);
    return f && { kind: 'ground', x: f.x, y: f.y };
  };
  const h = s.map.heightAt(p[0], p[1]);
  if (q.id === 0) return Math.abs(h - p[2]) < 0.22 ? near(p[0], p[1], h, 0.6) : null; // a wall, a root or a hanging plant is no ground
  const i = s.items[q.id - 1];
  if (/^(stairs|bridge|jetty)/.test(i.model)) return near(p[0], p[1], p[2], 0.6);
  return p[2] - i.at[2] < 0.75 ? near(p[0], p[1], i.at[2], 0.9) : null; // small plants and stones: the grass beside them
}
