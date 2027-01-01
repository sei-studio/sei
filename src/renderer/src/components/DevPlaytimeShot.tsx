/**
 * DevPlaytimeShot — dev-only screenshot harness for the Playtime page
 * (261110), NOT part of the app UI. Mounted by DevDashShot for
 * `?dashshot=playtime`, with:
 *
 *     &setup=cloud|chatgpt|mykeys       the setup in use (default cloud)
 *     &tab=sei|chatgpt|mykeys           open a tab other than the setup's
 *     &gpt=connected|none|limited       the ChatGPT sign-in
 *     &voice=sei|device|elevenlabs|fish the voice choice; &engine=kokoro
 *     &key=1                            an ElevenLabs key is saved
 *     &fishkey=1                        a Fish Audio key is saved
 *     &cloudvoice=fish                  Fish picked in Sei > Voice > Advanced
 *     &nokey=1                          no provider key saved (T822: the switch
 *                                       to API key opens the key setup)
 *     &refuse=1                         the provider refuses every key
 *     &alert=1                          the monthly spend alert is on
 *     &part=settings                    the Settings screen instead
 *     &banner=1                         the spend alert line above the page
 *     &signedout=1                      no Sei account
 *     &lang=zh                          the Chinese copy
 *     &home=island                      the island's plan page instead (270102)
 *     &face=plan                        new moving faces can be had (T905)
 *
 * window.sei is stubbed by devHarnessStubs.ts. Deliberately no real IPC.
 */
import React, { Suspense, lazy, useEffect } from 'react';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useChatgptStore } from '../lib/stores/useChatgptStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { useLangStore } from '../lib/i18n';
import { isUiLanguage } from '@shared/uiLanguage';
import { PlaytimeScreen } from '../screens/PlaytimeScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { SpendAlertBanner } from './playtime/SpendAlertBanner';
import { MacosWindow } from './MacosWindow';
import { IconRail } from './IconRail';

const params = new URLSearchParams(window.location.search);

function seed(): void {
  const shotLang = params.get('lang');
  if (isUiLanguage(shotLang)) useLangStore.getState().setLang(shotLang);
  const setup = params.get('setup');
  useCreditsStore.setState({
    plan: params.get('plan') === 'quest' || params.get('plan') === 'party' ? (params.get('plan') as 'quest' | 'party') : 'free',
    usage_pct: 35,
    over_limit: false,
    resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    ai_backend_kind: setup === 'chatgpt' || setup === 'mykeys' ? 'local' : 'cloud-proxy',
    initialized: true,
    snapshotFailed: false,
  });
  if (!params.has('signedout')) {
    useAuthStore.getState()._setState({
      kind: 'signed_in',
      user: { id: 'dev-user', email: 'robin@example.com', emailVerified: true, createdAt: '2026-01-01T00:00:00Z' },
    });
  }
  const tab = params.get('tab');
  useUiStore.setState({
    view:
      tab === 'sei' || tab === 'chatgpt' || tab === 'mykeys' ? { kind: 'credits', tab } : { kind: 'credits' },
  });
}

// DevDashShot imports every harness eagerly: seed only for our own mode.
if (params.get('dashshot') === 'playtime') seed();

/** The island's page in its panel, without the town. */
const IslandPlan = lazy(async () => {
  document.documentElement.dataset.homeView = 'island';
  const [{ PlanPage }, { default: isl }] = await Promise.all([import('../island/plan/PlanPage'), import('../island/Island.module.css'), import('../island/look.css')]);
  return {
    default: () => (
      <section className={isl.panel} data-layout="window" data-island-panel="credits">
        <PlanPage />
      </section>
    ),
  };
});

export function DevPlaytimeShot(): React.ReactElement {
  useEffect(() => {
    void useChatgptStore.getState().load();
  }, []);
  if (params.get('home') === 'island') {
    return (
      <Suspense fallback={null}>
        <IslandPlan />
      </Suspense>
    );
  }
  // The real shell (MacosWindow with the field backdrop, the rail), like
  // DevScreenShot, so the page is judged against the restyled screens.
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex' }}>
      <MacosWindow railHidden={false}>
        <div style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0 }}>
          <IconRail />
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
            <SpendAlertBanner />
            <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'transparent' }}>
              {params.get('part') === 'settings' ? <SettingsScreen /> : <PlaytimeScreen />}
            </main>
          </div>
        </div>
      </MacosWindow>
    </div>
  );
}
