/**
 * The names of the town (T845, T904): one button for every companion and every building. Each is there for the Tab key, and is seen when
 * the mouse or the focus is on its place, or all of them at once after "?". They say in a word or two what a place is for; Enter does
 * what a click on the place does.
 */
import React, { useEffect, useRef, useState } from 'react';
import { TOWN_BUILDINGS, type TownBuilding } from '@shared/town';
import { useT } from '../lib/i18n';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { MIN_TOP, moveTo, overSpot, useFollow, type Drawn, type Rect } from './follow';
import { spread } from './hud/spread';
import { byJoining, housesOf, PLAYER_ID, residentOf, type PartyMember } from './people';
import type { IslandScene } from './sceneFactory';
import styles from './Island.module.css';

/** What a place is called, and what it is for. */
const PLACES: Partial<Record<TownBuilding, readonly [name: string, use: string]>> = {
  portal: ['Portal', 'Big games'],
  arcade: ['Arcade', 'Small games'],
  guild: ['Guild', 'Your plans'],
  campfire: ['Campfire', 'Calls'],
  tower: ['Tower', 'Backseat'],
  terminal: ['Terminal', 'New companions'],
  workshop: ['Workshop', 'Looks and voice'],
};

/** What the mouse is on, by the id of the building or the person. */
function useOver(scene: IslandScene): string | null {
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    const off = scene.on('over', (h) => setOver(h && h.kind !== 'ground' ? h.id : null));
    return () => {
      off();
      setOver(null);
    };
  }, [scene]);
  return over;
}

export interface TownPlacesProps {
  party: readonly PartyMember[];
  scene: IslandScene;
  drawn: Drawn;
  /** What a box is open about: its label would only be in the way. */
  except: string | null;
  /** Companions who are new here: a label says so until the player has been with them. */
  fresh: readonly string[];
  onPerson: (id: string) => void;
  onBuilding: (id: TownBuilding) => void;
}

export function TownPlaces({ party, scene, drawn, except, fresh, onPerson, onBuilding }: TownPlacesProps): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const all = useIslandStore((s) => s.labels);
  const over = useOver(scene);
  const place = (): void => {
    const own = ref.current;
    const town = own?.parentElement;
    if (!own || !town) return;
    const size = { w: town.clientWidth, h: town.clientHeight };
    const focus = document.activeElement;
    const shown = [...own.querySelectorAll<HTMLElement>('[data-place]')].filter((el) => el.dataset.shown || el === focus);
    // Somebody indoors stands nowhere: their name is in the middle then.
    const labels = shown.map((el) => ({ w: el.offsetWidth, h: el.offsetHeight, at: scene.screenPos(el.dataset.place ?? '') ?? { x: size.w / 2, y: size.h / 2 } }));
    const spots = all ? spread(size, labels, controls(town), MIN_TOP) : labels.map((l) => overSpot(size, l, l.at, MIN_TOP));
    shown.forEach((el, i) => moveTo(el, spots[i].x, spots[i].y));
  };
  useFollow(place, drawn);
  const nameOf = (id: TownBuilding): string => {
    if (id === 'yourHouse') return t('Your house');
    const who = residentOf(party, id);
    return who ? t("{name}'s house", { name: who.name }) : t('Empty house');
  };
  /** The label, and its name for a screen reader when that says more. */
  const words = (id: TownBuilding): { text: string; name?: string } => {
    const own = PLACES[id];
    const who = residentOf(party, id);
    if (who && fresh.includes(who.id)) return { text: t('{name} moved in', { name: who.name }) };
    return own ? { text: t(own[1]), name: `${t(own[0])}: ${t(own[1])}` } : { text: nameOf(id) };
  };
  const housed = new Set([...housesOf(party).values()].map((c) => c.id));
  const shown = (id: string, always: boolean): string | undefined => ((id === over || always) && id !== except ? 'true' : undefined);
  return (
    <div ref={ref} role="group" aria-label={t('Places')} onFocus={place}>
      {byJoining(party).map((c) => {
        // Without a house of their own the label is over their head.
        const isNew = fresh.includes(c.id) && !housed.has(c.id);
        return (
          <button key={c.id} type="button" className={styles.placeName} data-place={c.id} data-key={`face:${c.id}`} data-shown={shown(c.id, isNew)} data-fresh={isNew || undefined} onClick={() => onPerson(c.id)}>
            {isNew ? t('{name} is new here', { name: c.name }) : c.name}
          </button>
        );
      })}
      {TOWN_BUILDINGS.map((id) => {
        const { text, name } = words(id);
        const isNew = fresh.includes(residentOf(party, id)?.id ?? '');
        return (
          <button key={id} type="button" className={styles.placeName} data-place={id} data-key={`place:${id}`} data-shown={shown(id, all || isNew)} data-fresh={isNew || undefined} aria-label={name} onClick={() => onBuilding(id)}>
            {text}
          </button>
        );
      })}
      {over === PLAYER_ID && !all ? (
        <span className={styles.placeName} data-place={PLAYER_ID} data-shown="true" aria-hidden="true">
          {t('Your card')}
        </span>
      ) : null}
    </div>
  );
}

/** The player's corner with its word, and the buttons, in the town's own pixels. */
function controls(town: HTMLElement): Rect[] {
  const from = town.getBoundingClientRect();
  return [...town.querySelectorAll(`[data-hud],[data-hud] > .${styles.tip}`)].map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left - from.left, top: r.top - from.top, right: r.right - from.left, bottom: r.bottom - from.top };
  });
}
