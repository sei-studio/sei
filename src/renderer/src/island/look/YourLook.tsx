/**
 * "Your look" (T845): the player makes the figure that walks in the town. Every way out keeps what was made, like the profile editors do;
 * Undo is the way back. Saved in this profile's settings on this computer, sent nowhere.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../lib/i18n';
import { sei } from '../../lib/ipcClient';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { readLook, type Look } from '../figure/look';
import { pictureKept, pictureSoon, sheetSoon } from '../figure/soon';
import type { Pixels } from '../figure/sheet';
import type { Dir } from '../figure/types';
import { IslandIcon } from '../IslandIcon';
import background from './background.png';
import { choose, rowsOf, START, surprise, TABS, type Crop, type Row, type Tab } from './maker';
import styles from './YourLook.module.css';

/** The part of the 32 x 48 figure a tile shows. */
const CROPS: Record<Crop, { x: number; y: number; w: number; h: number }> = {
  face: { x: 6, y: 11, w: 20, h: 16 },
  head: { x: 0, y: 1, w: 32, h: 26 },
  chest: { x: 0, y: 19, w: 32, h: 26 },
  legs: { x: 0, y: 22, w: 32, h: 26 },
  whole: { x: 0, y: 0, w: 32, h: 48 },
};
const SIDES: Dir[] = ['f', 'r', 'b', 'l'];
const UNDO_STEPS = 100;
/** A look nobody changed for this long is drawn for the town ahead of time. */
const REST_MS = 500;

/** One standing figure. Keeps the last picture until the next one is there. */
function Figure({ look, dir = 'f', crop = 'whole', className }: { look: Look; dir?: Dir; crop?: Crop; className?: string }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const { x, y, w, h } = CROPS[crop];
  useLayoutEffect(() => {
    const show = (p: Pixels): void => ref.current?.getContext('2d')?.putImageData(new ImageData(p.data, p.width, p.height), -x, -y);
    const kept = pictureKept(look, dir);
    if (kept) return show(kept);
    return pictureSoon(look, dir, show);
  }, [look, dir, x, y]);
  return <canvas ref={ref} className={className} width={w} height={h} data-crop={crop} aria-hidden="true" />;
}

/** The arrow keys walk through a row of buttons; Tab leaves it. */
function onArrows(e: React.KeyboardEvent<HTMLDivElement>): void {
  const all = [...e.currentTarget.querySelectorAll('button')],
    at = all.indexOf(e.target as HTMLButtonElement);
  if (at < 0) return;
  const top = all[0].offsetTop,
    across = Math.max(1, all.filter((b) => b.offsetTop === top).length);
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -across, ArrowDown: across, Home: -at, End: all.length - 1 - at }[e.key];
  if (step === undefined) return;
  e.preventDefault();
  all[at + step]?.focus();
}

function Choices({ row, look, onLook }: { row: Row; look: Look; onLook: (l: Look) => void }): React.ReactElement {
  const t = useT();
  const list = row.kind === 'tiles' ? row.choices : row.colours;
  const stop = Math.max(0, list.findIndex((c) => c.on));
  return (
    <div
      data-row={row.kind}
      role={row.kind === 'tiles' && row.many ? 'group' : 'radiogroup'}
      aria-label={t(row.label)}
      className={row.kind === 'tiles' ? styles.tiles : styles.colours}
      onKeyDown={onArrows}
    >
      {row.kind === 'tiles'
        ? row.choices.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role={row.many ? 'checkbox' : 'radio'}
              aria-checked={c.on}
              aria-label={t(c.label)}
              title={t(c.label)}
              tabIndex={i === stop ? 0 : -1}
              className={styles.tile}
              onClick={() => onLook(choose(row, c, look))}
            >
              <Figure look={c.show ?? c.look} crop={c.crop} />
            </button>
          ))
        : row.colours.map((c, i) => (
            <button
              key={c.hex}
              type="button"
              role="radio"
              aria-checked={c.on}
              aria-label={t(row.each, { n: i + 1 })}
              tabIndex={i === stop ? 0 : -1}
              className={styles.colour}
              style={{ background: c.hex }}
              onClick={() => onLook(c.look)}
            />
          ))}
    </div>
  );
}

