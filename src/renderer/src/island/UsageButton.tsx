/** The star of the town that opens the plan page (T904): its light is the plan, the star itself fills with what is left. */
import React, { useEffect, useRef } from 'react';
import { useT } from '../lib/i18n';
import { IslandIcon } from './IslandIcon';
import styles from './Island.module.css';
import { leftWords, LOW, useUsageLeft } from './plan/left';
import { glows, H, usageGlow, W } from './usageGlow';

/** Whole, filled from below, or only its outline. Whole again on extra credits: everything still works. */
function Star({ cells, extra }: { cells: number | null; extra: boolean }): React.ReactElement {
  if (extra || cells === null || cells > LOW) return <IslandIcon name="star" />;
  if (cells <= 0) {
    return (
      <svg viewBox="1 0 22 22" fill="none" stroke="#9fb0d2" strokeWidth="1.2" aria-hidden="true" data-star="empty">
        <path d="M12 3.2l1.3 6.5L19.8 11l-6.5 1.3L12 18.8l-1.3-6.5L4.2 11l6.5-1.3z" />
      </svg>
    );
  }
  return (
    <i className={styles.lowStar} data-star="low">
      <IslandIcon name="star" />
      <i style={{ clipPath: `inset(${100 - 16 * cells - 8}% 0 0 0)` }}>
        <IslandIcon name="star" />
      </i>
    </i>
  );
}

export function UsageButton({ onClick }: { onClick: () => void }): React.ReactElement {
  const t = useT();
  const { plan, cells, extra } = useUsageLeft();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const lit = glows(plan, cells);
  useEffect(() => (lit && canvas.current && cells !== null ? usageGlow(canvas.current, plan, cells) : undefined), [lit, plan, cells]);
  const words = cells === null ? undefined : leftWords(cells, extra);
  return (
    <button type="button" className={styles.ico} onClick={onClick} data-key="star" title={words} aria-label={words && `${t('Playtime')}, ${words}`}>
      {lit ? <canvas ref={canvas} className={styles.usageGlow} width={W} height={H} aria-hidden="true" data-usage-glow={plan} /> : null}
      <Star cells={cells} extra={extra} />
      <span>{t('Playtime')}</span>
    </button>
  );
}
