/**
 * The Portal (T904): the games of other makers as tiles that fill the page. A click makes one big, with the companions and Play on it and
 * the others on a shelf below; "All games" or Escape goes back. Where things are and how they move: tiles.ts.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { launchBackseat, playGame } from '../../lib/gameLaunch';
import { useT } from '../../lib/i18n';
import { useUiStore } from '../../lib/stores/useUiStore';
import { IslandIcon } from '../IslandIcon';
import { PageBar } from '../PageBar';
import page from '../page.module.css';
import { Companions, SuggestGame } from '../PlaceParts';
import { useArrows } from '../useArrows';
import { usePlace, type PlaceView } from '../usePlace';
import { useSize } from '../useSize';
import { ANY_OTHER, PORTAL, WITH_STEPS, type PortalGame } from './games';
import styles from './Portal.module.css';
import { LAST, opening, preview, tiles, type Rect } from './tiles';

const at = (r: Rect): React.CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });
/** From this width of the narrowest tile on the names are big. */
const BIG_NAMES_PX = 440;

/** What is on the page. `stage`: the big picture, -1 for none; it stays until it is small again. `from`: the place it grows out of. */
interface Scene {
  chosen: number;
  stage: number;
  /** The big picture before this one, under it while it grows. */
  old: number;
  from: Rect | null;
  moving: boolean;
}

function Picture({ game }: { game: PortalGame }): React.ReactElement | null {
  return game.image ? <img src={game.image} alt="" draggable={false} style={{ objectPosition: game.at }} /> : null;
}