export function YourLook({ onBack }: { onBack: () => void }): React.ReactElement {
  const t = useT();
  const [look, setLook] = useState<Look>(() => ({ ...START, ...readLook(useIslandStore.getState().look) }));
  const [past, setPast] = useState<Look[]>([]);
  const [tab, setTab] = useState<Tab>('hair');
  const [side, setSide] = useState(0);
  const [name, setName] = useState('');
  const savedName = useRef('');
  const rows = useMemo(() => rowsOf(tab, look), [tab, look]);

  useEffect(() => {
    void sei
      .getConfig()
      .then((cfg) => {
        savedName.current = (cfg.preferred_name ?? '').trim();
        setName((old) => old || savedName.current);
      })
      .catch(() => {});
  }, []);

  const change = useCallback(
    (next: Look) => {
      if (JSON.stringify(next) === JSON.stringify(look)) return;
      setPast((p) => [...p, look].slice(-UNDO_STEPS));
      setLook(next);
    },
    [look],
  );
  const undo = useCallback(() => {
    if (!past.length) return;
    setLook(past[past.length - 1]);
    setPast(past.slice(0, -1));
  }, [past]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z' || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

  // The town asks for the same sheet a moment later, and finds it ready.
  useEffect(() => {
    const timer = setTimeout(() => void sheetSoon(readLook(look)!).catch(() => {}), REST_MS);
    return () => clearTimeout(timer);
  }, [look]);

  // Leaving, whichever way: Done, Back, Escape, another screen. Not when the account changed: that figure and name are somebody else's.
  const leave = useRef(() => {});
  leave.current = () => {
    const typed = name.trim();
    const newName = typed && typed !== savedName.current ? typed : undefined;
    if (past.length || newName) void useIslandStore.getState().setLook(look, newName);
  };
  useEffect(() => {
    const { scope } = useIslandStore.getState();
    return () => {
      if (useIslandStore.getState().scope === scope) leave.current();
    };
  }, []);

  const onTabKey = (e: React.KeyboardEvent): void => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = TABS[(TABS.findIndex((x) => x.id === tab) + step + TABS.length) % TABS.length];
    setTab(next.id);
    document.getElementById(`look-tab-${next.id}`)?.focus();
  };

  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <button type="button" className={styles.btn} onClick={onBack} aria-label={t('Back')} data-island-back>
          <IslandIcon name="back" />
        </button>
        <h1>{t('Your look')}</h1>
        <button type="button" className={styles.btn} onClick={undo} disabled={!past.length} aria-label={t('Undo')} title={t('Undo')} data-look-undo>
          <IslandIcon name="undo" />
        </button>
        <button type="button" className={styles.btn} onClick={() => change(surprise())} data-look-surprise>
          <IslandIcon name="dice" />
          <span>{t('Surprise me')}</span>
        </button>
      </header>

      <div className={styles.me} style={{ backgroundImage: `url(${background})` }}>
        <Figure look={look} dir={SIDES[side]} className={styles.figure} />
        <button type="button" className={styles.turn} data-side="left" onClick={() => setSide((side + 1) % 4)} aria-label={t('Turn left')}>
          <IslandIcon name="left" />
        </button>
        <button type="button" className={styles.turn} data-side="right" onClick={() => setSide((side + 3) % 4)} aria-label={t('Turn right')}>
          <IslandIcon name="right" />
        </button>
        <label className={styles.name}>
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label={t('Your name')} maxLength={60} spellCheck={false} autoComplete="off" />
          <IslandIcon name="edit" />
        </label>
      </div>

      <div className={styles.panel}>
        <div role="tablist" aria-label={t('Your look')} className={styles.tabs} onKeyDown={onTabKey}>
          {TABS.map((x) => (
            <button
              key={x.id}
              id={`look-tab-${x.id}`}
              type="button"
              role="tab"
              aria-selected={x.id === tab}
              aria-controls="look-choices"
              tabIndex={x.id === tab ? 0 : -1}
              onClick={() => setTab(x.id)}
            >
              {t(x.label)}
            </button>
          ))}
        </div>
        <div id="look-choices" role="tabpanel" aria-labelledby={`look-tab-${tab}`} className={styles.choices} key={tab}>
          {rows.length ? (
            rows.map((row) => <Choices key={row.label} row={row} look={look} onLook={change} />)
          ) : (
            <p>{t('Your outfit already covers your legs. Pick another top to change this.')}</p>
          )}
        </div>
        <button type="button" className={styles.done} onClick={onBack} data-look-done>
          {t('Done')}
        </button>
      </div>
    </div>
  );
}
