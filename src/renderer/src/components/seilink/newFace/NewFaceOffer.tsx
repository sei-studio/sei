/**
 * A new moving face for her, on WorldLink's move-in page (270102, T905).
 *
 * Shown only for an own companion without one. A subscriber can have it made
 * here, with its price in usage in front of the button; anyone else sees what
 * it looks like (Lyra's, drawn from her real face set) and the way to the
 * plans. She can move in either way, and the face comes by itself when it is
 * done. While new faces are switched off it only says she comes as a still
 * picture, and new faces are not mentioned (product call 270102). The proxy
 * decides everything (shared/newFace.ts).
 */
import React, { useEffect, useRef, useState } from 'react';
import type { AnimaStatus } from '@shared/anima';
import type { NewFaceAnswer, NewFaceInfo } from '@shared/newFace';
import { SEILINK_NEW_FACE_EVENT, type NewFaceState } from '@shared/seilinkTelemetry';
import { sei } from '../../../lib/ipcClient';
import { uiLocale, useT } from '../../../lib/i18n';
import { Button } from '../../Button';
import { fillsUpWords } from '../../../island/plan/left';
import faces from './lyra-faces.webp?url';
import styles from './NewFaceOffer.module.css';

/** What the page says first; null = nothing to say about her face. */
export function firstState(info: NewFaceInfo): NewFaceState | null {
  const { offer, look } = info;
  if (look === 'making') return 'making';
  if (look === 'refused') return offer.on ? 'refused' : null;
  if (look !== 'none') return null;
  if (!offer.on) return offer.monthUsedUp ? 'used_up' : 'off';
  if (!offer.subscribed) return 'plans';
  if (!offer.mayOrder) return 'limit';
  return offer.enough ? 'offer' : 'empty';
}

const AFTER: Record<Exclude<NewFaceAnswer, 'price_changed'>, NewFaceState> = {
  making: 'making',
  has: 'making',
  refused: 'refused',
  not_subscribed: 'plans',
  usage_empty: 'empty',
  limit_person: 'limit',
  limit_service: 'used_up',
  off: 'off',
  try_later: 'later',
  network: 'retry',
  error: 'retry',
};

/** How a face that was being made is doing; null = no news. */
export function stateFromStatus(s: AnimaStatus): NewFaceState | null {
  switch (s.stage) {
    case 'ready':
      return 'ready';
    case 'unavailable':
      // Only the cloud's word that there is no face in the picture. Anything else (signed out, a read error) may
      // pass while the face is being made, and it is paid for.
      return s.noFace ? 'refused' : 'late';
    case 'failed':
      // Only a bake that failed gave the usage back. Anything else went wrong on the way here, and she gets it later.
      return s.failure === 'bake_failed' ? 'failed' : 'late';
    default:
      return null;
  }
}

export interface NewFaceViewProps {
  name: string;
  state: NewFaceState;
  usesPct: number;
  resetsAt: string | null;
  nextAt: string | null;
  busy: boolean;
  /** They ordered it on this page: say what it took. */
  ordered: boolean;
  onMake: () => void;
  onPlans: () => void;
}

