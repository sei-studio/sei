/**
 * PlaytimeScreen: the Playtime page (261110, product call 261110): one page
 * for what runs the companions and what it costs, in three tabs.
 *
 * - Sei: the Sei plan on the cloud (SeiPlanTab, CreditsScreen.tsx).
 * - ChatGPT: the user's ChatGPT plan as the brain (components/playtime/ChatgptTab).
 * - API key: own API keys or a local model (components/playtime/MyKeysTab).
 *
 * The page opens on the tab matching the current setup (lib/playtimeTabs.ts)
 * unless a deep link names one (view.tab). The tab in use shows its
 * dashboard; the other two show one line and the switch. Every switch goes
 * through SwitchBackendConfirmModal (a one-line heads-up), then the same
 * calls Settings used: provider first, then proxyConfigure, then a credits
 * refresh so the rail and the hard-stop surfaces follow. The exception is My
 * keys with no key saved (T822): its setup takes the key first and switches
 * from there, so Sei or the ChatGPT plan keeps answering until then
 * (lib/ownKeySwitch.ts).
 *
 * All AI and model config moved here from Settings (mock 06): the backend
 * switch, the ChatGPT plan rows, the BYOK provider / key / model rows and
 * Voice. Settings keeps one "Brain, voice and plan" row that opens this page.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { UserConfig } from '@shared/characterSchema';
import type { OwnKeyVerdict } from '@shared/ipc';
import { sei } from '../lib/ipcClient';
import { saveChanged } from '../lib/saveChanged';
import { useT } from '../lib/i18n';
import { useUiStore } from '../lib/stores/useUiStore';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useChatgptStore } from '../lib/stores/useChatgptStore';
import { useUsageStore } from '../lib/stores/useUsageStore';
import { chatgptPlanIntentStep } from '../lib/chatgptPlanIntent';
import { checkOwnKey, isKeylessProvider, keyComesFirst, mayGoAnyway, savedKeyProvider } from '../lib/ownKeySwitch';
import { PLAYTIME_TABS, isActiveSetupTab, playtimeTabForSetup, type PlaytimeTab } from '../lib/playtimeTabs';
import { Button } from '../components/Button';
import { SignInModal } from '../components/SignInModal';
import { SwitchBackendConfirmModal } from '../components/SwitchBackendConfirmModal';
import { ChatgptTab } from '../components/playtime/ChatgptTab';
import type { MyKeysSetupProps } from '../components/playtime/MyKeysSetup';
import { MyKeysTab } from '../components/playtime/MyKeysTab';
import { keyNotTakenText } from '../components/playtime/PlaytimeParts';
import type { Provider } from '../components/ProviderSelect';
import { CloudVoiceAdvanced } from '../components/playtime/CloudVoiceAdvanced';
import { SeiPlanTab } from './CreditsScreen';
import styles from './PlaytimeScreen.module.css';

export const TAB_LABELS: Record<PlaytimeTab, string> = { sei: 'Sei', chatgpt: 'ChatGPT', mykeys: 'API key' };

/**
 * What the Playtime page knows and can do, and the windows it opens. Drawn by
 * PlaytimeScreen here and by the island's own page (island/plan, T904).
 */
