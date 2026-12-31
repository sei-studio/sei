/**
 * The town for the Tab key (T845): one button for every companion and every
 * building. Nothing is drawn until the focus reaches one; then its name stands
 * over the place, and Enter does what a click there does.
 */
import React, { useRef } from 'react';
import { TOWN_BUILDINGS, type TownBuilding } from '@shared/town';
import { useT } from '../lib/i18n';
import { MIN_TOP, moveTo, overSpot, useFollow, type Drawn } from './follow';
import { byJoining, residentOf, type PartyMember } from './people';
import type { IslandScene } from './sceneFactory';
import styles from './Island.module.css';

const NAMES: Partial<Record<TownBuilding, string>> = {
  portal: 'Portal',
  arcade: 'Arcade',
  guild: 'Guild',
  campfire: 'Campfire',
  tower: 'Tower',
  terminal: 'Terminal',
  workshop: 'Workshop',
  yourHouse: 'Your house',
};

export interface TownPlacesProps {
  party: readonly PartyMember[];
  scene: IslandScene;
  drawn: Drawn;
  onPerson: (id: string) => void;
  onBuilding: (id: TownBuilding) => void;
}

export function TownPlaces({ party, scene, drawn, onPerson, onBuilding }: TownPlacesProps): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const place = (): void => {
    const el = document.activeElement as HTMLElement | null;
    const town = ref.current?.parentElement;
    if (!el || !town || !ref.current?.contains(el)) return;
    const size = { w: town.clientWidth, h: town.clientHeight };
    // Somebody indoors stands nowhere: their name is in the middle then.
    const at = scene.screenPos(el.dataset.place ?? '') ?? { x: size.w / 2, y: size.h / 2 };
    const p = overSpot(size, { w: el.offsetWidth, h: el.offsetHeight }, at, MIN_TOP);
    moveTo(el, p.x, p.y);
  };
  useFollow(place, drawn);
  const nameOf = (id: TownBuilding): string => {
    const own = NAMES[id];
    if (own) return t(own);
    const who = residentOf(party, id);
    return who ? t("{name}'s house", { name: who.name }) : t('Empty house');
  };
  return (
    <div ref={ref} role="group" aria-label={t('Places')} onFocus={place}>
      {byJoining(party).map((c) => (
        <button key={c.id} type="button" className={styles.placeName} data-place={c.id} data-key={`face:${c.id}`} onClick={() => onPerson(c.id)}>
          {c.name}
        </button>
      ))}
      {TOWN_BUILDINGS.map((id) => (
        <button key={id} type="button" className={styles.placeName} data-place={id} data-key={`place:${id}`} onClick={() => onBuilding(id)}>
          {nameOf(id)}
        </button>
      ))}
    </div>
  );
}
