/**
 * The player's own card (T904): their picture or their pixel look, their name, since when they are here and with whom. The account, the plan
 * and everything else stay in the settings. The title they wear stands under the name, and the others they won can be put on here.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { PortraitImagePicker } from '../../components/PortraitImagePicker';
import { uiLocale, useT } from '../../lib/i18n';
import { sei } from '../../lib/ipcClient';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { Face } from '../Face';
import { readLook } from '../figure/look';
import { IslandIcon } from '../IslandIcon';
import { START } from '../look/maker';
import { Figure } from '../look/Figure';
import { byJoining } from '../people';
import { PixelFace } from '../PlayerFace';
import { TitleMark } from '../quests/mark';
import { titlesWon } from '../quests/model';
import { useQuestBook, wearTitle } from '../quests/useQuests';
import { openLook, openPage, openQuests } from '../townActions';
import portal from './art/portal.png';
import { titleName } from './titles';
import { trackPart } from './track';
import { actOnAccount, pictureChanged, useIslandAccount } from './useIslandAccount';
import island from '../Island.module.css';
import styles from './Hud.module.css';

const day = (at: number): string => new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(at));

/** The name, and the field it becomes. */
function Name({ name }: { name: string }): React.ReactElement {
  const t = useT();
  const setName = useIslandStore((s) => s.setName);
  const [draft, setDraft] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const done = (keep: boolean): void => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (!keep || !next || next === name) return;
    void setName(next);
    trackPart('card', 'used', { what: 'name' });
  };
  const back = (): void => void requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  if (draft === null) {
    return (
      <>
        <h2 className={styles.mine}>{name}</h2>
        <button ref={button} type="button" className={styles.edit} onClick={() => setDraft(name)} aria-label={t('Change your name')} data-card-name>
          <IslandIcon name="edit" />
        </button>
      </>
    );
  }
  return (
    <input
      className={styles.nameField}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
        e.preventDefault();
        done(e.key === 'Enter');
        back();
      }}
      aria-label={t('Your name')}
      maxLength={60}
      spellCheck={false}
      autoComplete="off"
      autoFocus
      data-saves-itself
    />
  );
}

export function Card({ name, party }: { name: string; party: readonly Character[] }): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const setBox = useIslandStore((s) => s.setBox);
  const saved = useIslandStore((s) => s.look);
  const look = useMemo(() => readLook(saved) ?? START, [saved]);
  const { view, picture } = useIslandAccount();
  /** Until the account has answered; also what holds when it cannot be asked. */
  const [side, setSide] = useState<'picture' | 'pixel' | null>(null);
  const shown = side ?? view?.book.card.show.is ?? 'picture';
  const worn = view?.book.worn.is;
  const quests = useQuestBook().view;
  // The one they wear and the newest of the others; all of them are on their own page.
  const won = quests ? titlesWon(quests).sort((a, b) => Number(b.id === worn) - Number(a.id === worn)).slice(0, 4) : [];
  const since = view?.book.card.since ?? 0;
  const days = view?.days ?? 0;
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  const show = (what: 'picture' | 'pixel'): void => {
    if (what === shown) return;
    setSide(what);
    void actOnAccount({ do: 'show', show: what });
    trackPart('card', 'used', { what });
  };
  return (
    <div ref={ref} className={`${styles.panel} ${styles.card}`} role="group" aria-label={t('Your card')} tabIndex={-1} data-island-box="card">
      <div className={styles.picture} data-side={shown} style={shown === 'pixel' ? { backgroundImage: `url(${portal})` } : undefined}>
        {shown === 'pixel' ? (
          <Figure look={look} className={styles.whole} />
        ) : (
          <PortraitImagePicker
            value={picture}
            onChange={(ref) => {
              pictureChanged(ref);
              trackPart('card', 'used', { what: ref ? 'new_picture' : 'no_picture' });
            }}
            applyOverride={(a) => sei.userApplyProfilePicture(a)}
            removeOverride={() => sei.userRemoveProfilePicture()}
          >
            {({ pick, remove, busy, error }) => (
              <>
                {picture ? <img src={picture} alt={t('Your picture')} draggable={false} /> : <IslandIcon name="person" />}
                {error ? (
                  <p role="alert" className={styles.pictureError}>
                    {error}
                  </p>
                ) : null}
                <div className={styles.pictureTools}>
                  <button type="button" onClick={pick} disabled={busy} data-card-picture>
                    {busy ? t('Working…') : picture ? t('Change') : t('Add a picture')}
                  </button>
                  {picture ? (
                    <button type="button" onClick={remove} disabled={busy}>
                      {t('Remove')}
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </PortraitImagePicker>
        )}
        <div className={styles.sides} role="radiogroup" aria-label={t('Picture or pixel look')} onKeyDown={onArrows}>
          {(['picture', 'pixel'] as const).map((what) => (
            <button key={what} type="button" role="radio" aria-checked={shown === what} tabIndex={shown === what ? 0 : -1} onClick={() => show(what)} data-card-side={what}>
              {what === 'pixel' ? <PixelFace className={styles.sideFace} /> : picture ? <img className={styles.sideFace} src={picture} alt="" draggable={false} /> : null}
              <span>{what === 'pixel' ? t('Pixel look') : t('Picture')}</span>
            </button>
          ))}
        </div>
      </div>
      <div className={styles.about}>
        <div className={styles.head}>
          <Name name={name} />
          <button type="button" className={styles.close} onClick={() => setBox(null)} aria-label={t('Close')}>
            <IslandIcon name="close" />
          </button>
        </div>
        {worn && titleName(worn) ? (
          <div className={styles.worn}>
            <TitleMark title={worn} />
          </div>
        ) : null}
        {since || days ? (
          <ul className={styles.facts}>
            {since ? (
              <li>
                <IslandIcon name="clock" />
                {t('Here since {date}', { date: day(since) })}
              </li>
            ) : null}
            {days ? (
              <li>
                <IslandIcon name="day" />
                {days === 1 ? t('1 day visited') : t('{n} days visited', { n: days })}
              </li>
            ) : null}
          </ul>
        ) : null}
        {party.length ? (
          <>
            <h3>{t('Companions')}</h3>
            <div className={styles.faces}>
              {byJoining(party).map((c) => (
                <button key={c.id} type="button" className={styles.face} onClick={() => openPage(c.id)} aria-label={t("Open {name}'s profile", { name: c.name })} title={c.name}>
                  <Face who={c} />
                </button>
              ))}
            </div>
          </>
        ) : null}
        {quests ? (
          <>
            <h3>{t('Titles')}</h3>
            {won.length ? (
              <div className={styles.titles}>
                {won.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    aria-pressed={x.id === worn}
                    onClick={() => {
                      trackPart('card', 'used', { what: 'title' });
                      void wearTitle(x.id === worn ? null : x.id);
                    }}
                    data-card-title={x.id}
                  >
                    <TitleMark title={x.id} />
                  </button>
                ))}
              </div>
            ) : null}
            <button type="button" className={`${island.quiet} ${styles.allTitles}`} onClick={() => openQuests('titles')} data-card-titles>
              {t('All titles')}
            </button>
          </>
        ) : null}
        <button type="button" className={`${island.main} ${styles.go} ${styles.look}`} onClick={openLook} data-card-look>
          <IslandIcon name="clothes" />
          <span>{t('Change look')}</span>
        </button>
      </div>
    </div>
  );
}

/** The arrow keys pick the other side, as in every group of its kind. */
function onArrows(e: React.KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const other = [...e.currentTarget.querySelectorAll('button')].find((b) => b !== document.activeElement);
  other?.focus();
  other?.click();
}
