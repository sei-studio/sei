/**
 * The moment a level is reached (T904), at the foot of the bare town. The level last told is kept (`island_seen.levels`), so it comes once,
 * and nothing is told for what was there before. A keepsake can stand with it, with the one button that takes it.
 */
import React, { useEffect, useState } from 'react';
import { levelOf, LEVELS } from '@shared/islandAccount';
import { useT } from '../../lib/i18n';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { IslandIcon } from '../IslandIcon';
import type { PartyMember } from '../people';
import { Heart } from './Hearts';
import { trackPart } from './track';
import { useIslandAccount } from './useIslandAccount';
import island from '../Island.module.css';
import styles from './Hud.module.css';

export interface Keepsake {
  picture: string;
  /** "Lyra's bunting, for your house" */
  text: string;
  /** "Hang it up" */
  action: string;
  onTake: () => void;
}

/** Who has just reached a level the player was not told of. `ready`: they can see it now. */
export function useLevelUp(party: readonly PartyMember[], ready: boolean): { who: PartyMember; level: number; close: () => void } | null {
  const points = useIslandAccount((s) => s.view?.points);
  const seen = useIslandStore((s) => s.seen);
  const noteSeen = useIslandStore((s) => s.noteSeen);
  const [now, setNow] = useState<{ id: string; level: number } | null>(null);
  useEffect(() => {
    if (!points || !seen || !ready || now) return;
    const all = party.filter((c) => (points[c.id] ?? 0) > 0).map((c) => ({ id: c.id, level: levelOf(points[c.id]).level, was: seen.levels?.[c.id] }));
    const up = all.find((c) => c.was !== undefined && c.level > c.was);
    const fresh = all.filter((c) => c.was === undefined || c === up);
    if (!fresh.length) return;
    noteSeen((was) => ({ ...was, levels: { ...was.levels, ...Object.fromEntries(fresh.map((c) => [c.id, c.level])) } }));
    if (!up) return;
    setNow({ id: up.id, level: up.level });
    trackPart('level', 'used', { what: 'up', level: up.level });
  }, [points, seen, ready, now, party, noteSeen]);
  const who = now && party.find((c) => c.id === now.id);
  return who ? { who, level: now.level, close: () => setNow(null) } : null;
}

export function LevelUp({ who, level, keepsake, onClose }: { who: PartyMember; level: number; keepsake?: Keepsake; onClose: () => void }): React.ReactElement {
  const t = useT();
  return (
    <div className={`${styles.panel} ${styles.levelUp}`} role="status" data-level-up={level}>
      <Heart level={level} big />
      <div>
        <h2>{t(LEVELS[level - 1]?.name ?? '')}</h2>
        <p>{keepsake ? keepsake.text : t('You and {name} know each other better now.', { name: who.name })}</p>
      </div>
      {keepsake ? (
        <>
          <img src={keepsake.picture} alt="" draggable={false} />
          <button
            type="button"
            className={island.main}
            onClick={() => {
              keepsake.onTake();
              onClose();
            }}
          >
            {keepsake.action}
          </button>
        </>
      ) : null}
      <button type="button" className={styles.close} onClick={onClose} aria-label={t('Close')}>
        <IslandIcon name="close" />
      </button>
    </div>
  );
}