export function NewFaceView({ name, state, usesPct, resetsAt, nextAt, busy, ordered, onMake, onPlans }: NewFaceViewProps): React.ReactElement {
  const t = useT();
  const day = (iso: string): string => new Intl.DateTimeFormat(uiLocale(), { weekday: 'long' }).format(new Date(iso));
  const sells = state === 'offer' || state === 'plans' || state === 'empty';
  const title =
    state === 'making' ? t("Making {name}'s moving face", { name })
    : state === 'ready' ? t("{name}'s moving face is ready", { name })
    : sells ? t('A moving face for {name}', { name })
    : null;
  const line: Record<NewFaceState, string | null> = {
    offer: t('Blinks, talks and smiles like Lyra here.'),
    plans: t('Blinks, talks and smiles like Lyra here. New ones come with Quest and Party.'),
    empty: t('Uses about {n}% of your 3 days, and you have less than that left.', { n: usesPct }),
    making: t('This takes a few minutes. You can press Move in now, and {name} arrives when it is done.', { name }),
    ready: null,
    refused: ordered
      ? t("This picture can't get a moving face, so it took none of your usage. One that faces the front works best.")
      : t("This picture can't get a moving face. One that faces the front works best."),
    failed: t('The moving face did not work out. It took none of your usage.'),
    retry: t('Could not ask for the moving face. Check your connection and try again.'),
    later: t('The moving face cannot be made right now. It took none of your usage. Try again in a few minutes.'),
    late: t('The moving face is taking longer than usual. It comes by itself when it is done.'),
    limit: nextAt ? t('You have had a lot of new moving faces this week. The next one can be made on {day}.', { day: day(nextAt) }) : t('You have had a lot of new moving faces this week.'),
    used_up: t('{name} moves in with a still picture. New moving faces are back next month.', { name }),
    off: t('{name} moves in with a still picture.', { name }),
  };
  const fills = state === 'empty' ? fillsUpWords(resetsAt, Date.now()) : null;
  const again = state === 'failed' || state === 'retry' || state === 'later';
  if (!title && !again) {
    return (
      <p className={styles.plain} role="status" data-new-face={state}>
        {line[state]}
      </p>
    );
  }
  return (
    <section className={styles.box} data-new-face={state} role="status">
      {sells ? <span className={styles.sample} style={{ backgroundImage: `url(${faces})` }} role="img" aria-label={t("Lyra's moving face")} /> : null}
      <div className={styles.words}>
        {title ? <h3>{title}</h3> : null}
        {line[state] ? <p>{line[state]}</p> : null}
        {fills ? <p>{fills}</p> : null}
        {state === 'offer' || again ? (
          <div className={styles.act}>
            <Button kind="secondary" size="md" disabled={busy} onClick={onMake}>
              {again ? t('Try again') : t('Make the face')}
            </Button>
            <span>{t('Uses about {n}% of your 3 days', { n: usesPct })}</span>
          </div>
        ) : state === 'plans' ? (
          <div className={styles.act}>
            <Button kind="secondary" size="md" onClick={onPlans}>
              {t('See the plans')}
            </Button>
            <span>{t('Uses about {n}% of 3 days on Quest', { n: usesPct })}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function NewFaceOffer({ characterId, name, onPlans }: { characterId: string; name: string; onPlans: () => void }): React.ReactElement | null {
  const [info, setInfo] = useState<NewFaceInfo | null>(null);
  const [state, setState] = useState<NewFaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [ordered, setOrdered] = useState(false);
  const shown = useRef(new Set<NewFaceState>());

  const ask = async (): Promise<void> => {
    const next = (await sei.seilinkNewFace?.(characterId).catch(() => null)) ?? null;
    setInfo(next);
    setState(next && firstState(next));
  };
  useEffect(() => {
    void ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [characterId]);

  // News only while one is being made: another look of hers can come and go before that.
  useEffect(() => {
    if (state !== 'making' && state !== 'late') return undefined;
    const hear = (s: AnimaStatus | null | undefined): void => {
      const next = s?.characterId === characterId ? stateFromStatus(s) : null;
      if (next) setState(next);
    };
    const off = sei.onSeilinkAnima?.(hear);
    // It can be over before this listens.
    if (state === 'making') void sei.seilinkAnimaStatus?.(characterId).then(hear, () => {});
    return off;
  }, [state, characterId]);

  const track = (action: 'shown' | 'upgrade', at: NewFaceState): void => {
    try {
      sei.track(SEILINK_NEW_FACE_EVENT, { character_id: characterId, action, state: at, subscribed: info?.offer.subscribed === true, uses_pct: info?.offer.usesPct ?? 0 });
    } catch {
      /* analytics must never disrupt the sheet */
    }
  };
  useEffect(() => {
    if (!state || shown.current.has(state)) return;
    shown.current.add(state);
    track('shown', state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const make = async (): Promise<void> => {
    if (busy || !info) return;
    setBusy(true);
    const answer = (await sei.seilinkNewFaceOrder?.(characterId, info.offer.priceUnits).catch(() => null)) ?? 'error';
    // Another price than the one on screen: show it and let them press again.
    if (answer === 'price_changed') await ask();
    else {
      setOrdered(true);
      setState(AFTER[answer]);
    }
    setBusy(false);
  };

  if (!info || !state) return null;
  const { usesPct, resetsAt, nextAt } = info.offer;
  return (
    <NewFaceView
      name={name} state={state} usesPct={usesPct} resetsAt={resetsAt} nextAt={nextAt} busy={busy} ordered={ordered}
      onMake={() => void make()}
      onPlans={() => {
        track('upgrade', state);
        onPlans();
      }}
    />
  );
}
