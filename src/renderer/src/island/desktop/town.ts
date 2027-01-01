/** What the scene is given for the town that main describes (T904): the same rules as in the window (Town.tsx), from saved things only. Pure. */
import type { IslandDesktopTown } from '@shared/islandDesktop';
import type { TownDoing } from '@shared/town';
import { readLook } from '../figure/look';
import { growthView } from '../growth/view';
import { readKept } from '../looks/kept';
import { housesOf, townPeople, type Activity } from '../people';
import type { GrowView, Person } from '../sceneFactory';

const ACTIVITY: Record<TownDoing['kind'], Activity> = { share: 'share', call: 'call', game: 'game', chess: 'game', draw: 'game', board: 'game' };

/** Day from 6 to 19, by the player's own clock. */
export function timeOfDay(now = new Date()): 'day' | 'night' {
  const h = now.getHours();
  return h >= 6 && h < 19 ? 'day' : 'night';
}

/** Who was never seen in the window has no look yet, and comes once they have one. */
export function desktopPeople(t: IslandDesktopTown): Person[] {
  const companions = new Map([...readKept(t.looks)].map(([id, k]) => [id, k.look]));
  const activityOf = (id: string): Activity => {
    const d = t.doing[id];
    return d ? (ACTIVITY[d] ?? null) : null;
  };
  return townPeople(t.party, '', activityOf, { you: readLook(t.look), companions }, t.snapshot).map((p) => (p.isPlayer && t.playerAt ? { ...p, at: t.playerAt } : p));
}

export function desktopGrowth(t: IslandDesktopTown): GrowView | null {
  return growthView(t.growth, housesOf(t.party));
}
