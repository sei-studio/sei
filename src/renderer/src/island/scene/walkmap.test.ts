import { describe, expect, it } from 'vitest';
import { BUILDING_IDS, DOORS, ITEMS, LAND, MODELS, STROLL, WATER } from './layout';
import { CELL, WalkMap, type Spot } from './walkmap';

const map = new WalkMap();
const onBridge = (s: Spot): boolean => { const b = ITEMS.find((i) => i.model === 'bridge')!; return Math.abs(s.x - b.at[0]) < 1.7 && Math.abs(s.y - b.at[1]) < 0.3; };
const inWater = (s: Spot): boolean => WATER.some((w) => {
  const r = w.round ?? 0, dx = Math.max(w.x[0] + r - s.x, s.x - w.x[1] + r, 0), dy = Math.max(w.y[0] + r - s.y, s.y - w.y[1] + r, 0);
  return s.x > w.x[0] && s.x < w.x[1] && s.y > w.y[0] && s.y < w.y[1] && (!r || Math.hypot(dx, dy) < r) && map.heightAt(s.x, s.y) < w.z + 1.6;
});
const slabs = ITEMS.filter((i) => MODELS[i.model].tiles);
const inHouse = (s: Spot): boolean => slabs.some((i) => { const n = MODELS[i.model].tiles!; return s.x > i.at[0] && s.x < i.at[0] + n && s.y > i.at[1] && s.y < i.at[1] + n; });
const onLand = (s: Spot): boolean => LAND.some((b) => s.x > b.x[0] && s.x < b.x[1] && s.y > b.y[0] && s.y < b.y[1]) || s.y > 15;

/** Walks a way in tiny steps and gives back what is wrong with it. */
function faults(a: Spot, way: Spot[]): string[] {
  const bad: string[] = [];
  let p = a, z = map.heightAt(a.x, a.y);
  for (const q of way) {
    const n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 0.02));
    for (let i = 1; i <= n; i++) {
      const s = { x: p.x + ((q.x - p.x) * i) / n, y: p.y + ((q.y - p.y) * i) / n }, h = map.heightAt(s.x, s.y);
      if (!map.isFree(s.x, s.y)) bad.push(`not walkable ${s.x.toFixed(2)},${s.y.toFixed(2)}`);
      if (inWater(s) && !onBridge(s)) bad.push(`in water ${s.x.toFixed(2)},${s.y.toFixed(2)}`);
      if (inHouse(s)) bad.push(`in a wall ${s.x.toFixed(2)},${s.y.toFixed(2)}`);
      if (Math.abs(h - z) > 0.31) bad.push(`jump of ${(h - z).toFixed(2)} at ${s.x.toFixed(2)},${s.y.toFixed(2)}`);
      z = h;
    }
    p = q;
  }
  return bad;
}

describe('walk map', () => {
  it('has every door and every waiting spot on walkable ground', () => {
    for (const b of BUILDING_IDS) { const [x, y] = DOORS[b], s = map.nearest(x, y); expect(s, b).not.toBeNull(); expect(Math.hypot(s!.x - x, s!.y - y), b).toBeLessThan(0.15); }
    for (const [x, y] of STROLL) expect(map.isFree(x, y), `${x},${y}`).toBe(true);
  });

  it('never lies in water, in a wall or off the island', () => {
    let n = 0;
    for (let k = 0; k < map.free.length; k++) if (map.free[k]) { n++; const s = map.spot(k); expect((inWater(s) && !onBridge(s)) || inHouse(s) || !onLand(s), JSON.stringify(s)).toBe(false); }
    expect(n * CELL * CELL).toBeGreaterThan(70); // tiles of open ground
  });

  it('leads from every building to every other over walkable ground only', () => {
    for (const a of BUILDING_IDS) for (const b of BUILDING_IDS) if (a !== b) {
      const s = map.nearest(...DOORS[a])!, t = map.nearest(...DOORS[b])!, way = map.path(s, t);
      expect(way, `${a} to ${b}`).not.toBeNull();
      expect(way!.at(-1)).toEqual(t);
      expect(faults(s, way!), `${a} to ${b}`).toEqual([]);
    }
  });

  it('crosses the river on the bridge and climbs by the stairs', () => {
    const way = map.path(map.nearest(...DOORS.guild)!, map.nearest(...DOORS.portal)!)!, all: Spot[] = [];
    let p = map.nearest(...DOORS.guild)!;
    for (const q of way) { for (let i = 0; i <= 50; i++) all.push({ x: p.x + ((q.x - p.x) * i) / 50, y: p.y + ((q.y - p.y) * i) / 50 }); p = q; }
    expect(all.some(onBridge)).toBe(true);
    const hs = all.map((s) => map.heightAt(s.x, s.y));
    expect(Math.max(...hs)).toBeCloseTo(4, 1);
    expect(Math.min(...hs)).toBeLessThan(1.5);
  });

  it('is not much longer than it has to be', () => {
    const a = { x: 5.55, y: 6.05 }, b = { x: 7.95, y: 6.55 };
    expect(map.path(a, b)).toEqual([b]);
  });

  it('says no to spots nobody can stand on', () => {
    const home = map.nearest(...DOORS.yourHouse)!;
    for (const [x, y] of [[12, 9], [9.5, 9.5], [16.5, -1], [-20, 4]]) { expect(map.isFree(x, y)).toBe(false); expect(map.path(home, { x, y })).toBeNull(); }
  });

  it('keeps an asked height: under the wall is not on the wall', () => {
    const low = map.nearest(7.5, 4.6, 1.9)!, high = map.nearest(7.5, 4.6, 4)!;
    expect(map.heightAt(low.x, low.y)).toBeCloseTo(1.9, 1);
    expect(map.heightAt(high.x, high.y)).toBeCloseTo(4, 1);
  });
});
