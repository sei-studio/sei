/**
 * What stands where. island.json and models.json come unchanged from the approved page (minus its fixed cast); the four
 * pieces it did not have are added here, so they can be swapped for painted ones without touching anything else.
 */
import island from './island.json';
import models from './models.json';
import { lift, snap, type Vec3 } from './math';
import type { BuildingId } from './index';

export interface LandBlock { id: string; x: number[]; y: number[]; z: number; bottom: number }
export interface Water { x: number[]; y: number[]; z: number; flow: string; round?: number }
export interface Fall { side: string; at: number; span: number[]; top: number; foot: number; mist?: boolean }
export interface ModelInfo { box: number[][]; tiles?: number }
interface Placed { model: string; at: number[]; turn?: number }

/** One thing that stands on the island. `id` is the number it writes into the picture; its place in ITEMS + 1. */
export interface Item {
  id: number;
  model: string;
  at: Vec3;
  /** degrees round its own middle (buildings) or its own zero (parts) */
  turn: number;
  half: number;
  building?: BuildingId;
  /** highest point over the ground */
  top: number;
  /** middle of the footprint */
  mid: [number, number];
}

export const PIVOT: readonly [number, number] = [island.pivot[0], island.pivot[1]];
export const LAND: LandBlock[] = island.land;
export const UNDER: number[][] = island.under;
export const WATER: Water[] = island.water;
export const FALLS: Fall[] = island.falls;
/** Stones the river runs round. */
export const ROCKS: number[][] = (island.parts as Placed[]).filter((p) => p.model === 'boulder').map((p) => p.at);
export const MODELS = models as Record<string, ModelInfo>;

/** which model stands for which building */
const BUILDING_MODEL: Record<BuildingId, string> = {
  portal: 'gate', guild: 'guild', campfire: 'camp', yourHouse: 'home', house1: 'sui', house2: 'pot', house3: 'penguin',
  // Stand-ins until these are painted: cut, combined and recoloured from the pieces above.
  workshop: 'plot', tower: 'tower', terminal: 'terminal', house4: 'acorn',
};

/** Placed after everything from the page, so the numbers in land.built.bin (what to fade in which view) stay right. */
const ADDED: Placed[] = [
  { model: 'tower', at: [3.03, 4.36, 1.9] },
  { model: 'terminal', at: [1.62, 10.62, 1.1] },
  { model: 'acorn', at: [1.13, 4.78, 2.7] },
  // the way up to the tree and house4
  { model: 'stairs-3', at: [3, 6.15, 1.9], turn: 270 },
];
/** Moved out of the way of stairs. */
const MOVED: Record<string, number[]> = { 'shrub 3.6 6.6': [3.45, 7.12, 1.9], 'shrub 3.6 11.1': [4.3, 11.2, 1.9] };

function build(source: boolean): Item[] {
  const out: Item[] = [];
  const byModel = new Map(Object.entries(BUILDING_MODEL).map(([id, m]) => [m, id as BuildingId]));
  const add = (p: Placed, plot: boolean): void => {
    const info = MODELS[p.model], half = plot ? (info.tiles ?? 0) / 2 : 0;
    const at = plot ? lift(p.at[0], p.at[1], p.at[2]) : snap(p.at[0], p.at[1], p.at[2]);
    const mid: [number, number] = plot ? [at[0] + half, at[1] + half] : [at[0] + (info.box[0][0] + info.box[1][0]) / 2, at[1] + (info.box[0][1] + info.box[1][1]) / 2];
    out.push({ id: out.length + 1, model: p.model, at, turn: p.turn ?? 0, half, building: byModel.get(p.model), top: at[2] + info.box[1][2], mid });
  };
  for (const b of island.buildings) add(b, true);
  for (const p of island.parts as Placed[]) {
    const to = source ? undefined : MOVED[`${p.model} ${p.at[0]} ${p.at[1]}`];
    add(to ? { ...p, at: to } : p, false);
  }
  if (!source) for (const p of ADDED) add(p, false);
  // The flag reaches far to one side: name tag and focus belong over the tower itself.
  for (const i of out) if (i.model === 'tower') i.mid = [i.at[0] + 0.72, i.at[1] + 0.72];
  return out;
}

export const ITEMS: Item[] = build(false);
/** Exactly the approved page, for comparing pictures (dev page only). */
export const SOURCE_ITEMS: Item[] = build(true);

