import { describe, expect, it } from 'vitest';
import { project, unproject } from './camera';
import { hitAt, WATER_ID, SKY, type Drawn, type Scene } from './hit';
import { BUILDING_IDS, ITEMS, itemOf } from './layout';
import { WalkMap } from './walkmap';
import { drawPicture, FADE, ORIGIN, type Picture } from './testPicture';

const map = new WalkMap();
// Every eighth of a turn; even ones are the diagonal view, odd ones the flat view. As in the scene, what hides a building is faded.
const sides = Array.from({ length: 8 }, (_, v) => ({ v, pic: drawPicture(v * 45, FADE[v]), whole: FADE[v].length ? drawPicture(v * 45) : undefined }));
/** Behind something bigger from there; one turn shows them. */
const HIDDEN: Record<number, string[]> = { 2: ['tower', 'house4'], 3: ['workshop'], 6: ['terminal'] };
const scene = (p: Picture, people: Drawn[] = [], whole?: Picture): Scene => ({ faded: whole?.look, items: ITEMS, map, people, cam: p.cam, origin: ORIGIN });
const figure = (p: Picture, id: string, x: number, y: number): Drawn => {
  const q = project([x, y, map.heightAt(x, y)], p.cam, ORIGIN), fx = Math.round(q[0]), fy = Math.round(q[1]);
  return { id, x: fx - 16, y: fy - 46, w: 32, h: 48, footY: fy, depth: q[2], solid: (a, b) => a > 8 && a < 24 && b > 4 && b < 46 };
};

describe.each(sides)('clicks on side $v', ({ v, pic, whole }) => {
  it('finds every building at its own pixels', () => {
    const seen = new Map<number, number[]>();
    for (let k = 0; k < pic.id.length; k++) { const id = [pic.id[k], whole?.id[k] ?? 0].find((n) => ITEMS[n - 1]?.building); if (id) { const l = seen.get(id) ?? []; l.push(k); seen.set(id, l); } }
    for (const b of BUILDING_IDS) {
      if (HIDDEN[v]?.includes(b)) continue;
      const l = seen.get(itemOf(b).id) ?? [];
      expect(l.length, `${b} is in sight`).toBeGreaterThan(150);
      for (let i = 0; i < l.length; i += 97) expect(hitAt(l[i] % pic.w, Math.floor(l[i] / pic.w), 0, pic.look, scene(pic, [], whole))).toEqual({ kind: 'building', id: b });
    }
  });

  it('gives walkable spots close to the click, and nothing for sky, water and cliffs', () => {
    let ground = 0, walls = 0;
    for (let y = 2; y < pic.h; y += 5) for (let x = 2; x < pic.w; x += 5) {
      const q = pic.look(x, y)!, h = hitAt(x, y, 0, pic.look, scene(pic));
      if (q.id === SKY || q.id >= WATER_ID) { expect(h).toBeNull(); continue; }
      const p = unproject(x + 0.5, y + 0.5, q.depth, pic.cam, ORIGIN);
      if (q.id === 0 && Math.abs(map.heightAt(p[0], p[1]) - p[2]) > 0.4) { walls++; expect(h).toBeNull(); }
      if (h?.kind !== 'ground') continue;
      ground++;
      expect(map.isFree(h.x, h.y)).toBe(true);
      expect(Math.hypot(h.x - p[0], h.y - p[1])).toBeLessThan(0.95);
      expect(Math.abs(map.heightAt(h.x, h.y) - p[2])).toBeLessThan(1.3);
    }
    expect(ground).toBeGreaterThan(600);
    expect(walls).toBeGreaterThan(300);
  });

  it('takes the exact walkable spot when it is in sight', () => {
    let seen = 0;
    for (let k = 5; k < map.free.length; k += 41) {
      if (!map.free[k]) continue;
      const s = map.spot(k), z = map.heightAt(s.x, s.y), q = project([s.x, s.y, z], pic.cam, ORIGIN), x = Math.floor(q[0]), y = Math.floor(q[1]), l = pic.look(x, y)!;
      if (l.id !== 0 || Math.abs(l.depth - q[2]) > 0.05) continue; // something stands in front
      seen++;
      const h = hitAt(x, y, 0, pic.look, scene(pic));
      expect(h?.kind).toBe('ground');
      if (h?.kind === 'ground') expect(Math.hypot(h.x - s.x, h.y - s.y)).toBeLessThan(0.16);
    }
    expect(seen).toBeGreaterThan(30);
  });

  it('finds people, nearest first, and not through walls', () => {
    const open = figure(pic, 'near', 7.2, 8.2), s = scene(pic, [open]), mid = [open.x + 16, open.y + 25] as const;
    if (pic.look(...mid)!.depth > open.depth) expect(hitAt(...mid, 0, pic.look, s)).toEqual({ kind: 'person', id: 'near' });
    const back = { ...open, id: 'behind', depth: open.depth + 1 };
    expect(hitAt(...mid, 0, () => ({ id: 0, depth: 90 }), scene(pic, [back, open]))).toEqual({ kind: 'person', id: 'near' });
    // straight behind the middle of the guild house from here
    const g = itemOf('guild'), c = project([g.mid[0], g.mid[1], g.at[2] + 1], pic.cam, ORIGIN), far = { ...open, id: 'hidden', x: Math.round(c[0]) - 16, y: Math.round(c[1]) - 25, footY: Math.round(c[1]) + 20, depth: c[2] + 4 };
    expect(hitAt(far.x + 16, far.y + 25, 0, pic.look, scene(pic, [far]))?.kind).not.toBe('person');
  });

  it('forgives a near miss beside a building in the sky, not beside one on grass', () => {
    for (let y = 0; y < pic.h; y++) for (let x = 1; x < pic.w - 6; x++) if (pic.look(x, y)!.id === itemOf('tower').id && pic.look(x + 1, y)!.id === SKY && pic.look(x + 4, y)!.id === SKY) {
      expect(hitAt(x + 4, y, 6, pic.look, scene(pic))?.kind).toBe('building');
      expect(hitAt(x + 4, y, 1, pic.look, scene(pic))).toBeNull();
      return;
    }
  });
});
