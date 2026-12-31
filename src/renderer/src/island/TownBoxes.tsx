/**
 * The small boxes a building opens when there is no screen for it (T845):
 * the guild, the workshop, an empty house and the player's own. They stand
 * over their building.
 */
import React, { useEffect, useRef } from 'react';
import type { Character } from '@shared/characterSchema';
import type { HomeNextStep } from '@shared/homeNextStep';
import {
  launchHomeNextStep,
  nameInSentence,
  nextStepButtonLabel,
  nextStepTarget,
  trackNextStepShown,
} from '../lib/homeNextStep';
import { useT } from '../lib/i18n';
import { useHomeNextStepStore } from '../lib/stores/useHomeNextStepStore';
import { useIslandStore, type IslandBox } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { Face } from './Face';
import { IslandIcon } from './IslandIcon';
import { freeSpot, MIN_TOP, moveTo, overSpot, useFollow, type Anchor, type Drawn, type Side } from './follow';
import { focusLost, useMenu } from './keys';
import type { BuildingRect } from './sceneFactory';
import { openLook, openTerminal } from './townActions';
import styles from './Island.module.css';

/** What the guild has today: the plan or goal the classic home shows as "up next". */
function Guild({ quest, party }: { quest: HomeNextStep | null; party: readonly Character[] }): React.ReactElement {
  const t = useT();
  const setBox = useIslandStore((s) => s.setBox);
  const dismiss = useHomeNextStepStore((s) => s.dismiss);
  const who = quest ? party.find((c) => c.id === quest.characterId) : undefined;
  const shown = who ? quest : null;
  useEffect(() => {
    if (shown) trackNextStepShown(shown);
  }, [shown]);
  if (!shown || !who) {
    return (
      <div className={styles.place} role="group" aria-label={t('Guild')} data-island-box="guild">
        <b>{t('Guild')}</b>
        <p>{t('When you plan something with a companion, it shows up here.')}</p>
      </div>
    );
  }
  const name = nameInSentence(who.name);
  return (
    <div className={styles.place} role="group" aria-label={t('Guild')} data-island-box="guild" data-home-next-step={shown.source}>
      <div className={styles.placeHead}>
        <i className={styles.rowFace}>
          <Face who={who} />
        </i>
        <b>{t('Up next with {name}', { name })}</b>
      </div>
      <p>{shown.text}</p>
      <div className={styles.placeRow}>
        <button
          type="button"
          className={styles.quiet}
          onClick={() => {
            dismiss(shown);
            setBox(null);
          }}
        >
          {t('Dismiss')}
        </button>
        <button
          type="button"
          className={styles.main}
          onClick={() => {
            setBox(null);
            launchHomeNextStep(shown);
          }}
        >
          {nextStepButtonLabel(nextStepTarget(shown), name, t)}
        </button>
      </div>
    </div>
  );
}

function YourHouse(): React.ReactElement {
  const t = useT();
  const menu = useMenu('your-house');
  return (
    <div {...menu} className={styles.who} role="menu" aria-label={t('Your house')} data-island-box="your-house">
      <button type="button" role="menuitem" className={styles.row} onClick={openLook}>
        <IslandIcon name="person" />
        <span>{t('Your look')}</span>
      </button>
      <button type="button" role="menuitem" className={styles.row} onClick={() => useUiStore.getState().navigate({ kind: 'settings' })}>
        <IslandIcon name="settings" />
        <span>{t('Settings')}</span>
      </button>
    </div>
  );
}

export interface PlaceBoxProps {
  box: Extract<IslandBox, { kind: 'guild' | 'workshop' | 'empty-house' | 'your-house' }>;
  party: readonly Character[];
  quest: HomeNextStep | null;
  anchor: Anchor;
  drawn: Drawn;
  /** The buildings on screen now: the box stays off their roofs. */
  roofs: () => readonly BuildingRect[];
}

export function PlaceBox({ box, party, quest, anchor, drawn, roofs }: PlaceBoxProps): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const side = useRef<Side>('over');
  // The list of the player's own house takes the focus itself.
  useEffect(() => {
    if (focusLost()) ref.current?.focus({ preventScroll: true });
  }, []);
  useFollow(() => {
    const el = ref.current;
    const town = el?.parentElement;
    if (!el || !town) return;
    const size = { w: town.clientWidth, h: town.clientHeight };
    const at = anchor() ?? { x: size.w / 2, y: size.h / 2 };
    const own = { w: el.offsetWidth, h: el.offsetHeight };
    const all = roofs();
    const about = 'at' in box ? box.at : box.kind;
    const p = freeSpot(size, own, at, at.y + 40, all, { over: overSpot(size, own, at, MIN_TOP), home: all.find((b) => b.id === about), before: side.current });
    side.current = p.side;
    moveTo(el, p.x, p.y);
  }, drawn);
  return (
    <div ref={ref} className={styles.anchored} tabIndex={-1}>
      {box.kind === 'guild' ? <Guild quest={quest} party={party} /> : null}
      {box.kind === 'your-house' ? <YourHouse /> : null}
      {box.kind === 'workshop' ? (
        <div className={styles.place} role="group" aria-label={t('Workshop')} data-island-box="workshop">
          <b>{t('Workshop')}</b>
          <p>{t('Building on the island comes later.')}</p>
        </div>
      ) : null}
      {box.kind === 'empty-house' ? (
        <div className={styles.place} role="group" aria-label={t('Nobody lives in this house yet.')} data-island-box="empty-house">
          <p>{t('Nobody lives in this house yet.')}</p>
          <div className={styles.placeRow}>
            <button type="button" className={styles.main} onClick={() => openTerminal(false)}>
              {t('Awaken a companion')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
