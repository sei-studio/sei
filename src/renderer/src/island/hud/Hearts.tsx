/**
 * How well the player and a companion know each other (T904): a heart with the level in it, and the bar to the next one. Nothing is drawn as
 * long as there are no points: how they are earned comes later (docs/agents/island-account.md, `gameActionSchema`).
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { levelOf } from '@shared/islandAccount';
import { useT } from '../../lib/i18n';
import { useIslandOn } from '../../lib/stores/useIslandStore';
import { PIXELS } from '../icons';
import { trackPart } from './track';
import { useIslandAccount } from './useIslandAccount';
import styles from './Hearts.module.css';

const SHAPE = PIXELS.heart.flatMap((row, y) => [...row].map((c, x) => (c === '#' ? `M${x} ${y}h1v1h-1z` : ''))).join('');

/** The heart alone, in the colour of the text beside it. */
export function HeartIcon(): React.ReactElement {
  return (
    <svg viewBox="-1 -1 13 12" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d={SHAPE} />
    </svg>
  );
}

export function Heart({ level, big }: { level: number; big?: boolean }): React.ReactElement {
  return (
    <span className={styles.heart} data-big={big || undefined} aria-hidden="true">
      <svg viewBox="-1 -1 13 12" shapeRendering="crispEdges">
        <path d={SHAPE} fill="none" stroke="#101f45" strokeWidth="2" />
        <path d={SHAPE} fill="#d5444a" />
        <path d="M2 2h2v1h-1v1h-1z" fill="#f79a94" />
      </svg>
      <b>{level}</b>
    </span>
  );
}

function Bar({ part }: { part: number }): React.ReactElement {
  return (
    <i className={styles.bar} aria-hidden="true">
      <i style={{ width: `${Math.round(part * 100)}%` }} />
    </i>
  );
}

const usePoints = (id: string): number => useIslandAccount((s) => s.view?.points[id] ?? 0);

/** On a companion's box in the town: the number alone. The name of the level and the bar come with the mouse, the focus or a click. */
export function HeartButton({ id, name }: { id: string; name: string }): React.ReactElement | null {
  const t = useT();
  const points = usePoints(id);
  const [pinned, setPinned] = useState(false);
  const [up, setUp] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const look = (): void => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setUp(r.bottom + 90 > window.innerHeight);
  };
  useLayoutEffect(look, []);
  if (points <= 0) return null;
  const { level, name: called, part } = levelOf(points);
  return (
    <button
      ref={ref}
      type="button"
      className={styles.button}
      aria-label={t('Level {n} with {name}: {level}', { n: level, name, level: t(called) })}
      aria-pressed={pinned}
      onMouseEnter={look}
      onFocus={look}
      onClick={() => {
        setPinned(!pinned);
        if (!pinned) trackPart('level', 'opened', { level });
      }}
      data-heart={level}
    >
      <Heart level={level} />
      <span className={styles.more} data-up={up || undefined} aria-hidden="true">
        <span>{t(called)}</span>
        <Bar part={part} />
      </span>
    </button>
  );
}

/** Under the name beside a chat, with the bar always there. Only on the island. */
export function HeartLine({ id, name }: { id: string; name: string }): React.ReactElement | null {
  const t = useT();
  const on = useIslandOn();
  const points = usePoints(id);
  if (!on || points <= 0) return null;
  const { level, name: called, part } = levelOf(points);
  const words = t('Level {n} with {name}: {level}', { n: level, name, level: t(called) });
  return (
    <div className={styles.line} role="img" aria-label={words} title={t(called)} data-heart={level}>
      <Heart level={level} />
      <Bar part={part} />
    </div>
  );
}