export function PortalPage({ view }: { view: PlaceView }): React.ReactElement {
  const t = useT();
  const { who, party, go, lockOf } = usePlace(view);
  const [ref, size] = useSize();
  const under = useRef<HTMLDivElement | null>(null);
  const room = useCallback(
    (el: HTMLDivElement | null) => {
      under.current = el;
      return ref(el);
    },
    [ref],
  );
  const wall = useRef<HTMLDivElement | null>(null);
  const big = useRef<HTMLDivElement | null>(null);
  const name = useRef<HTMLSpanElement | null>(null);
  const info = useRef<HTMLDivElement | null>(null);
  const shelf = useRef<HTMLDivElement | null>(null);
  const play = useRef<HTMLButtonElement | null>(null);
  const onKeyDown = useArrows();
  const [scene, setScene] = useState<Scene>(() => {
    const i = PORTAL.findIndex((g) => g.id === view.game);
    return { chosen: i, stage: i, old: -1, from: null, moving: false };
  });
  const { chosen, stage } = scene;
  const places = useMemo(() => ({ tiles: tiles(PORTAL.length, size.w, size.h), ...preview(PORTAL.length, size.w, size.h) }), [size]);
  const names = Math.min(...places.tiles.map((r) => r.w)) >= BIG_NAMES_PX;

  const choose = (i: number, spot?: HTMLElement): void => {
    const r = spot?.getBoundingClientRect(), p = under.current?.getBoundingClientRect();
    setScene((s) => ({ chosen: i, stage: i, old: s.stage, from: r && p ? { x: r.x - p.x, y: r.y - p.y, w: r.width, h: r.height } : null, moving: true }));
    go({ game: PORTAL[i].id });
  };
  const back = useCallback((): void => {
    setScene((s) => (s.chosen < 0 ? s : { ...s, chosen: -1, old: -1, from: null, moving: true }));
    go({ game: undefined });
  }, [go]);

  useLayoutEffect(() => {
    if (stage < 0) return;
    const place = (v: number): void => {
      const o = opening(scene.from ?? places.tiles[stage], places.big, v);
      if (big.current) {
        Object.assign(big.current.style, { left: `${o.big.x}px`, top: `${o.big.y}px`, width: `${o.big.w}px`, height: `${o.big.h}px` });
        if (name.current) name.current.style.opacity = String(o.name);
      }
      if (info.current) info.current.style.opacity = String(o.words);
      // From one game to the next the shelf stays up.
      if (shelf.current) shelf.current.style.transform = `translateY(${scene.old >= 0 ? 0 : Math.round(o.shelf * places.shelf)}px)`;
    };
    if (!scene.moving) return place(1);
    const done = (): void => {
      setScene((s) => ({ ...s, stage: s.chosen, old: -1, from: null, moving: false }));
      const next = chosen < 0 ? wall.current?.querySelectorAll('button')[stage] : (play.current?.disabled ? shelf.current?.querySelector('button') : play.current);
      next?.focus({ preventScroll: true });
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
    const start = performance.now();
    let frame = 0;
    const next = (): void => {
      const v = Math.min(1, (performance.now() - start) / LAST);
      place(chosen < 0 ? 1 - v : v);
      if (v < 1) frame = requestAnimationFrame(next);
      else done();
    };
    next();
    return () => cancelAnimationFrame(frame);
  }, [scene, places, chosen, stage]);

  // Before the page's own Escape (escape.ts), which leaves the Portal: with a game open it goes back to all of them.
  useEffect(() => {
    if (chosen < 0) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || useUiStore.getState().modal || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [chosen, back]);

  const open = stage >= 0 ? PORTAL[stage] : null;
  const lock = lockOf(open?.id);
  const start = (): void => {
    if (!who || !open) return;
    if (open.id === ANY_OTHER) launchBackseat(who.id);
    else playGame(who.id, open);
  };
  return (
    <div className={page.page} data-portal={open && chosen >= 0 ? open.id : 'all'}>
      <PageBar title={t('Portal')} back={chosen >= 0 ? { word: t('All games'), go: back } : null}>
        {who ? <SuggestGame characterId={who.id} /> : null}
      </PageBar>
      <div
        ref={room}
        className={`${page.under} ${styles.room}`}
      >
        <div ref={wall} data-big-names={names || undefined} inert={chosen >= 0} role="group" aria-label={t('Portal')} onKeyDown={onKeyDown}>
          {PORTAL.map((g, i) => (
            <button key={g.id} type="button" className={styles.game} style={at(places.tiles[i])} onClick={() => choose(i)} data-portal-game={g.id}>
              <Picture game={g} />
              <span className={styles.shade}>{t(g.name)}</span>
            </button>
          ))}
        </div>
        {scene.old >= 0 ? (
          <div className={styles.game} style={at(places.big)}>
            <Picture game={PORTAL[scene.old]} />
          </div>
        ) : null}
        {open ? (
          <>
            <div key={open.id} ref={big} className={styles.game} data-big-names={names || undefined} data-stage>
              <Picture game={open} />
              <span ref={name} className={styles.shade} aria-hidden="true">
                {t(open.name)}
              </span>
            </div>
            <div ref={info} className={`${page.info} ${styles.info}`} style={{ bottom: places.shelf }} inert={chosen < 0}>
              {lock ? <p>{lock}</p> : null}
              <h2 aria-live="polite">{t(open.name)}</h2>
              {open.id === ANY_OTHER && who
                ? WITH_STEPS.map((g) => (
                    <button key={g.id} type="button" className={page.btn} disabled={lock !== null} onClick={() => playGame(who.id, g)} data-portal-steps={g.id}>
                      <span>{t(g.name)}</span>
                    </button>
                  ))
                : null}
              {who ? <Companions party={party} who={who} onPick={(characterId) => go({ characterId })} /> : null}
              <button ref={play} type="button" className={page.go} disabled={!who || lock !== null} onClick={start} data-place-play>
                <IslandIcon name="start" />
                <span>{t('Play')}</span>
              </button>
            </div>
            <div ref={shelf} className={styles.shelf} style={{ height: places.shelf }} inert={chosen < 0} role="group" aria-label={t('All games')} onKeyDown={onKeyDown} data-shelf>
              {PORTAL.flatMap((g, i) => (i === stage ? [] : [{ g, i }])).map(({ g, i }, k) => (
                <button key={g.id} type="button" className={styles.game} style={at(places.spots[k])} onClick={(e) => choose(i, e.currentTarget)} data-portal-game={g.id}>
                  <Picture game={g} />
                  <span className={styles.shade}>{t(g.name)}</span>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
