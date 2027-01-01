/**
 * The drawn island. Self-contained: give it a canvas, get a scene.
 *
 *   const scene = await createIslandScene(canvas, { reducedMotion });
 *   scene.setPeople([...]); scene.on('hit', (h) => ...); ... scene.dispose();
 *
 * The scene fills the canvas's css size and follows it. All positions are css pixels from the canvas's top left corner.
 */
import { openScene } from './scene';
import type { ActIcon, TownPlay } from '../../../../shared/townActs';
import type { GrowView } from './grow/plan';
import type { IdleOptions } from './idle/show';

export type { IdleOptions } from './idle/show';
export type { GrowView } from './grow/plan';
export type { HouseView, PartView } from './grow/dress';

export type BuildingId = 'portal' | 'guild' | 'campfire' | 'tower' | 'terminal' | 'arcade' | 'workshop' | 'yourHouse' | 'house1' | 'house2' | 'house3' | 'house4' | 'house5';
/** Spots people walk to that are no building. */
export type SpotId = 'bridge' | 'jetty' | 'bigTree';
export type PlaceId = BuildingId | SpotId;
export type Gesture = 'wave' | 'dance' | 'laugh' | 'hug';
export type Hit = { kind: 'building'; id: BuildingId } | { kind: 'person'; id: string } | { kind: 'ground'; x: number; y: number };
/** figure: a name of FIGURES, or a look of the maker (figure/look.ts) as JSON, which is drawn. */
export interface Person {
  id: string; name: string; figure: string; isPlayer?: boolean;
  /** null: where they are now, which ends a walk half way. */
  at?: PlaceId | null;
  /** Sits down there, on the ground when there is no seat. */
  sit?: boolean;
  /** Walks along with this person. */
  follows?: string;
  /** What they do by themselves now. It says where they are for as long as it is there; without it `at` counts again. */
  own?: TownPlay;
  speech?: string | null;
}
/** Where someone is: a place when they rest at one or near it. */
export interface Whereabouts { place: PlaceId | null; moving: boolean }

export interface BuildingRect { id: BuildingId; left: number; top: number; right: number; bottom: number }

export interface IslandScene {
  /** The people who are here now. New ones appear at `at` (or on open ground); when `at` changes later they walk there,
   *  or simply stand there when the scene is paused. */
  setPeople(p: Person[]): void;
  /** 'replaced': a newer walk took over, or the person left. */
  walk(id: string, to: PlaceId | { x: number; y: number }): Promise<'arrived' | 'replaced'>;
  /** Moves in place; a person who walks or sits stays as they are. */
  gesture(id: string, g: Gesture): void;
  where(id: string): Whereabouts | null;
  /** The small picture that belongs to what they do right now, while it should be seen. */
  iconOf(id: string): ActIcon | null;
  /** The place a spot on the ground belongs to, null in the open. */
  placeAt(s: { x: number; y: number }): PlaceId | null;
  /** One short step towards that side of the screen, for the arrow keys; called again while the key is held. */
  stride(id: string, right: number, down: number): void;
  /** 45 degrees, as far as there is a view. 1: the near side of the island moves to the left. */
  turn(step: -1 | 1): void;
  /** The town has two sides: flat (every door in front) and diagonal (as it opens). Nothing turns it past them. This is the one
   *  in front now, or when the turn ends. */
  view(): 'flat' | 'diagonal';
  setView(v: 'flat' | 'diagonal'): void;
  /** Keeps a building or person in sight. shiftX: how far from the middle of the canvas it should lie, in css pixels;
   *  negative is left. With a panel over the right 40%: -0.2 * width. null: back to the whole island. */
  focus(t: BuildingId | string | null, o?: { shiftX?: number }): void;
  /** What grew by and by: houses, things, lands. Made beside the window's thread, each house is shown when it is ready; done when
   *  all of it is there. null: as painted. */
  setGrowth(g: GrowView | null): Promise<void>;
  setTime(t: 'day' | 'night'): void;
  /** Snow on everything, or not. The first time the land turns after a moment and the houses follow one by one; settles with the land. */
  setWinter(on: boolean): Promise<void>;
  /** The camera moves by itself, slowly, round after round; null: back to the view the player had, which is there at once. Anything
   *  that needs the view (focus, a turn, a pause, a new size) ends it too. False: it does not move, as with reduced motion. */
  setIdle(o: IdleOptions | null): boolean;
  /** At most this many pictures a second, whatever moves. null: as many as it takes. */
  setPace(perSecond: number | null): void;
  /** Counts at once: what moves by itself or turns comes to its end. */
  setReducedMotion(b: boolean): void;
  /** No frames while paused, but for one when the canvas would be empty or wrong (a new size, a figure that arrives late). Taps still count; turning by hand does not. */
  setPaused(b: boolean): void;
  /** Place for a name tag or bubble: just over the roof or head; 'foot': where it stands. May lie outside the canvas. null: not here. */
  screenPos(t: BuildingId | string, spot?: 'over' | 'foot'): { x: number; y: number } | null;
  /** The part of the canvas each building takes up now, seen from this side. */
  buildingRects(): BuildingRect[];
  on(ev: 'hit', f: (h: Hit) => void): () => void;
  /** The building or person under the mouse now, null when there is none. Only when it changed. */
  on(ev: 'over', f: (h: Hit | null) => void): () => void;
  /** Right after each picture, so what hangs on screenPos moves with it. */
  on(ev: 'drawn', f: () => void): () => void;
  /** When the first picture in the right light is done, not only asked for: a slow graphics card can need seconds, and until then the canvas is black. */
  firstPicture(): Promise<void>;
  /** Somebody came to the end of a walk of any kind, or found no way there. */
  on(ev: 'rest', f: (id: string, r: 'arrived' | 'stuck') => void): () => void;
  dispose(): void;
}

/** Names that Person.figure can have. Any other name gets a plain traveller. */
export { FIGURES } from './assets';

/** Rejects when WebGL 2 is missing or the picture data cannot be read. */
export async function createIslandScene(canvas: HTMLCanvasElement, o: { reducedMotion?: boolean; winter?: boolean; /** Shown all day long: the weaker graphics card of two is enough. */ calm?: boolean } = {}): Promise<IslandScene> {
  return (await openScene(canvas, o)).scene;
}
