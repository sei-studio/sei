/**
 * Before a call (T904): with whom, and whether they see the screen. Call then goes the way the chat header goes: openCall, or openShare with
 * its picker, permissions and limits. A press on somebody's face calls nobody.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { useT } from '../../lib/i18n';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { useUiStore } from '../../lib/stores/useUiStore';
import { visionBlocked, visionGateReason } from '../../lib/visionGate';
import { Face } from '../Face';
import type { Look } from '../figure/look';
import { readLook } from '../figure/look';
import { IslandIcon } from '../IslandIcon';
import { focusLost } from '../keys';
import { byJoining, OWN_FIGURES, PLAYER_FIGURE } from '../people';
import { openCall, openShare } from '../townActions';
import { FirstHelp } from './FirstHelp';
import { trackPart } from './track';
import { drawWatch, H, W } from './watchPicture';
import island from '../Island.module.css';
import styles from './Hud.module.css';

export interface CallPanelProps {
  party: readonly Character[];
  characterId: string;
  /** What the companions wear. */
  looks: ReadonlyMap<string, Look>;
}

function Watch({ who, looks }: { who: Character; looks: ReadonlyMap<string, Look> }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const saved = useIslandStore((s) => s.look);
  const you = useMemo(() => readLook(saved) ?? PLAYER_FIGURE, [saved]);
  const she = OWN_FIGURES[who.id] ?? looks.get(who.id) ?? null;
  useLayoutEffect(() => (ref.current ? drawWatch(ref.current, you, she) : undefined), [you, she]);
  return <canvas ref={ref} className={styles.watch} width={W} height={H} aria-hidden="true" />;
}

export function CallPanel({ party, characterId, looks }: CallPanelProps): React.ReactElement | null {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const setBox = useIslandStore((s) => s.setBox);
  const llmVision = useUiStore((s) => s.llmVision);
  const llmModel = useUiStore((s) => s.llmModel);
  const [wanted, setWanted] = useState(false);
  const who = party.find((c) => c.id === characterId);
  const blind = visionBlocked(llmVision);
  const seen = wanted && !blind;
  const gone = !who;
  useEffect(() => {
    trackPart('call', 'opened');
    if (!ref.current?.contains(document.activeElement) && (focusLost() || document.activeElement?.closest('[data-key]'))) ref.current?.focus({ preventScroll: true });
  }, []);
  // Removed on another device meanwhile.
  useEffect(() => {
    if (gone) setBox(null);
  }, [gone, setBox]);
  if (!who) return null;
  const name = who.name;
  return (
    <div ref={ref} className={`${styles.panel} ${styles.call}`} role="group" aria-label={t('Call {name}', { name })} tabIndex={-1} data-island-box="call">
      <div className={styles.head}>
        <h2>{t('Call {name}', { name })}</h2>
        <button type="button" className={styles.close} onClick={() => setBox(null)} aria-label={t('Close')}>
          <IslandIcon name="close" />
        </button>
      </div>
      {party.length > 1 ? (
        <div className={styles.faces} role="group" aria-label={t('Party')}>
          {byJoining(party).map((c) => (
            <button key={c.id} type="button" className={styles.face} aria-pressed={c.id === who.id} aria-label={c.name} title={c.name} data-call-with={c.id} onClick={() => setBox({ kind: 'call', characterId: c.id })}>
              <Face who={c} />
            </button>
          ))}
        </div>
      ) : null}
      <div className={styles.seat}>
        <Watch who={who} looks={looks} />
        <button
          type="button"
          role="switch"
          className={styles.switch}
          aria-checked={seen}
          aria-label={`${t('Backseat')}, ${t('{name} sees my screen', { name })}`}
          aria-describedby={blind ? 'island-call-blind' : undefined}
          disabled={blind}
          onClick={() => {
            setWanted(!wanted);
            trackPart('call', 'used', { what: 'switch', on: !wanted });
          }}
          data-call-backseat
        >
          <span>
            <b>{t('Backseat')}</b>
            <small>{t('{name} sees my screen', { name })}</small>
          </span>
          <i />
        </button>
      </div>
      {blind ? (
        <p id="island-call-blind" className={styles.note}>
          {visionGateReason(t, 'backseat', llmModel)}
        </p>
      ) : (
        <FirstHelp id="backseat">{t('Your companion watches what you play. You choose the window first.')}</FirstHelp>
      )}
      <button
        type="button"
        className={`${island.main} ${styles.go}`}
        onClick={() => {
          trackPart('call', 'used', { what: 'call', backseat: seen });
          if (seen) openShare(who.id);
          else openCall(who.id);
        }}
        data-island-call
      >
        <IslandIcon name="call" />
        <span>{t('Call')}</span>
      </button>
    </div>
  );
}
