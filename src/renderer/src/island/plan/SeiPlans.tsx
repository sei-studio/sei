/** The three plans with their stars, and below them what is left, extra credits and billing (T904). Data and actions: useSeiPlan. */
import React, { useCallback } from 'react';
import type { PlanTier } from '@shared/ipc';
import { FeedbackRewardCard } from '../../components/FeedbackRewardCard';
import { useT } from '../../lib/i18n';
import { TIER_ORDER, planBlurb, planDetails, planDisplayName, planHoursNote, topUpCreditsLine } from '../../lib/planCatalog';
import { useNewFacesOn } from '../../lib/seilink/newFaces';
import { useCreditsStore } from '../../lib/stores/useCreditsStore';
import { useSeiPlan } from '../../screens/CreditsScreen';
import { IslandIcon } from '../IslandIcon';
import cell1 from './art/cell-1.png?url&no-inline';
import cell3 from './art/cell-3.png?url&no-inline';
import free from './art/free.png?url&no-inline';
import freeOn from './art/free-on.png?url&no-inline';
import party from './art/party.png?url&no-inline';
import partyOn from './art/party-on.png?url&no-inline';
import quest from './art/quest.png?url&no-inline';
import questOn from './art/quest-on.png?url&no-inline';
import { CELLS, dayWords, fillsUpWords, leftWords, useUsageLeft } from './left';
import styles from './PlanPage.module.css';

const STAR: Record<PlanTier, readonly [string, string]> = { free: [free, freeOn], quest: [quest, questOn], party: [party, partyOn] };
/** The plan one step up from each. */
const NEXT: Record<PlanTier, PlanTier | null> = { free: 'quest', quest: 'party', party: null };

/** "3200 credits + 400 bonus" is 3,600; words that are not a count stay as they are. */
export function creditCount(line: string, locale: string): string {
  const m = /^(\d[\d,]*) credits(?: \+ (\d[\d,]*) bonus)?$/.exec(line.trim());
  const n = m ? [m[1], m[2] ?? '0'].reduce((s, x) => s + Number(x.replace(/,/g, '')), 0) : null;
  return n === null ? topUpCreditsLine(line) : n.toLocaleString(locale);
}

