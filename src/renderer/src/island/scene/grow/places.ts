/** Where things that come by and by stand (T845): beside the houses, on the open ground, and on the new lands. Looked for by hand, off the paths and doors, and where they can be seen: the town has two sides, the start and the front (dev/browser.mjs seen). */
import type { BuildingId } from '../index';
import type { Vec3 } from '../math';

type At = readonly [number, number];

/** Beside each house, the best place first. */
export const YARD: Partial<Record<BuildingId, readonly At[]>> = {
  house1: [[2.25, 12.1], [-1.98, 12.6], [-1.98, 13.8], [2.2, 11.25], [2.7, 13.7], [2.75, 12.65]],
  house2: [[7.65, 13.9], [7.7, 14.65], [7.65, 13.2], [7.55, 12.4], [8.1, 12.05], [9.6, 11.95]],
  house3: [[17.1, 6.8], [16.05, 8.3], [17.75, 6.45], [18, 7.3], [15.9, 5.3], [13.3, 7]],
  house4: [[4, 0.3], [4, 1.5], [3.95, 0.9], [4.5, 2.05], [4.75, 1.1], [3.3, 2.5]],
  house5: [[15.65, 11.15], [15.65, 10.5], [15.65, 9.85], [14.95, 11.2], [15.65, 9.2], [14.55, 8.35]],
};
/** The open places of the island itself, `home:0` and on. The first ones lie by the player's house. */
export const OPEN: readonly At[] = [[7.65, 9.6], [7.8, 10.9], [9.2, 7.9], [6.8, 7.6], [5.1, 8], [10.3, 8.55], [4.8, 3.7], [9.6, 2.95], [13.45, 2.3], [2.4, 5.2]];
/** Room one of these takes for whoever walks by, in tiles from its middle. */
export const ROOM = 0.2;

/** One thing of the land itself, a model of the island. */
export interface Decor { model: string; at: Vec3; turn?: number }
export interface LandPlace {
  /** Files under assets/lands, and how far to move them. */
  first: { file: string; at: Vec3 };
  ground: { file: string; at: Vec3 };
  /** Way over. */
  way: readonly Decor[];
  z: number;
  spots: readonly At[];
  decor: readonly Decor[];
}
const step = (x: number, y: number, z: number): LandPlace['first'] => ({ file: 'step', at: [x, y, z] });
const whole = (file: string): LandPlace['ground'] => ({ file, at: [0, 0, 0] });
const stand = (z: number, list: readonly (readonly [string, number, number, number?, number?])[]): Decor[] => list.map(([model, x, y, up = 0, turn = 0]) => ({ model, at: [x, y, z + up], turn }));

