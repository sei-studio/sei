/**
 * What stands where. island.json and models.json come from the art side together with assets/land.built.bin (the land, already
 * a mesh, and the list of what fades in which view, by place in ITEMS). Change one and the others have to be made again.
 */
import island from './island.json';
import models from './models.json';
import { AXIS } from './camera';
import { lift, snap, type Vec3 } from './math';
import { ARCADE_MODEL, PORTAL_MODEL } from './portal';
import type { BuildingId, SpotId } from './index';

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
  portal: PORTAL_MODEL, guild: 'guild', campfire: 'camp', yourHouse: 'home', workshop: 'workshop', tower: 'lookout-tower', terminal: 'terminal', arcade: ARCADE_MODEL,
  house1: 'sui', house2: 'pot', house3: 'penguin', house4: 'stone-cottage', house5: 'timber-house',
};
const BUILDING_OF = new Map(Object.entries(BUILDING_MODEL).map(([id, m]) => [m, id as BuildingId]));

function item(p: Placed, n: number, plot: boolean): Item {
  const info = MODELS[p.model], half = plot ? (info.tiles ?? 0) / 2 : 0;
  const at = plot ? lift(p.at[0], p.at[1], p.at[2]) : snap(p.at[0], p.at[1], p.at[2]);
  const mid: [number, number] = plot ? [at[0] + half, at[1] + half] : [at[0] + (info.box[0][0] + info.box[1][0]) / 2, at[1] + (info.box[0][1] + info.box[1][1]) / 2];
  return { id: n + 1, model: p.model, at, turn: p.turn ?? 0, half, building: BUILDING_OF.get(p.model), top: at[2] + info.box[1][2], mid };
}
/** A shrub on the way down the stairs to Sui's side: a step aside, or nobody gets there. */
const MOVED: Record<string, number[]> = { 'shrub 3.6 11.1': [4.3, 11.2, 1.9] };
const parts = (island.parts as Placed[]).map((p) => ({ ...p, at: MOVED[`${p.model} ${p.at[0]} ${p.at[1]}`] ?? p.at }));

export const ITEMS: Item[] = [
  ...(island.buildings as Placed[]).map((p, n) => item(p, n, true)),
  ...parts.map((p, n) => item(p, island.buildings.length + n, false)),
];

export const itemOf = (id: BuildingId): Item => {
  const i = ITEMS.find((q) => q.building === id);
  if (!i) throw new Error(`no building ${id}`);
  return i;
};
export const BUILDING_IDS = Object.keys(BUILDING_MODEL) as BuildingId[];

/** From the middle of the roof to where nothing of a building is cut off, and from its foot to the front of its plot, in art pixels. */
const ROOF = 34, PLOT = 24;
/**
 * How much lower than usual a town `h` art pixels high in the window has to stand for its highest building to be seen whole,
 * without the lowest one leaving below; when both do not fit, both give the same. Whole art pixels; `even` is for a town that turns
 * under a camera that glides: in between the views it runs from one whole number to the next without a hop.
 */
export function lowerBy(items: readonly Item[], yaw: number, h: number, even = false): number {
  if (!even || yaw % 45 === 0) return Math.round(lowOf(items, yaw, h));
  const at = Math.floor(yaw / 45), f = yaw / 45 - at, off = (n: number): number => { const low = lowOf(items, n * 45, h); return Math.round(low) - low; };
  return lowOf(items, yaw, h) + off(at) * (1 - f) + off(at + 1) * f;
}
function lowOf(items: readonly Item[], yaw: number, h: number): number {
  const v = items.filter((i) => i.building).map((i) => [i.mid[0], i.mid[1], i.top, i.at[2]] as const).map(([x, y, top, foot]) => { const q = seen(x, y, yaw); return [q - top * 29.3939, q - foot * 29.3939]; });
  const need = ROOF - h / 2 - (Math.min(...v.map((q) => q[0])) - AXIS), room = h / 2 - PLOT - (Math.max(...v.map((q) => q[1])) - AXIS);
  return Math.max(0, Math.min(need, Math.max(room, (need + room) / 2)));
}
/** How far down the screen a spot on the ground at height 0 is, from the pivot. */
function seen(x: number, y: number, yaw: number): number {
  const a = (yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), X = x - PIVOT[0], Y = y - PIVOT[1];
  return (X * c - Y * s + X * s + Y * c) * 12;
}

/** Where someone who walks to a building stops: in front of its door, on the ground. */
export const DOORS: Record<BuildingId, readonly [number, number]> = {
  portal: [15.7, 4.55], guild: [6.6, 3.5], campfire: [6.0, 11.0], tower: [-2.45, 13.6], terminal: [4.7, 7.6], arcade: [12.15, -2.7],
  workshop: [7.35, 13.4], yourHouse: [9.6, 11.2], house1: [1.95, 13.5], house2: [5.7, 14.75], house3: [15.2, 8.0], house4: [2.0, 2.35], house5: [14.2, 11.15],
};
/** Where someone stops at a spot that is no building, and which way they look there. */
export const SPOTS: Record<SpotId, { at: readonly [number, number]; look: readonly [number, number] }> = {
  bridge: { at: [11.85, 5.65], look: [0, 1] }, jetty: { at: [6.95, 16.1], look: [0, 1] }, bigTree: { at: [1.45, 9.35], look: [0.5, 0.86] },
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
  light(near('house4', 0.8, 2.3, 1.2), 1.4, W, 0.7), light(near('house4', 2.3, 1.4, 1.3), 1.4, W, 0.7),
  light(near('house5', 0.9, 1.6, 0.9), 1.3, W, 0.7), light(near('house5', 1.7, 0.9, 1.0), 1.3, W, 0.7),
  light(near('tower', 1, 1, 3.6), 1.5, W, 0.8), light(near('tower', 1.1, 1.8, 1.7), 1.1, W, 0.55),
  light([10.1, 5, 3.1], 2, W, 0.8), light([13.7, 3.2, 2.6], 2, W, 0.8),
  light(near('portal', 1.7, 1.9, 1.8), 3, P, 0.5), light(near('portal', 1.5, 2.2, 0.6), 1.6, C, 0.25),
  light(near('terminal', 1, 1.8, 1.4), 2.1, C, 0.6),
  light(near('arcade', 1.6, 2.6, 0.7), 2.0, W, 0.9), light(near('arcade', 3, 1.95, 1.4), 1.3, W, 0.6), light(near('arcade', 1.6, 2.6, 3.4), 1.5, W, 0.35),
  light(near('workshop', 1, 1, 1.4), 1.4, W, 0.6),
];