/** `onAbove` is told how high what stands over the plans is. */
export function SeiPlans({ locale, onAbove, children }: { locale: string; onAbove: (px: number) => void; children?: React.ReactNode }): React.ReactElement {
  const t = useT();
  const above = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const ro = new ResizeObserver(() => onAbove(el.offsetHeight));
      ro.observe(el);
      return () => ro.disconnect();
    },
    [onAbove],
  );
  const p = useSeiPlan();
  // What each plan says about new moving faces, only while they can be had (T905).
  const movingFaces = useNewFacesOn();
  const { cells, extra } = useUsageLeft();
  const resetsAt = useCreditsStore((s) => s.resets_at);
  const packages = useCreditsStore((s) => s.topUpPackages);
  const failed = p.subscriptionStatusRaw === 'past_due';
  // One yellow button on the page: update the card, or keep the plan, or the next plan up.
  const next = failed || p.cancelScheduled ? null : NEXT[p.plan];
  const ends = dayWords(p.endsAt), renews = dayWords(p.renewsAt);
  const bill = failed
    ? t('Payment did not go through')
    : p.cancelScheduled
      ? ends
        ? t('Ends on {date}', { date: ends })
        : t('Will not renew')
      : p.isSubscribed && renews
        ? t('Renews on {date}', { date: renews })
        : t('Billing');
  const after = !p.isSubscribed ? t('Receipts and card') : failed ? t('Your plan stays on for now') : p.cancelScheduled ? t('Then you are on Free') : t('Cancel anytime');
  const left = p.snapshotFailed ? t("Couldn't check your account.") : cells === null ? '\u00a0' : leftWords(cells, extra);

  const button = (tier: PlanTier, name: string): React.ReactElement => {
    if (tier === p.plan && !p.cancelScheduled) {
      return (
        <span className={styles.mine}>
          <IslandIcon name="check" />
          {t('Your plan')}
        </span>
      );
    }
    const resume = tier === p.plan, up = TIER_ORDER[tier] > TIER_ORDER[p.plan];
    // To Free is a cancellation, which billing takes care of.
    const act = (): void => (resume ? p.handleResume() : tier === 'free' ? void p.handleManage() : p.handlePlanSelect(tier));
    const words = resume ? t('Resume {name}', { name }) : !up ? t('Downgrade') : p.isSubscribed ? t('Upgrade to {name}', { name }) : t('Get {name}', { name });
    return (
      <button type="button" className={resume || tier === next ? styles.go : styles.quiet} disabled={tier === 'free' ? p.managing : p.checkoutActive} onClick={act}>
        {words}
      </button>
    );
  };

  return (
    <>
      <div ref={above} data-plan-above>
        {p.showReward ? (
          <div className={styles.extra}>
            <FeedbackRewardCard onDone={p.claimReward} />
          </div>
        ) : null}
        {/* Only when nothing answers any more: with extra credits left the player goes on. */}
        {p.showResetCallout ? (
          <p className={styles.wall} role="status" data-plan-wall>
            <b>{p.resetLine}</b>
            <span>{t('To keep playing before then, top up or pick a plan below.')}</span>
          </p>
        ) : null}
        {p.changeError ? (
          <p className={styles.error} role="alert">
            {p.changeError}
          </p>
        ) : null}
      </div>
      {p.planCards.map((card) => (
        <section key={card.tier} className={styles.plan} data-plan={card.tier} data-on={card.tier === p.plan || undefined} data-faces={movingFaces || undefined}>
          <img className={styles.px} src={STAR[card.tier][card.tier === p.plan ? 1 : 0]} alt="" draggable={false} />
          <div>
            <h2>{planDisplayName(card)}</h2>
            <p>{planBlurb(card)}</p>
            {planDetails(card.tier).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          {movingFaces ? (
            <div className={styles.faces}>
              <p>{t('Moving faces')}</p>
              <p>{card.tier === 'free' ? t('The ones that are already in Sei') : t('New ones for your own companions')}</p>
            </div>
          ) : null}
          <div className={styles.end}>
            <h2>
              {card.price} <span>{t('a month')}</span>
            </h2>
            {button(card.tier, card.name)}
          </div>
        </section>
      ))}
      <p className={styles.note}>{planHoursNote(movingFaces)}</p>
      <div className={styles.foot}>
        <div>
          <span>{left}</span>
          <span className={styles.gauge} role="img" aria-label={left} data-cells={cells ?? undefined}>
            {Array.from({ length: CELLS }, (_, i) => (
              <i key={i} data-full={(cells !== null && i < cells) || undefined} />
            ))}
          </span>
          <span>{fillsUpWords(resetsAt, Date.now())}</span>
        </div>
        <div>
          <span>{p.extraCount > 0 && !p.snapshotFailed ? t('{n} extra credits', { n: p.extraLeft }) : t('Extra credits')}</span>
          <span className={styles.packs}>
            {packages.map((k, i) => {
              const n = creditCount(k.credits, locale);
              return (
                <button key={k.kind} type="button" className={styles.quiet} disabled={p.checkoutActive} onClick={() => p.buy(k.kind)} aria-label={t('Buy {n} credits for {price}', { n, price: k.price })} data-pack={k.kind}>
                  <img className={styles.px} src={i ? cell3 : cell1} alt="" draggable={false} />
                  <span>
                    {n}
                    <br />
                    <span className={styles.dim}>{k.price}</span>
                  </span>
                </button>
              );
            })}
          </span>
          <span>{t('They never expire')}</span>
        </div>
        <div>
          <span>{bill}</span>
          <span>
            <button type="button" className={failed ? styles.go : styles.quiet} disabled={p.managing} onClick={() => void p.handleManage()} data-plan-billing>
              {p.managing ? t('Opening…') : failed ? t('Update card') : t('Manage billing')}
            </button>
          </span>
          <span role={p.manageError ? 'alert' : undefined}>{p.manageError ?? after}</span>
        </div>
      </div>
      <div className={styles.more}>
        {children}
        {p.showFeedback ? (
          <button type="button" className={styles.quiet} onClick={p.openFeedback}>
            {t('Submit feedback')}
          </button>
        ) : null}
      </div>
      {p.dialogs}
    </>
  );
}
