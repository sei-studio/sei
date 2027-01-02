/**
 * The Arcade (T904): one big machine. Our own games are its buttons, the chosen one is on its screen, with the companions next to its name.
 * The machine is drawn (machine.ts); what can be pressed and read lies over it.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { playGame } from '../../lib/gameLaunch';
import { useT } from '../../lib/i18n';
import { IslandIcon } from '../IslandIcon';
import { PageBar } from '../PageBar';
import page from '../page.module.css';
import { Companions, SuggestGame } from '../PlaceParts';
import { useArrows } from '../useArrows';
import { useSize } from '../useSize';
import { usePlace, type PlaceView } from '../usePlace';
import styles from './Arcade.module.css';
import { ARCADE } from './games';
import { layout, type Rect } from './machine';
import { MachineView } from './MachineView';

/** Without a machine by then the page is used without it. */
const LATE_MS = 1500;

/** Letters of the longest word: a button as wide as that word makes it smaller before it breaks it (Arcade.module.css). */
const longest = (name: string): number => Math.max(...name.split(/\s+/).map((w) => w.length));

const at = (r: Rect): React.CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });

export function ArcadePage({ view }: { view: PlaceView }): React.ReactElement {
  const t = useT();
  const { who, party, go, lockOf } = usePlace(view);
  const [ref, size] = useSize();
  const [over, setOver] = useState(-1);
  const m = useMemo(() => layout(size.w, size.h, ARCADE.length), [size]);
  const chosen = Math.max(0, ARCADE.findIndex((g) => g.def.id === view.game));
  const game = ARCADE[chosen].def;
  const lock = lockOf(game.id);
  const onKeyDown = useArrows();
  const play = useRef<HTMLButtonElement | null>(null);
  // The keyboard starts at Play: the game of the last time is already chosen.
  useLayoutEffect(() => play.current?.focus({ preventScroll: true }), []);
  // The words come with the machine they stand on, but never wait long for it.
  const [drawn, setDrawn] = useState<'soon' | 'late' | 'yes'>('soon');
  const onShown = useCallback(() => setDrawn('yes'), []);
  useEffect(() => {
    const late = setTimeout(() => setDrawn((d) => (d === 'soon' ? 'late' : d)), LATE_MS);
    return () => clearTimeout(late);
  }, []);
  return (
    <div className={page.page} data-arcade>
      <PageBar title={t('Arcade')}>{who ? <SuggestGame characterId={who.id} /> : null}</PageBar>
      <div ref={ref} className={`${page.under} ${styles.room}`} data-drawn={drawn}>
        <MachineView games={ARCADE} machine={m} size={size} chosen={chosen} over={over} onShown={onShown} />
        <div className={`${page.info} ${styles.info}`} style={{ left: m.screen.x, width: m.screen.w, bottom: size.h - m.screen.y - m.screen.h }}>
          {lock ? <p>{lock}</p> : null}
          <h2 aria-live="polite">{t(game.name)}</h2>
          {who ? <Companions party={party} who={who} onPick={(characterId) => go({ characterId })} /> : null}
        </div>
        <div role="group" aria-label={t('Arcade')} onKeyDown={onKeyDown}>
          {ARCADE.map(({ def }, i) => {
            const b = m.buttons[i];
            // The cap is lower by two dots when it is pressed in.
            const face = { x: b.x + m.k, y: b.y + (i === chosen ? 2 * m.k : 0), w: b.w - 2 * m.k, h: b.h - (i === chosen ? 5 : 4) * m.k };
            return (
              <button
                key={def.id}
                type="button"
                className={styles.game}
                style={at(face)}
                aria-pressed={i === chosen}
                onClick={() => go({ game: def.id })}
                onPointerEnter={() => setOver(i)}
                onPointerLeave={() => setOver(-1)}
                data-arcade-game={def.id}
              >
                <span style={{ '--letters': longest(t(def.name)) } as React.CSSProperties}>{t(def.name)}</span>
              </button>
            );
          })}
        </div>
        <button ref={play} type="button" className={styles.play} style={at({ ...m.play, h: m.play.h - 4 * m.k })} disabled={!who || lock !== null} onClick={() => who && playGame(who.id, game, undefined, true)} data-place-play>
          <IslandIcon name="start" />
          <span>{t('Play')}</span>
        </button>
      </div>
    </div>
  );
}
