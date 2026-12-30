/** From the rules' own record to what the scene draws (T845). Pure. */
import { isPlanted, plantOf, stageOf, type Growth, type Home, type Put, type Slot } from '../../../../shared/grow';
import type { TownBuilding } from '@shared/town';
import type { GrowView, HouseView, PartView } from '../sceneFactory';

const partOf = ({ part, colour, find }: Put): PartView => ({ part, ...(colour ? { colour } : {}), ...(find ? { find } : {}) });
/** What was there from the start is in the painting. */
function houseOf(h: Pick<Home, 'slots' | 'paint'>): HouseView {
  const slots: HouseView['slots'] = {};
  for (const [slot, p] of Object.entries(h.slots) as [Slot, Put][]) if (p.by !== 'start') slots[slot] = partOf(p);
  return { slots, paint: { ...h.paint } };
}

/** `homes`: who lives where. Whoever has no house shows nothing. */
export function growthView(g: Growth | null, homes: ReadonlyMap<TownBuilding, { id: string }>): GrowView | null {
  if (!g) return null;
  const houses: GrowView['houses'] = { yourHouse: houseOf(g.you) };
  for (const [house, who] of homes) {
    const h = g.homes[who.id];
    if (h) houses[house] = { ...houseOf(h), yard: h.yard.map(partOf) };
  }
  const ground: Record<string, PartView> = {};
  for (const [spot, q] of Object.entries(g.ground)) {
    if (!isPlanted(q)) { ground[spot] = partOf(q); continue; }
    const p = plantOf(q.plant);
    if (p) ground[spot] = { part: p.stages[stageOf(p, g.clock.age - q.since)].art };
  }
  return { houses, ground, lands: g.lands, stage: g.stage };
}
