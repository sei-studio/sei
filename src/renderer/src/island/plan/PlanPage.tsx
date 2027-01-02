/**
 * The plan page of the island (T904): what answers for the companions, in three tabs, with the player in an arch beside them. It is the
 * Playtime page with another face: everything it knows and does comes from usePlaytime and useSeiPlan (screens/).
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { ChatgptPlanSettings, chatgptPlanDisclosure } from '../../components/ChatgptPlanSettings';
import { InfoTip } from '../../components/InfoTip';
import { ChatgptTab } from '../../components/playtime/ChatgptTab';
import { CloudVoiceAdvanced } from '../../components/playtime/CloudVoiceAdvanced';
import { MyKeysTab, useOwnKeySpend } from '../../components/playtime/MyKeysTab';
import { useT, uiLocale } from '../../lib/i18n';
import { PLAYTIME_TABS } from '../../lib/playtimeTabs';
import { useUsageStore } from '../../lib/stores/useUsageStore';
import { TAB_LABELS, usePlaytime } from '../../screens/PlaytimeScreen';
import { IslandIcon } from '../IslandIcon';
import { PageBar } from '../PageBar';
import page from '../page.module.css';
import { useSize } from '../useSize';
import chat from './art/chat.png?url&no-inline';
import chatOn from './art/chat-on.png?url&no-inline';
import key from './art/key.png?url&no-inline';
import keyOn from './art/key-on.png?url&no-inline';
import quest from './art/quest.png?url&no-inline';
import { LOW, useUsageLeft } from './left';
import styles from './PlanPage.module.css';
import { SeiPlans } from './SeiPlans';
import { YouInArch } from './YouInArch';

/**
 * How big things are: the stars and the figure grow in whole steps, so that their dots stay square. The figure goes when there is no room
 * for it, and a page too low for everything starts with what is left. `above`: how much of the height something over the plans takes.
 */
export function fit(w: number, h: number, above = 0): { star: number; dot: number; you: number; tight: boolean } {
  const dot = Math.max(3, Math.ceil((h - 2) / 279)), you = Math.min(160 * dot, w - 960);
  return { star: Math.max(3, Math.min(6, Math.floor((h - above - 242) / 198))), dot, you: you < 352 ? 0 : you, tight: h - above < 796 };
}

