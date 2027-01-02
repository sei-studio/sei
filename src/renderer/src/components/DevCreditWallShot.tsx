/**
 * DevCreditWallShot — dev-only screenshot harness for the credit wall
 * surfaces (260926), NOT part of the app UI. Mounted by DevDashShot for
 * `?dashshot=creditwall`, with `&part=`:
 *
 *     modal    the usage-limit popup (HardStopModal), depleted
 *     credits  the Credits screen at the wall, with the reset callout
 *     draw     the Draw! paused card on the credit wall
 *     banner   the "Your free play is back" strip (with &plan=quest|party,
 *              the subscriber "Your allowance is back" one)
 *     topup    the Credits screen with the extra-credit packages open
 *     gameerror  the popup of a game launch the wall refused
 *
 * `&plan=quest|party` seeds a subscriber, `&under=1` an account with
 * allowance left (both answered by the creditsGet stub too). `&period=1` is
 * an account on daily windows (free since 261227), `&period=3` a 3-day one.
 * `&gpt=active` (261103) makes the ChatGPT plan the provider in use, which
 * hides the modal's "Use your ChatGPT plan" option. Clicks land on `window.__seiDevTrack`.
 * `&theme=light|dark` picks the theme (default: the dev page's own).
 *
 * Add `&lang=zh` for the Chinese copy. window.sei is stubbed by
 * devHarnessStubs.ts (creditsGet answers a free plan at the wall, reset 3
 * days out). Deliberately no real IPC.
 */
import React from 'react';
import type { DrawGameState } from '@shared/drawIpc';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useDrawStore } from '../lib/stores/useDrawStore';
import { useDataStore } from '../lib/stores/useDataStore';
import { useLangStore } from '../lib/i18n';
import { useUiStore } from '../lib/stores/useUiStore';
import { applyTheme } from '../lib/theme';
import { HardStopModal } from './HardStopModal';
import { GameErrorModal } from './GameErrorModal';
import { Banner } from './Banner';
import { PlaytimeScreen } from '../screens/PlaytimeScreen';
import { DrawScreen } from './draw/DrawScreen';
import { useT } from '../lib/i18n';
import { isUiLanguage } from '@shared/uiLanguage';

const CHAR = 'creditwall-char';
const PERIOD = Number(new URLSearchParams(window.location.search).get('period')) || null;
const RESETS_AT = new Date(Date.now() + (PERIOD === 1 ? 20 * 3_600_000 : 3 * 86_400_000)).toISOString();

function seed(): void {
  const params = new URLSearchParams(window.location.search);
  const shotLang = params.get('lang');
  if (isUiLanguage(shotLang)) useLangStore.getState().setLang(shotLang);
  const theme = params.get('theme');
  if (theme === 'light' || theme === 'dark') applyTheme(theme === 'light' ? 'ice' : 'midnight');
  if (params.get('gpt') === 'active') useUiStore.setState({ llmProvider: 'chatgpt' });
  const planParam = params.get('plan');
  const under = params.has('under');
  useCreditsStore.setState({
    plan: planParam === 'quest' || planParam === 'party' ? planParam : 'free',
    usage_pct: under ? 40 : 100,
    over_limit: !under,
    resets_at: RESETS_AT,
    period_days: PERIOD,
    ai_backend_kind: 'cloud-proxy',
    initialized: true,
    snapshotFailed: false,
    hardStopActive: params.get('part') === 'modal',
    hardStopReason: 'depleted',
    // The plan screen opens the packages on arrival (the hard-stop Top up path).
    topUpRequested: params.get('part') === 'topup',
  });
  useDataStore.setState((s) => ({
    characters: [
      ...s.characters,
      { id: CHAR, name: 'Sui', portrait_image: './img/onboard/sui-stand.png' } as unknown as (typeof s.characters)[number],
    ],
  }));
  const game: DrawGameState = {
    gameId: 'g1',
    characterId: CHAR,
    phase: 'drawing',
    rounds: 3,
    round: 2,
    drawer: 'ai',
    turnKey: 'k1',
    word: null,
    wordChoices: [],
    turnEndsAt: Date.now() + 40_000,
    paused: true,
    pausedRemainingMs: 42_000,
    pausedReason: 'depleted',
    strokes: [],
    clearSeq: 0,
    chat: [],
    scores: { player: 1, ai: 1 },
    gallery: [],
    playerName: 'You',
    aiName: 'Sui',
  };
  useDrawStore.setState((s) => ({ games: { ...s.games, [CHAR]: game } }));
}

seed();

function BannerPart(): React.ReactElement {
  const t = useT();
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <Banner
        kind="info"
        message={
          useCreditsStore.getState().plan === 'free'
            ? t('Your free play is back. Your companions are ready when you are.')
            : t('Your allowance is back. Your companions are ready when you are.')
        }
        onDismiss={() => {}}
      />
    </div>
  );
}

export function DevCreditWallShot(): React.ReactElement {
  const part = new URLSearchParams(window.location.search).get('part') ?? 'modal';
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--window)', overflow: 'auto' }}>
      {part === 'banner' ? <BannerPart /> : null}
      {part === 'credits' || part === 'modal' || part === 'topup' ? <PlaytimeScreen /> : null}
      {part === 'gameerror' ? (
        <GameErrorModal game="dontstarve" characterId={CHAR} error="CLOUD_CREDITS_DEPLETED" message="CLOUD_CREDITS_DEPLETED" />
      ) : null}
      {part === 'draw' ? <DrawScreen characterId={CHAR} /> : null}
      <HardStopModal />
    </div>
  );
}