/** The page lists per side what fades because it hides a building. From side 6 the big tree also stands before the tower and house4. */
export function fadedFrom(view: number, listed: number[][], items: Item[]): number[] {
  const f = listed[view] ?? [], tree = view === 6 && items.some((i) => i.model === 'tower') ? items.find((i) => i.model === 'bigtree') : undefined;
  return tree && !f.includes(tree.id) ? [...f, tree.id] : f;
}

export const itemOf = (id: BuildingId): Item => {
  const i = ITEMS.find((q) => q.building === id);
  if (!i) throw new Error(`no building ${id}`);
  return i;
};
export const BUILDING_IDS = Object.keys(BUILDING_MODEL) as BuildingId[];

/** Where someone who walks to a building stops: in front of its door, on the ground. */
export const DOORS: Record<BuildingId, readonly [number, number]> = {
  portal: [15.7, 4.55], guild: [6.6, 3.5], campfire: [6.0, 11.0], tower: [4.35, 5.95], terminal: [2.3, 12.25],
  workshop: [7.35, 13.4], yourHouse: [9.6, 11.2], house1: [1.95, 13.5], house2: [5.7, 14.75], house3: [15.2, 8.0], house4: [2.75, 6.15],
};
/** The stumps round the fire: people who come to the campfire sit here while there is room. x, y, height of the seat. */
export const SEATS: readonly Vec3[] = [[0.42, 1.42, 0.3], [1.42, 0.42, 0.3], [0.42, 0.42, 0.3], [0.33, 0.92, 0.3], [0.92, 0.33, 0.3]].map(
  ([x, y, z]) => { const c = itemOf('campfire').at; return [c[0] + x, c[1] + y, c[2] + z] as Vec3; });
/** Where people without a place of their own stand when they appear. */
export const STROLL: readonly (readonly [number, number])[] = [[6.6, 6.1], [7.4, 3.6], [13.7, 7.9], [8.2, 7.2], [14.0, 3.6], [6.95, 13.3], [10.2, 6.1], [7.2, 8.8], [13.4, 5.7], [5.8, 7.6], [8.7, 3.6], [3.9, 9.6], [2.45, 13.1]];

/** Lamps, windows and fire at night: x, y, z, reach, colour, strength. */
export interface Light { at: Vec3; r: number; warm: boolean; rgb: Vec3; power: number }
const W: Vec3 = [1, 0.62, 0.28], P: Vec3 = [0.75, 0.55, 1], C: Vec3 = [0.35, 0.8, 1];
const near = (id: BuildingId, dx: number, dy: number, dz: number): Vec3 => { const a = itemOf(id).at; return [a[0] + dx, a[1] + dy, a[2] + dz]; };
const light = (at: Vec3, r: number, rgb: Vec3, power: number): Light => ({ at, r, rgb, power, warm: rgb === W });
export const LIGHTS: Light[] = [
  light(near('campfire', 1, 1, 0.5), 3.3, W, 0.95),
  light(near('guild', 2.7, 3.5, 1), 1.7, W, 0.75), light(near('guild', 4.2, 2, 1.1), 1.4, W, 0.7),
  light(near('yourHouse', 1.1, 1.8, 0.8), 1.5, W, 0.7), light(near('yourHouse', 1.8, 0.9, 0.9), 1.3, W, 0.7),
  light(near('house1', 1.15, 1.85, 2.9), 1.4, W, 0.75), light(near('house1', 0.06, 2.2, 0.9), 1.1, W, 0.6),
  light(near('house2', 1.3, 2.5, 1.4), 1.6, W, 0.7),
  light(near('house3', 0.9, 1.6, 1.7), 1.2, W, 0.6),
  light(near('house4', 0.5, 1.4, 0.8), 1.3, W, 0.7), light(near('house4', 1.4, 0.8, 0.9), 1.2, W, 0.6),
  light(near('tower', 1.15, 1.15, 1.7), 1.2, W, 0.65), light(near('tower', 0.72, 0.72, 3.2), 1.1, W, 0.5),
  light([10.1, 5, 3.1], 2, W, 0.8), light([13.7, 3.2, 2.6], 2, W, 0.8),
  light(near('portal', 1.7, 1.9, 1.8), 3, P, 0.75),
  light(near('terminal', 0.65, 1.3, 1.2), 2.1, C, 0.6),
];
