/**
 * A title as a pixel plate (T904): its sign on the left, the metal says how hard it was. The name is text, so it is right in every language.
 * Three pictures make one: the left end with the sign, a middle that repeats, the right end.
 */
import React from 'react';
import { titleDef, type Rank, type TitleDef } from '@shared/quests';
import { useT } from '../../../lib/i18n';
import type { MarkProps } from '../parts';
import { titleName } from '../texts';
import styles from './Plate.module.css';

const FILES = import.meta.glob<string>('../art/plates/*.png', { eager: true, query: '?url&no-inline', import: 'default' });
const file = (name: string): string => FILES[`../art/plates/${name}.png`];
const SIGNS: Record<TitleDef['set'], string> = {
  minecraft: 'pick', stardew: 'sprout', dst: 'fire', chess: 'rook', draw: 'brush', four: 'board', fleet: 'anchor', backseat: 'eye', island: 'house', together: 'heart', all: 'star',
  first: 'house', company: 'heart', days: 'house',
};
export const plateFiles = (set: TitleDef['set'], rank: Rank): [string, string, string] => [file(`${rank}-l-${SIGNS[set]}`), file(`${rank}-m`), file(`${rank}-r`)];

/** In latin letters; Chinese and Japanese ones are twice as wide. */
const length = (name: string): number => [...name].reduce((n, c) => n + (c > '\u2e80' ? 2 : 1), 0);
/** Whether the large plate fits under the player's figure. */
export const isShort = (name: string): boolean => length(name) <= 10;
/** Smaller letters, so that the longest names are whole on the wall. */
const isLong = (name: string): boolean => length(name) > 18;

export function Plate({ title, big, off }: MarkProps): React.ReactElement | null {
  const t = useT();
  const def = titleDef(title), name = titleName(t, title);
  if (!def || !name) return null;
  const [left, middle, right] = plateFiles(def.set, def.rank);
  return (
    <span className={styles.plate} data-rank={def.rank} data-big={big || undefined} data-long={isLong(name) || undefined} data-off={off || undefined} title={name}>
      <img src={left} alt="" draggable={false} />
      <b style={{ backgroundImage: `url(${middle})` }}>
        <span>{name}</span>
      </b>
      <img src={right} alt="" draggable={false} />
    </span>
  );
}
