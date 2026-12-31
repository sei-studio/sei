/** The player's own face: cut out of the figure they made, or of the one everybody starts with (T845). */
import React, { useMemo } from 'react';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { readLook } from './figure/look';
import { Figure } from './look/Figure';
import { CROPS } from './look/maker';
import { PLAYER_FIGURE } from './people';
import { assetUrl } from './scene/assets';
import styles from './Island.module.css';

/** Screen pixels for one of the figure's. */
const TIMES = 2;

export function PlayerFace(): React.ReactElement {
  const saved = useIslandStore((s) => s.look);
  const look = useMemo(() => readLook(saved), [saved]);
  if (look) return <Figure look={look} crop="badge" className={styles.youFace} />;
  const { x, y } = CROPS.badge;
  return (
    <i
      className={styles.youFace}
      style={{ background: `url("${assetUrl(`people/${PLAYER_FIGURE}.png`)}") ${-x * TIMES}px ${-y * TIMES}px / auto ${192 * TIMES}px` }}
      aria-hidden="true"
    />
  );
}