/** The five that have a name. */
export const LANDS: Record<string, LandPlace> = {
  meadow: {
    first: step(13.65, 11.75, 0.6), ground: whole('meadow'), way: [{ model: 'stairs-3', at: [14.45, 11.4, 0.6] }], z: 0.6,
    spots: [[15.4, 12.4], [16.6, 12.6], [17.3, 13.6], [17.3, 14.8], [16.2, 15.5], [15.1, 15.4], [14.1, 15.1], [15.7, 13.1]],
    decor: stand(0.6, [['shrub', 13.75, 13.2], ['shrub', 17.4, 12.4], ['bush', 16.4, 14.7], ['tree', 17, 15.6]]),
  },
  firs: {
    first: step(-3.65, -2.75, 3.2), // apart from the island, because the big tree hides the rest
    ground: whole('firs'), way: [{ model: 'stairs-3', at: [0.2, 0.4, 3.2], turn: 90 }], z: 3.2,
    spots: [[-2.85, -1.85], [-2, -1.1], [-1.4, -0.55], [-2.3, -0.35], [-3.1, -0.2], [-4.25, 1.35], [-4.5, -0.1], [-3.5, 0.95]],
    decor: stand(3.2, [['fir', -4, -0.6], ['fir', -3.6, -1.9], ['fir', -2.6, -2.6], ['fir', -0.9, -2.5], ['shrub', -4.1, 0.6], ['boulder', -3, -0.9, 0.05]]),
  },
  // Nothing stands beside its lantern or in front of it: a tree would hide the light.
  shore: {
    first: step(0.1, 15, 0.3), ground: whole('shore'), way: [{ model: 'stairs-3', at: [0.9, 14.6, 0.3] }], z: 0.3,
    spots: [[-0.4, 15.7], [-1.6, 15.9], [-2.4, 16.8], [-2.3, 17.9], [-1.3, 18.5], [-0.4, 17.3], [1.3, 17.6], [1.3, 16.5]],
    decor: stand(0.3, [['jetty', -0.4, 19.3], ['boulder', -2.8, 15.8, 0.02], ['lantern', 0.2, 18.8], ['boulder', 1.5, 18.6, -0.12]]),
  },
  ruins: {
    first: step(-6.4, 7.4, 1.9), ground: whole('ruins'), way: [{ model: 'stairs-3', at: [-1.4, 5.7, 1.9], turn: 90 }], z: 1.9,
    spots: [[-2.4, 6.6], [-3.4, 6.7], [-2.4, 7.7], [-3.4, 5.9], [-4.4, 8.2], [-5.4, 7.6], [-4.5, 7], [-5.5, 6.5]],
    decor: stand(1.9, [['ruin', -3.8, 4.55], ['pillar-tall', -5.6, 5.5], ['pillar-low', -5.6, 8.4], ['pillar', -2.1, 8.4], ['shrub', -4.9, 5.2]]),
  },
  cave: {
    first: step(18.4, 3.2, 0.6), ground: whole('cave'), way: [{ model: 'stairs-3', at: [18.2, 4, 0.6], turn: 270 }], z: 0.6,
    spots: [[19.2, 3.1], [19.2, 4.9], [20.2, 3.1], [20.2, 5], [21.1, 3.6], [19.6, 2.1], [21.1, 4.6], [21.3, 5.6], [22.3, 5], [22.3, 3.9]],
    decor: stand(0.6, [['boulder', 21.4, 2.1, 0.1], ['boulder', 22.2, 2.1, 0.3], ['boulder', 22.4, 2.9, 0.1], ['boulder', 21.9, 2.4, 0.75], ['boulder', 20.6, 1.9, 0]]),
  },
};
/** Corners of the islets after them. Behind the pool, x 10 to 14.6 and y -6.8 to -1.3, stays free: a building may come there. */
const ISLETS: readonly Vec3[] = [[8.6, 17.7, -0.5], [19.3, 8.2, 0], [4.2, -5.4, 3], [-9, 11.6, 0.3], [18.9, -3.4, 0.8], [12.9, 17.6, 0.2], [3.4, 18.4, -0.4], [-9.7, 4.6, 1.2]];
const TOPS: readonly string[][] = [['tree'], ['fir'], ['boulder', 'shrub'], ['pillar', 'shrub']];
/** Where the houses hide the middle of an islet, the places on it that are seen. */
const PEEK: Record<number, readonly At[]> = {
  2: [[5.05, -4.9], [6.8, -4.9], [6.45, -3.5], [5.95, -4.95], [7.15, -4.2], [5.4, -3.5]],
};
/** How many islets there is room for in the picture. More can be bought than are drawn. */
export const DRAWN_ISLETS = ISLETS.length;

/** `n` counts all lands from 0. */
export function placeOf(id: string): LandPlace | null {
  const n = /^islet (\d+)$/.exec(id);
  if (!n) return LANDS[id] ?? null;
  const i = Number(n[1]) - 1, c = ISLETS[i];
  if (!c) return null;
  const at = (x: number, y: number): At => [c[0] + x, c[1] + y];
  return {
    first: step(c[0] + (i === 2 ? 1.8 : 0.7), c[1] + (i === 2 ? 0.4 : 0.7), c[2]), ground: { file: i % 2 ? 'islet-b' : 'islet-a', at: c }, way: [], z: c[2],
    spots: PEEK[i] ?? [at(0.7, 1.9), at(1.3, 2.5), at(2.2, 2.3), at(2.5, 1.5), at(2, 0.7), at(1, 0.7)],
    decor: TOPS[i % TOPS.length].map((model, k) => ({ model, at: [c[0] + 1.5 - k * 0.95, c[1] + 1.5 - k * 0.2, c[2] + (model === 'boulder' ? 0.1 : 0)] })),
  };
}
