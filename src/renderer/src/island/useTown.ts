/**
 * The town's true state (T845) for the drawn island: it comes from the main
 * process, and the island tells it what the player sees, where the player's
 * figure is, and when somebody came to the end of a walk.
 *
 * Without that side (the dev harness pages, an old preload) nothing here ever
 * happens and everybody stands where people.ts puts them.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TownGesture, TownIcon, TownOrder, TownSeen, TownSnapshot } from '@shared/town';
import { sei } from '../lib/ipcClient';
import { PLAYER_ID } from './people';
import type { IslandScene, Person, PlaceId } from './sceneFactory';

/** The town opens without the main process after this long. */
const WAIT_MS = 1500;
/** How long a picture stands over somebody after a gesture. */
export const GESTURE_MS = 2600;
export const GESTURE_ICON: Record<TownGesture, TownIcon> = { wave: 'wave', dance: 'note', laugh: 'laugh', hug: 'heart' };

export interface Town {
  /** Null until the main process answered, and while it has nothing to say. */
  snapshot: TownSnapshot | null;
  /** The figures may be placed now. */
  ready: boolean;
  /** Pictures over a head because of a gesture. */
  gestures: Readonly<Record<string, TownIcon>>;
  /** Hands the people to the scene and hears how their walks end. */
  place(people: Person[]): void;
  /** The player set off. */
  leaving(): void;
  order(o: TownOrder): void;
}

/** `doing`: changes whenever a game, a share or a call starts or ends, or the party does. */
export function useTown(scene: IslandScene | null, seen: Exclude<TownSeen, 'closed'>, doing: string): Town {
  const api = sei.town as typeof sei.town | undefined;
  const [snapshot, setSnapshot] = useState<TownSnapshot | null>(null);
  const [ready, setReady] = useState(!api);
  const [gestures, setGestures] = useState<Record<string, TownIcon>>({});
  // The state the scene was last given, so an arrival names the right walk.
  const latest = useRef<TownSnapshot | null>(null);
  const given = useRef<TownSnapshot | null>(null);
  const told = useRef(new Set<string>());
  const said = useRef<PlaceId | null>(null);
  latest.current = snapshot;

  const tell = useCallback(
    (once = false): void => {
      if (!api || !scene) return;
      // Not placed yet: the player starts at their own house.
      const me = scene.where(PLAYER_ID) ?? { place: 'yourHouse' as const, moving: false };
      const playerAt = me.moving ? null : me.place;
      // Every step with the arrow keys is a walk of its own.
      if (once && playerAt === said.current) return;
      said.current = playerAt;
      void api
        .view({ seen, playerAt })
        .then((s) => setSnapshot(s))
        .catch(() => {})
        .finally(() => setReady(true));
    },
    [api, scene, seen],
  );
  const tellNow = useRef(tell);
  tellNow.current = tell;

  useEffect(() => {
    tell();
    const timer = window.setTimeout(() => setReady(true), WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [tell, doing]);
  useEffect(() => () => void api?.view({ seen: 'closed', playerAt: null }).catch(() => {}), [api]);
  useEffect(() => api?.onChanged((s) => setSnapshot(s)), [api]);

  const arrived = useCallback(
    (id: string, outcome: 'arrived' | 'stuck'): void => {
      const f = given.current?.figures[id];
      const at = scene?.where(id);
      if (!f || !at || (!f.walking && !f.follow)) return;
      const key = `${id} ${f.walk}`;
      if (!f.follow) {
        if (told.current.has(key)) return;
        told.current.add(key);
      }
      api?.arrived({ characterId: id, walk: f.walk, outcome, at: at.place });
    },
    [api, scene],
  );
  useEffect(() => scene?.on('rest', (id, r) => (id === PLAYER_ID ? tellNow.current(true) : arrived(id, r))), [scene, arrived]);

  useEffect(() => {
    if (!api || !scene) return;
    const timers = new Set<number>();
    const off = api.onGesture(({ characterId: id, gesture }) => {
      const show = (): void => {
        scene.gesture(id, gesture);
        setGestures((g) => ({ ...g, [id]: GESTURE_ICON[gesture] }));
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          setGestures(({ [id]: _, ...rest }) => rest);
        }, GESTURE_MS);
        timers.add(timer);
      };
      if (gesture !== 'hug') return show();
      // First over to the player: the state with that walk comes right with it.
      let tries = 40;
      const wait = window.setInterval(() => {
        if (scene.where(id)?.moving && --tries > 0) return;
        window.clearInterval(wait);
        timers.delete(wait);
        show();
      }, 400);
      timers.add(wait);
    });
    return () => {
      off();
      for (const n of timers) window.clearTimeout(n);
    };
  }, [api, scene]);

  const place = useCallback(
    (people: Person[]): void => {
      if (!scene) return;
      given.current = latest.current;
      scene.setPeople(people);
      // Who was there already has no walk that could end.
      for (const [id, f] of Object.entries(given.current?.figures ?? {})) {
        // Whoever they walk to may not be in the town yet; then they are not there.
        const to = f.follow ? PLAYER_ID : f.to;
        if (f.walking && (to === undefined || scene.where(to)) && scene.where(id)?.moving === false) arrived(id, 'arrived');
      }
    },
    [scene, arrived],
  );
  return { snapshot, ready, gestures, place, leaving: useCallback(() => tellNow.current(true), []), order: useCallback((o) => void api?.order(o).catch(() => {}), [api]) };
}