export function usePlaytime() {
  const t = useT();
  const viewTab = useUiStore((s) => (s.view.kind === 'credits' ? s.view.tab ?? null : null));
  const chatgptPlanIntent = useUiStore((s) => s.view.kind === 'credits' && s.view.useChatgptPlan === true);
  const backend = useCreditsStore((s) => s.ai_backend_kind);
  const plan = useCreditsStore((s) => s.plan);
  const authState = useAuthStore((s) => s.state);
  const signedIn = authState.kind === 'signed_in';
  const chatgptStatus = useChatgptStore((s) => s.status);
  const loadUsage = useUsageStore((s) => s.load);

  // The page's copy of the profile config (provider, models, voice choices).
  const [cfg, setCfg] = useState<UserConfig | null>(null);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const [error, setError] = useState<string | null>(null);
  const reloadCfg = useCallback(async (): Promise<UserConfig | null> => {
    try {
      const c = await sei.getConfig();
      setCfg(c);
      return c;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    void reloadCfg();
  }, [reloadCfg, backend]);

  /** Changes the page's copy and saves the fields that changed; false on failure. */
  const persist = useCallback(
    async (fn: (c: UserConfig) => UserConfig): Promise<boolean> => {
      const base = cfgRef.current ?? (await reloadCfg());
      if (!base) return false;
      const next = fn(base);
      cfgRef.current = next;
      setCfg(next);
      try {
        await saveChanged(base, next);
        setError(null);
        return true;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[Playtime] saveConfig failed', err);
        cfgRef.current = base;
        setCfg(base);
        setError(t('Failed to save. Try again.'));
        return false;
      }
    },
    [reloadCfg, t],
  );

  // Usage numbers (ChatGPT replies, own-key spend): on open, then each minute.
  useEffect(() => {
    void loadUsage();
    const id = window.setInterval(() => void loadUsage(), 60_000);
    return () => window.clearInterval(id);
  }, [loadUsage]);

  const backendKnown = backend === 'cloud-proxy' || backend === 'local';
  const provider = cfg?.provider ?? null;
  const setupTab = backendKnown && cfg ? playtimeTabForSetup(backend, provider) : null;

  // The open tab: a deep link's, else the setup's once it is known.
  const [tab, setTab] = useState<PlaytimeTab | null>(viewTab);
  useEffect(() => {
    if (viewTab) setTab(viewTab);
  }, [viewTab]);
  useEffect(() => {
    if (tab === null && setupTab) setTab(setupTab);
  }, [tab, setupTab]);
  const pickTab = (next: PlaytimeTab): void => {
    dropCheck();
    setTab(next);
    setKeySetup(null);
    const v = useUiStore.getState().view;
    if (v.kind === 'credits' && v.tab && v.tab !== next) useUiStore.setState({ view: { ...v, tab: next } });
  };

  const activeHere = tab !== null && !!cfg && isActiveSetupTab(tab, backend, provider);
  const tracked = useRef<string | null>(null);
  useEffect(() => {
    if (!tab || !setupTab) return;
    const key = `${tab}|${setupTab}`;
    if (tracked.current === key) return;
    tracked.current = key;
    sei.track('playtime_tab_viewed', { tab, is_active_setup: tab === setupTab });
  }, [tab, setupTab]);

  // ── Switching ──
  const [pendingSwitch, setPendingSwitch] = useState<PlaytimeTab | null>(null);
  const [signInOpen, setSignInOpen] = useState(false);
  const [seiAfterSignIn, setSeiAfterSignIn] = useState(false);
  // T822: API key is waiting for a key; Sei or the ChatGPT plan still runs.
  const [keySetup, setKeySetup] = useState<{
    provider: Provider;
    /** Why the last try did not switch; null before the first. */
    verdict: Exclude<OwnKeyVerdict, 'ok'> | null;
    /** A key for `provider` is already saved. */
    savedKey: boolean;
  } | null>(null);
  const keySetupDone = useRef(false);
  const keySetupOpen = keySetup !== null && tab === 'mykeys' && !activeHere;
  useEffect(() => {
    if (!keySetupOpen) return;
    keySetupDone.current = false;
    sei.track('own_key_setup', { step: 'opened' });
    // Closed by Cancel, another tab or leaving the page. An app quit sends no
    // 'left', so "left without a key" = 'opened' with no later ok switch.
    return () => {
      if (!keySetupDone.current) sei.track('own_key_setup', { step: 'left' });
    };
  }, [keySetupOpen]);

  // The key check in progress. Cancel, another tab or leaving the page bumps
  // the number, and a check that ends after that switches nothing (T823).
  const attempt = useRef(0);
  const [checking, setChecking] = useState(false);
  const dropCheck = useCallback((): void => {
    attempt.current += 1;
    setChecking(false);
  }, []);
  useEffect(() => dropCheck, [dropCheck]);

  /**
   * Get API key ready to answer, before anything leaves Sei or the ChatGPT
   * plan: check the key (typed, else the saved one), and only then save it and
   * store its provider. 'refused': nothing was switched and the setup says why.
   */
  const readyOwnKey = useCallback(
    async (base: UserConfig, typed: { provider: Provider; key: string } | undefined, anyway: boolean): Promise<'ready' | 'refused' | 'cancelled'> => {
      const stored = (base.provider ?? 'anthropic') as Provider;
      const provider = typed?.provider ?? stored;
      const keyless = isKeylessProvider(provider);
      if (!keyless && !anyway) {
        const mine = ++attempt.current;
        setChecking(true);
        const verdict = await checkOwnKey(provider, typed?.key);
        if (mine !== attempt.current) return 'cancelled';
        setChecking(false);
        if (verdict !== 'ok') {
          // Not lost when they leave the page to fix it, unless the one slot
          // already holds a key.
          if (typed?.key && mayGoAnyway(verdict) && !(await savedKeyProvider(base.provider)) && !(await sei.hasApiKey())) {
            await sei.saveApiKey(typed.key, provider).catch(() => undefined);
          }
          sei.track('own_key_setup', { step: 'refused', reason: verdict });
          const savedKey = (await savedKeyProvider(base.provider)) === provider;
          setKeySetup({ provider, verdict, savedKey });
          return 'refused';
        }
      }
      // Before the provider is stored: leaving the ChatGPT plan, that write is
      // already the switch and closes the setup.
      keySetupDone.current = true;
      // The key goes in before the provider: nothing reads it while Sei or
      // the ChatGPT plan answers, so a failure on the way breaks nothing.
      if (typed?.key) await sei.saveApiKey(typed.key, provider);
      if (provider !== stored) {
        const ok = await persist((c) => ({ ...c, provider, provider_config: c.provider_config ?? {} }));
        if (keyless || (!ok && typed?.key)) await sei.saveApiKey('').catch(() => undefined);
        if (!ok) throw new Error('save failed');
      }
      return 'ready';
    },
    [persist],
  );

  /** Makes the switch, or says why not. False when the player cancelled the key check. */
  const applySwitch = useCallback(
    async (target: PlaytimeTab, typed?: { provider: Provider; key: string }, anyway = false): Promise<boolean> => {
      const from = setupTab ?? 'unknown';
      try {
        const base = cfgRef.current ?? (await reloadCfg());
        if (!base) throw new Error('config unavailable');
        if (target === 'chatgpt') {
          // Provider first, so the running bot's live switch (and the next
          // summon) resolve the ChatGPT plan, never the old provider.
          if (base.provider !== 'chatgpt') {
            const ok = await persist((c) => ({ ...c, provider: 'chatgpt', provider_config: c.provider_config ?? {} }));
            if (!ok) throw new Error('save failed');
          }
          if (backend !== 'local') await sei.proxyConfigure('local');
        } else if (target === 'mykeys') {
          const ready = keyComesFirst(signedIn, base.provider) ? await readyOwnKey(base, typed, anyway) : 'ready';
          if (ready !== 'ready') return ready === 'refused';
          if (backend !== 'local') await sei.proxyConfigure('local');
        } else {
          const r = await sei.proxyConfigure('cloud-proxy');
          if (!r.ok) throw new Error(r.code);
        }
        await reloadCfg();
        await useCreditsStore.getState().refresh();
        sei.track('playtime_backend_switch', { from, to: target, result: 'ok' });
        // 261221 (T753): off the cloud with no voice of their own → the free
        // on-device voice starts downloading now (main decides; the confirm
        // modal said so). Fire and forget: progress shows in the Voice panel.
        // The config is read again once ensure returns, since ensure is what
        // sets tts_engine 'local' (the reload above ran before it).
        if (target !== 'sei') {
          void sei
            .voiceDeviceVoiceEnsure?.({ trigger: 'switch' })
            .then(() => reloadCfg())
            .catch(() => undefined);
        }
        setError(null);
        setKeySetup(null);
        setTab(target);
      } catch (err) {
        keySetupDone.current = false;
        // eslint-disable-next-line no-console
        console.error('[Playtime] switch failed', err);
        sei.track('playtime_backend_switch', { from, to: target, result: 'failed' });
        setError(t("Couldn't switch. Try again."));
      }
      return true;
    },
    [backend, persist, readyOwnKey, reloadCfg, setupTab, signedIn, t],
  );

  const askSwitch = (target: PlaytimeTab): void => {
    if (target === 'sei' && !signedIn) {
      // Sei needs an account: signing in is the confirmation.
      setSeiAfterSignIn(true);
      setSignInOpen(true);
      return;
    }
    setPendingSwitch(target);
  };

  // T822: with a working setup to lose and no key to answer with, the switch
  // waits in the setup; a saved key (or Ollama) goes straight to the confirm.
  const askOwnKey = async (): Promise<void> => {
    const provider = (cfg?.provider ?? 'anthropic') as Provider;
    if (keyComesFirst(signedIn, provider) && !isKeylessProvider(provider)) {
      const saved = await savedKeyProvider(provider);
      if (saved !== provider) {
        setKeySetup({
          provider: saved ?? (provider === 'chatgpt' ? 'anthropic' : provider),
          verdict: null,
          savedKey: saved !== null,
        });
        return;
      }
    }
    askSwitch('mykeys');
  };

  // A sign-in started by "Switch to Sei" completes the switch.
  useEffect(() => {
    if (!seiAfterSignIn || !signedIn) return;
    setSeiAfterSignIn(false);
    setSignInOpen(false);
    void applySwitch('sei');
  }, [seiAfterSignIn, signedIn, applySwitch]);

  // view.useChatgptPlan (the plan offer, the startup popup, a wall action):
  // signed in already, now switch through the same path as the tab's button.
  // One-shot: cleared as soon as the answer is known (chatgptPlanIntent.ts).
  useEffect(() => {
    if (!chatgptPlanIntent) return;
    const step = chatgptPlanIntentStep(!!cfg, chatgptStatus, backend);
    if (step === 'wait') return;
    useUiStore.setState({ view: { kind: 'credits', tab: 'chatgpt' } });
    setTab('chatgpt');
    if (step === 'drop') return;
    if (step === 'confirm-cloud') setPendingSwitch('chatgpt');
    else if (cfg?.provider !== 'chatgpt') setPendingSwitch('chatgpt');
  }, [chatgptPlanIntent, cfg, chatgptStatus, backend]);

  const handleManage = async (): Promise<void> => {
    const res = await useCreditsStore.getState().cancelSubscription();
    if (!res.ok) setError(t("Couldn't open billing. Try again in a moment."));
  };

  const running = setupTab === 'chatgpt' ? 'ChatGPT' : 'Sei';
  const setup: MyKeysSetupProps | null = keySetup
    ? {
        initialProvider: keySetup.provider,
        running,
        error: keySetup.verdict ? keyNotTakenText(keySetup.verdict, keySetup.provider, running, t) : null,
        savedKey: keySetup.savedKey,
        checking,
        onSubmit: (provider, key) => applySwitch('mykeys', { provider, key }),
        onAnyway:
          keySetup.verdict && mayGoAnyway(keySetup.verdict)
            ? (provider, key) => {
                sei.track('own_key_setup', { step: 'anyway', reason: keySetup.verdict });
                return applySwitch('mykeys', { provider, key }, true);
              }
            : undefined,
        onCancel: () => {
          dropCheck();
          setKeySetup(null);
        },
      }
    : null;
  const dialogs = (
    <>
      {pendingSwitch ? (
        <SwitchBackendConfirmModal
          direction={pendingSwitch === 'sei' ? 'cloud-proxy' : 'local'}
          via={pendingSwitch === 'chatgpt' ? 'chatgpt' : undefined}
          checking={checking}
          onCancel={() => {
            dropCheck();
            sei.track('playtime_backend_switch', { from: setupTab ?? 'unknown', to: pendingSwitch, result: 'cancelled' });
            setPendingSwitch(null);
          }}
          onConfirm={async () => {
            // Cancelled during the check: already closed, and maybe asked again since.
            if (await applySwitch(pendingSwitch)) setPendingSwitch(null);
          }}
        />
      ) : null}

      {signInOpen ? (
        <SignInModal
          framingLabel={null}
          // Also called on a successful sign-in, before the auth push may
          // land, so the pending switch stays armed (it dies with the page).
          onClose={() => setSignInOpen(false)}
        />
      ) : null}
    </>
  );
  return {
    tab,
    pickTab,
    /** Once the setup is known. */
    ready: backendKnown,
    cfg,
    persist,
    activeHere,
    error,
    plan,
    signedIn,
    askSwitch,
    askOwnKey: () => void askOwnKey(),
    manage: () => void handleManage(),
    setup,
    dialogs,
  };
}

export function PlaytimeScreen(): React.ReactElement {
  const t = useT();
  const { tab, pickTab, ready, cfg, persist, activeHere, error, plan, signedIn, askSwitch, askOwnKey, manage, setup, dialogs } = usePlaytime();
  return (
    <div className={styles.root}>
      <div className={styles.col}>
        <header className={styles.header}>
          <h1 className={styles.title} data-frame-hides>{t('Playtime')}</h1>
          <div className={styles.tabs} role="tablist" aria-label={t('Playtime')}>
            {PLAYTIME_TABS.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                data-testid={`playtime-tab-${id}`}
                className={tab === id ? `${styles.tab} ${styles.tabOn}` : styles.tab}
                title={id === 'mykeys' ? t('Use your own AI account') : undefined}
                onClick={() => pickTab(id)}
              >
                {id === 'mykeys' ? t(TAB_LABELS[id]) : TAB_LABELS[id]}
              </button>
            ))}
          </div>
        </header>

        {error ? (
          <p className={`${styles.note} ${styles.noteError}`} role="alert">
            {error}
          </p>
        ) : null}

        {tab === 'sei' && cfg && ready ? (
          activeHere ? (
            <>
              <SeiPlanTab />
              <section className={styles.section} aria-label={t('Voice')}>
                {/* 261120 product call: no Voice heading on the Sei tab. Most
                    users never change voices here, so the tab ends with one
                    collapsed Advanced line that holds every voice setting. */}
                <div className={styles.panel}>
                  {/* 261120: the ElevenLabs key (own ElevenLabs voices), who
                      speaks (Sei voices or Fish Audio on the user's own key)
                      and the Fish key, all behind one collapsed line. Fish
                      speaks only when picked there. */}
                  <CloudVoiceAdvanced cfg={cfg} persist={persist} />
                </div>
              </section>
            </>
          ) : (
            <div className={styles.invite} data-testid="sei-invite">
              <p className={styles.inviteLine}>{t('Sei runs the brain and the voices. No keys needed.')}</p>
              <Button kind="primary" size="md" onClick={() => askSwitch('sei')}>
                {t('Switch to Sei')}
              </Button>
              {signedIn && plan !== 'free' ? (
                <Button kind="quiet" size="sm" onClick={manage}>
                  {t('Manage billing')}
                </Button>
              ) : null}
            </div>
          )
        ) : null}

        {tab === 'chatgpt' && cfg && ready ? (
          <ChatgptTab
            active={activeHere}
            cfg={cfg}
            persist={persist}
            signedIn={signedIn}
            onUsePlan={() => askSwitch('chatgpt')}
          />
        ) : null}

        {tab === 'mykeys' && cfg && ready ? (
          <MyKeysTab
            active={activeHere}
            cfg={cfg}
            persist={persist}
            signedIn={signedIn}
            onSwitch={askOwnKey}
            setup={setup}
          />
        ) : null}
      </div>

      {dialogs}
    </div>
  );
}