/** One thing in its glass: what is in use, or could be. */
function Case({ art, on, title, lines, children }: { art: string; on: boolean; title: string; lines: React.ReactNode[]; children: React.ReactNode }): React.ReactElement {
  return (
    <section className={styles.plan} data-on={on || undefined}>
      <img className={styles.px} src={art} alt="" draggable={false} />
      <div>
        <h2>{title}</h2>
        {lines.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>
      <div className={styles.end}>{children}</div>
    </section>
  );
}

function InUse(): React.ReactElement {
  return (
    <span className={styles.mine}>
      <IslandIcon name="check" />
      {useT()('In use')}
    </span>
  );
}

export function PlanPage(): React.ReactElement {
  const t = useT();
  const p = usePlaytime();
  const own = p.activeHere;
  const { plan, cells, extra } = useUsageLeft();
  const { week, month } = useOwnKeySpend();
  const replies = useUsageStore((s) => s.summary?.chatgptRepliesWeek ?? 0);
  const [ref, size] = useSize();
  const [above, setAbove] = useState(0);
  const { star, dot, you, tight } = fit(size.w, size.h, own && p.tab === 'sei' ? above : 0);
  const right = useRef<HTMLDivElement | null>(null);
  // Braces: scrollTo answers a promise in newer Chromium, which is no cleanup.
  useLayoutEffect(() => {
    right.current?.scrollTo?.(0, 0);
  }, [p.tab]);

  const cfg = p.ready ? p.cfg : null;
  const spent = (s: typeof week, words: string): string => `${s.value}${s.sub ? ` ${s.sub}` : ''} ${words}`;
  return (
    <div className={page.page} data-plan-page={p.tab ?? ''} data-tight={tight || undefined}>
      <PageBar title={t('Playtime')}>
        <span className={styles.by}>{t('Powered by')}</span>
        <div className={styles.tabs} role="tablist" aria-label={t('Playtime')}>
          {PLAYTIME_TABS.map((id) => (
            <button key={id} type="button" role="tab" aria-selected={p.tab === id} data-testid={`playtime-tab-${id}`} onClick={() => p.pickTab(id)}>
              {t(TAB_LABELS[id])}
            </button>
          ))}
        </div>
      </PageBar>
      <div ref={ref} className={`${page.under} ${styles.room}`} style={{ '--star': star, '--dot': dot, '--you': `${you}px` } as React.CSSProperties}>
        {you ? <YouInArch plan={own && p.tab === 'sei' ? plan : 'free'} cells={extra ? LOW : cells} /> : null}
        <div ref={right} className={styles.right} role="tabpanel">
          {p.error ? (
            <p className={styles.error} role="alert">
              {p.error}
            </p>
          ) : null}
          {!cfg ? null : p.tab === 'sei' ? (
            own ? (
              <SeiPlans locale={uiLocale()} onAbove={setAbove}>
                <CloudVoiceAdvanced cfg={cfg} persist={p.persist} />
              </SeiPlans>
            ) : (
              <Case art={quest} on={false} title="Sei" lines={[t('Sei runs the brain and the voices. No keys needed.')]}>
                {p.signedIn && p.plan !== 'free' ? (
                  <button type="button" className={styles.quiet} onClick={p.manage}>
                    {t('Manage billing')}
                  </button>
                ) : null}
                <button type="button" className={styles.go} onClick={() => p.askSwitch('sei')}>
                  {t('Switch to Sei')}
                </button>
              </Case>
            )
          ) : p.tab === 'chatgpt' ? (
            own ? (
              <>
                <Case
                  art={chatOn}
                  on
                  title={t('ChatGPT plan')}
                  lines={[`${t('{n, plural, one {# reply} other {# replies}}', { n: replies })} ${t('this week')}`, t('Counts towards your ChatGPT limits')]}
                >
                  <InUse />
                </Case>
                <ChatgptTab rows active cfg={cfg} persist={p.persist} signedIn={p.signedIn} onUsePlan={() => p.askSwitch('chatgpt')} />
              </>
            ) : (
              <Case
                art={chat}
                on={false}
                title={t('ChatGPT plan')}
                lines={[
                  t('Use your ChatGPT Plus or Pro plan in Sei.'),
                  t('No API key needed'),
                  <>
                    {t('Counts towards your ChatGPT limits')} <InfoTip label={t('About the ChatGPT plan')} text={chatgptPlanDisclosure(t)} />
                  </>,
                ]}
              >
                <ChatgptPlanSettings active={false} compact onUsePlan={() => p.askSwitch('chatgpt')} />
              </Case>
            )
          ) : p.tab === 'mykeys' ? (
            <>
              <Case
                art={own ? keyOn : key}
                on={own}
                title={t('Your own API key')}
                lines={own ? [spent(week, t('this week')), spent(month, t('this month')), t('You pay the provider, not Sei')] : [t('Use your own API key or a model on your computer.'), t('You pay the provider, not Sei')]}
              >
                {own ? (
                  <InUse />
                ) : p.setup ? null : (
                  <button type="button" className={styles.go} onClick={p.askOwnKey}>
                    {t('Switch to API key')}
                  </button>
                )}
              </Case>
              {own || p.setup ? <MyKeysTab rows active={own} cfg={cfg} persist={p.persist} signedIn={p.signedIn} onSwitch={p.askOwnKey} setup={p.setup} /> : null}
            </>
          ) : null}
        </div>
      </div>
      {p.dialogs}
    </div>
  );
}
