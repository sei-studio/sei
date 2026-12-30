/**
 * What a clicked companion can be asked to do in the town (T845): come along,
 * go somewhere, stay. She does it without a word; talking is the field above.
 */
import React, { useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { housesOf, TOWN_SPOTS, type TownOrder, type TownPlace } from '@shared/town';
import { useT } from '../lib/i18n';
import { IslandIcon } from './IslandIcon';
import { useMenu } from './keys';
import styles from './Island.module.css';

export type AskHer = (o: Omit<TownOrder, 'characterId'>) => void;

const PLACE_LABEL: Partial<Record<TownPlace, string>> = {
  campfire: 'Campfire',
  bridge: 'Bridge',
  jetty: 'Jetty',
  bigTree: 'Big tree',
  tower: 'Lookout tower',
  guild: 'Guild',
  terminal: 'Terminal',
  portal: 'Portal',
  workshop: 'Workshop',
};
const ORDER: readonly TownPlace[] = ['campfire', ...TOWN_SPOTS, 'tower', 'guild', 'terminal', 'portal', 'workshop'];

function Places({ who, party, ask }: { who: Character; party: readonly Character[]; ask(place: TownPlace): void }): React.ReactElement {
  const t = useT();
  const menu = useMenu('places');
  const homes = [...housesOf(party)].filter(([, c]) => c.id !== who.id);
  const home = [...housesOf(party)].find(([, c]) => c.id === who.id)?.[0];
  const rows: [TownPlace, string][] = [
    ...ORDER.map((p): [TownPlace, string] => [p, t(PLACE_LABEL[p]!)]),
    ...(home ? [[home, t("{name}'s house", { name: who.name })] as [TownPlace, string]] : []),
    ['yourHouse', t('Your house')],
    ...homes.map(([p, c]): [TownPlace, string] => [p, t("{name}'s house", { name: c.name })]),
  ];
  return (
    <div {...menu} className={styles.places} role="menu" aria-label={t('Go to')} data-island-places>
      {rows.map(([p, label]) => (
        <button key={p} type="button" role="menuitem" className={styles.row} onClick={() => ask(p)} data-place={p}>
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

export function TownOrders({ who, party, follows, ask }: { who: Character; party: readonly Character[]; follows: boolean; ask: AskHer }): React.ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={styles.quickRow} data-island-orders>
        <button type="button" className={styles.tool} onClick={() => ask({ do: 'follow' })} disabled={follows}>
          <IslandIcon name="party" />
          <span>{t('Come with me')}</span>
        </button>
        <button type="button" className={styles.tool} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          <IslandIcon name="pin" />
          <span>{t('Go to')}</span>
        </button>
        <button type="button" className={styles.tool} onClick={() => ask({ do: 'stay' })}>
          <IslandIcon name="stay" />
          <span>{t('Stay')}</span>
        </button>
      </div>
      {open ? (
        <Places
          who={who}
          party={party}
          ask={(place) => {
            setOpen(false);
            ask({ do: 'go', place });
          }}
        />
      ) : null}
    </>
  );
}
