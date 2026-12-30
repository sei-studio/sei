/** From what everybody has to what is drawn where (T845). Pure. */
import type { BuildingId } from '../index';
import { itemOf, LAND } from '../layout';
import type { Vec3 } from '../math';
import { landAt } from '../../../../../shared/grow/parts';
import type { HouseView, PartView } from './dress';
import { canStand } from './make';
import { OPEN, placeOf, YARD, type Decor } from './places';

/** What grew, as the scene needs it. A plant is the picture it has now. */
export interface GrowView {
  houses: Partial<Record<BuildingId, HouseView & { yard?: readonly PartView[] }>>;
  /** By the spot's name in the rules: `home:3`, `meadow:0`. */
  ground: Readonly<Record<string, PartView>>;
  /** Lands that are finished, and how far the next one is: 1 the way there, 2 its ground. */
  lands: number;
  stage: number;
}
export interface Plan {
  houses: { building: BuildingId; item: number; model: string; view: HouseView }[];
  things: { part: PartView; at: Vec3 }[];
  lands: { file: string; at: Vec3 }[];
  decor: Decor[];
}

/** The lawn there. */
const groundAt = (x: number, y: number): number => Math.max(...LAND.filter((b) => x > b.x[0] && x < b.x[1] && y > b.y[0] && y < b.y[1]).map((b) => b.z));
const isDressed = (v: HouseView): boolean => Object.keys(v.slots).length > 0 || Object.values(v.paint).some(Boolean);
/** A dozen lands past the last place change nothing. */
const MOST = 60;

export function planOf(g: GrowView): Plan {
  const p: Plan = { houses: [], things: [], lands: [], decor: [] };
  const stand = (part: PartView, at: readonly [number, number] | undefined, z = at && groundAt(at[0], at[1])): void => { if (at && z !== undefined && canStand(part.part)) p.things.push({ part, at: [at[0], at[1], z] }); };
  for (const [id, v] of Object.entries(g.houses) as [BuildingId, HouseView & { yard?: readonly PartView[] }][]) {
    const i = itemOf(id);
    if (isDressed(v)) p.houses.push({ building: id, item: i.id, model: i.model, view: { slots: v.slots, paint: v.paint } });
    v.yard?.forEach((q, n) => stand(q, YARD[id]?.[n]));
  }
  OPEN.forEach((at, n) => { const q = g.ground[`home:${n}`]; if (q) stand(q, at); });
  for (let n = 0; n < Math.min(g.lands + (g.stage > 0 ? 1 : 0), MOST); n++) {
    const { id } = landAt(n), l = placeOf(id), stage = n < g.lands ? 3 : g.stage;
    if (!l) break;
    p.lands.push(stage < 2 ? l.first : l.ground);
    p.decor.push(...l.way);
    if (stage < 2) continue;
    if (stage > 2) p.decor.push(...l.decor);
    l.spots.forEach((at, k) => { const q = g.ground[`${id}:${k}`]; if (q) stand(q, at, l.z); });
  }
  return p;
}

/** The light of each painted lantern on the new lands. */
export const lanternsOf = (p: Plan): Vec3[][] => p.decor.filter((d) => d.model === 'lantern').map((d) => [[d.at[0] + 0.35, d.at[1], d.at[2] + 1.2]]);

/** There is light for some lamps only: the first of each house and thing, then the second of each, and so on. */
export function inTurns<T>(groups: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) for (const g of groups) if (i < g.length) out.push(g[i]);
  return out;
}
