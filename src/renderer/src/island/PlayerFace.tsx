/** The player's own face: their picture, or cut out of the figure they made (T845, T904). */
import React, { useEffect, useMemo, useState } from 'react';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { readLook } from './figure/look';
import { useShownPicture } from './hud/useIslandAccount';
import { Figure } from './look/Figure';
import { CROPS } from './look/maker';
import { PLAYER_FIGURE } from './people';
import { assetUrl } from './scene/assets';
import styles from './Island.module.css';

/** Screen pixels for one of the figure's. */
const TIMES = 2;

/** `className` keeps the shape of 48 x 48: what is drawn in it stays whole pixels. */
export function PixelFace({ className = styles.youFace }: { className?: string }): React.ReactElement {
  const saved = useIslandStore((s) => s.look);
  const look = useMemo(() => readLook(saved), [saved]);
  if (look) return <Figure look={look} crop="badge" className={className} />;
  const { x, y } = CROPS.badge;
  return (
    <i
      className={className}
      style={{
        backgroundImage: `url("${assetUrl(`people/${PLAYER_FIGURE}.png`)}")`,
        backgroundPosition: `${-x * TIMES}px ${-y * TIMES}px`,
        backgroundSize: `auto ${192 * TIMES}px`,
        backgroundRepeat: 'no-repeat',
      }}
      aria-hidden="true"
    />
  );
}

export function PlayerFace(): React.ReactElement {
  const picture = useShownPicture();
  const [broken, setBroken] = useState<string | null>(null);
  useEffect(() => setBroken(null), [picture]);
  if (!picture || picture === broken) return <PixelFace />;
  return <img className={styles.youFace} src={picture} alt="" draggable={false} onError={() => setBroken(picture)} />;
}
