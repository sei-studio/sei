/**
 * The island on the desktop (T904): the town behind the other windows, with
 * nothing to press. What both processes say to each other about it, and the
 * rules for when it rests and where it stands. Pure.
 *
 * It is drawn by a host process of its own (src/main/islandDesktop, built on
 * WorldLink's host). That one only looks: the town is kept and saved by the
 * main process alone.
 */
import type { Growth } from './grow/state';
import type { RoomDisplayChoices } from './seilinkDisplay';
import type { SeilinkHostFailure } from './seilinkHost';
import type { TownDoing, TownMember, TownPlace, TownSnapshot } from './town';

/** Pictures a second at most, plugged in. */
export const DESKTOP_FPS = 30;
/** On battery, or while nobody is at the computer: the camera rests and only people and water move. */
export const DESKTOP_CALM_FPS = 10;
/** No key and no mouse for this long: nobody is looking. */
export const DESKTOP_AWAY_S = 10 * 60;

/** Everything the page needs to draw the town. */
export interface IslandDesktopTown {
  party: TownMember[];
  /** UserConfig.island_look and island_looks, as they are saved. */
  look: Record<string, unknown> | null;
  looks: Record<string, unknown>;
  doing: Record<string, TownDoing['kind']>;
  snapshot: TownSnapshot | null;
  /** Where the player's own figure is, as the window last said it. */
  playerAt: TownPlace | null;
  growth: Growth | null;
  /** What the player chose; null = by the month. */
  season: 'winter' | 'green' | null;
}

/** Why the island is not in the way of something else right now. */
export type DesktopRest = 'game' | 'backseat';

export function restFor(o: { backseat: boolean; game: boolean }): DesktopRest | null {
  return o.backseat ? 'backseat' : o.game ? 'game' : null;
}

export function desktopFps(o: { battery: boolean; idleSeconds: number }): number {
  return o.battery || o.idleSeconds >= DESKTOP_AWAY_S ? DESKTOP_CALM_FPS : DESKTOP_FPS;
}

/** What the page may do with the pictures it is allowed. `cost`: ms the graphics card needs for one, null = not known yet. */
export function paceFor(fps: number, cost: number | null): { perSecond: number; quiet: 0 | 1 | 2 } {
  const slow = cost ?? 0;
  // A card this slow, or none at all, would work all the time for it: a fifth of the time is the most it gets.
  // Where everything is drawn in software one picture can take seconds, and the town is then nearly a still one.
  if (fps <= DESKTOP_CALM_FPS || slow > 45) return { perSecond: Math.max(1 / 60, Math.min(fps, DESKTOP_CALM_FPS, 200 / Math.max(slow, 1))), quiet: 2 };
  // Turning draws the whole town again for each picture. Half of the time at most, as a quick one.
  if (slow > 16) return { perSecond: Math.min(fps, 20, 500 / slow), quiet: 1 };
  return { perSecond: fps, quiet: 0 };
}

export interface DesktopSpot {
  /** Electron display id. */
  id: number;
  primary: boolean;
}
/**
 * Which screen the island goes to. A companion's own room (WorldLink) fills its
 * screen and can be clicked, so it keeps it: the island takes another one, and
 * with only one screen it waits until she is gone.
 */
export function placeIsland(wanted: number, all: readonly DesktopSpot[], room: number | null): { display: number | null; moved: boolean } {
  const first = all.find((d) => d.id === wanted) ?? all.find((d) => d.primary) ?? all[0];
  if (!first) return { display: null, moved: false };
  if (first.id !== room) return { display: first.id, moved: false };
  const other = all.find((d) => d.id !== room && d.primary) ?? all.find((d) => d.id !== room);
  return { display: other?.id ?? null, moved: other !== undefined };
}

export type IslandDesktopState =
  | 'off'
  | 'starting'
  | 'on'
  /** A companion's room has the only screen. */
  | 'waiting'
  | 'failed';

export interface IslandDesktopStatus {
  /** False: this system has no place behind the windows, or the build lacks the part that reaches it. */
  supported: boolean;
  /** The player's choice. */
  on: boolean;
  state: IslandDesktopState;
  failure?: SeilinkHostFailure;
  /** The screens to choose from. */
  displays: RoomDisplayChoices | null;
  /** It had to leave the chosen screen to a companion's room. */
  moved: boolean;
}

export type IslandDesktopVia = 'settings' | 'town' | 'tray';
export interface IslandDesktopChange {
  on?: boolean;
  /** A key of `displays`. */
  display?: string;
  season?: 'winter' | 'green';
  via?: IslandDesktopVia;
}
