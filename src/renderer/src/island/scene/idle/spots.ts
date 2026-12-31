/**
 * What of the island itself is worth a look (T845): the way along the water, the paths, and small things. Looked for by hand,
 * in both front views. World spots; the camera puts them in the middle of the screen.
 */
import { DOORS, FALLS, itemOf, SPOTS } from '../layout';
import type { Vec3 } from '../math';
import type { BuildingId } from '../index';

/** Slow pans, end to end or a part of it, either way round. */
export const WAYS: readonly (readonly Vec3[])[] = [
  // from the high fall down the river, under the bridge, to where it leaves the island
  [[FALLS[0].at, 0.3, 3.4], [11.2, 2.2, 0.8], [11.9, 5.2, 0.9], [12, 8.6, 0.7], [11.9, 11.6, 0]],
  // from the portal over the bridge to the fire, and down to the jetty
  [[...DOORS.portal, 1.6], [...SPOTS.bridge.at, 1.8], [8.8, 7.2, 2], [...DOORS.campfire, 2], [5.4, 12.6, 1], [...SPOTS.jetty.at, 0.4]],
  // from the guild down the stairs, past the fire, to the big tree and the houses in front
  [[...DOORS.guild, 4], [8.6, 5.4, 2.4], [6, 8, 2], [3.2, 8, 2.2], [1.4, 11.6, 1.6], [...DOORS.house1, 1.2]],
];

const top = (id: BuildingId, down: number, dx = 0, dy = 0): Vec3 => { const i = itemOf(id); return [i.mid[0] + dx, i.mid[1] + dy, i.top - down]; };
const at = (id: BuildingId, up: number): Vec3 => { const i = itemOf(id); return [i.mid[0], i.mid[1], i.at[2] + up]; };

export interface Small { name: string; at: Vec3 }
export const SMALL: readonly Small[] = [
  { name: 'flag', at: top('guild', 2.8) },
  { name: 'lantern by the stairs', at: [9.75, 5, 3] },
  { name: 'lantern over the pool', at: [13.35, 3.2, 2.4] },
  { name: 'fire', at: at('campfire', 0.6) },
  { name: 'portal', at: at('portal', 2.2) },
  { name: 'arcade', at: at('arcade', 1.8) },
  { name: 'little fall', at: [3.3, 8, 2.3] },
  { name: 'high fall', at: [FALLS[0].at, 0.3, 2.6] },
  { name: 'last fall', at: [11.9, 11.7, 0.2] },
  { name: 'face', at: [6, 4.7, 3] },
  { name: 'hand', at: [16.6, -0.6, 2] },
  { name: 'blueprint', at: at('workshop', 0.8) },
  { name: 'acorn house', at: at('yourHouse', 1) },
];
