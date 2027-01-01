/**
 * PanelHost (T845): the island with at most one screen on top of it.
 *
 * App.tsx hands over the same screen element the classic home would render.
 * Which screen that is still comes from useUiStore.view, so every navigate()
 * call in the app opens a panel here without knowing it. Dialogs stay in the
 * app-level modal slot, above all of this.
 *
 * CSS rule for the panel box: no transform, filter, contain or z-index on it.
 * Screens draw position:fixed dialogs inside themselves, and any of those
 * would trap them in the panel.
 *
 * When the town cannot go on (no graphics, a crash), an open panel stays as it
 * is, with what was typed in it. Classic takes over when it closes.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { useT } from '../lib/i18n';
import { PanelFrameContext } from '../lib/panelFrame';
import { sei } from '../lib/ipcClient';
import { useDataStore } from '../lib/stores/useDataStore';
import { useIslandStore, type FallbackReason } from '../lib/stores/useIslandStore';
import { useUiStore, type View } from '../lib/stores/useUiStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import { applyTheme } from '../lib/theme';
import { CallPage } from './CallPage';
import { useEscape } from './escape';
import { Face } from './Face';
import { IslandIcon } from './IslandIcon';
import { useInputKind } from './keys';
import { LeaveModal } from './LeaveModal';
import { ArcadePage } from './arcade/ArcadePage';
import { YourLook } from './look/YourLook';
import { PanelRail } from './PanelRail';
import { PlanPage } from './plan/PlanPage';
import { PortalPage } from './portal/PortalPage';
import { Town } from './Town';
import { closePanel, goBack, trackBack } from './panelNav';
import { hasRail, isForm, isPanel, panelLayout, placeOf, RAIL_W, SIDE_PANEL_MIN_W } from './panelRules';
import { useCloudOnly } from './useCloudOnly';
import { useParty } from './useParty';
import styles from './Island.module.css';
import './look.css';

/** The bar names the screen, or the companion it is about, with her face. */
function usePanelTitle(view: View): { title: string; who: Character | undefined } {
  const t = useT();
  const id = 'characterId' in view ? view.characterId : view.kind === 'character' ? view.id : null;
  const found = useDataStore((s) => (id ? s.characters.find((c) => c.id === id) : undefined));
  const group = useVoiceStore((s) => s.participants.length > 1) && view.kind === 'voice-call';
  const who = group || view.kind === 'draw' || view.kind === 'arcade' || view.kind === 'portal' ? undefined : found;
  const title = group ? t('Group call') : screenTitle(t, view, who?.name);
  return { title, who };
}

function screenTitle(t: ReturnType<typeof useT>, view: View, name: string | undefined): string {
  switch (view.kind) {
    case 'home':
      return t('World');
    case 'look':
      return t('Your look');
    case 'arcade':
      return t('Arcade');
    case 'portal':
      return t('Portal');
    case 'settings':
      return t('Settings');
    case 'credits':
    case 'receipt':
      return t('Playtime');
    case 'draw':
      return t('Draw!');
    case 'awaken':
    case 'add-character':
      return t('Awaken a companion');
    default:
      return name ?? '';
  }
}

/** The name leads to her page, as in the classic header. Her page's own way back is the bar's Back. */
function openPageFrom(view: View, id: string): void {
  const ui = useUiStore.getState();
  ui.setChatReturnId(view.kind === 'chat' ? id : null);
  ui.navigate({ kind: 'character', id });
}

/** A crash while drawing the town ends the town, not the screen over it. */
class TownBoundary extends React.Component<{ onGone: (reason: FallbackReason) => void; children: React.ReactNode }, { crashed: boolean }> {
  state = { crashed: false };
  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }
  componentDidCatch(err: Error): void {
    console.error('[sei] the town crashed, back to classic', err);
    this.props.onGone('crashed');
  }
  render(): React.ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}

export interface PanelHostProps {
  /** The screen for the current view, exactly as the classic home renders it. */
  children: React.ReactNode;
}

export function PanelHost({ children }: PanelHostProps): React.ReactElement {
  const t = useT();
  const view = useUiStore((s) => s.view);
  const homeTab = useUiStore((s) => s.homeTab);
  const gameFullscreen = useUiStore((s) => s.gameFullscreen);
  const back = useIslandStore((s) => s.back);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState(() => window.innerWidth);
  const { title, who } = usePanelTitle(view);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  // What to do once the player agreed to lose what they wrote.
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const unsaved = useRef(false);
  const leave = useCallback((go: () => void): void => {
    if (unsaved.current) setAsking(() => go);
    else go();
  }, []);
  const frame = useMemo(
    () => ({
      actions,
      back: () => leave(goBack),
      setUnsaved: (b: boolean) => {
        unsaved.current = b;
      },
    }),
    [actions, leave],
  );
  useEscape();
  useInputKind();
  useEffect(() => trackBack(), []);

  // The switch look.css hangs on. The scheme goes with it, whatever the theme is.
  useLayoutEffect(() => {
    document.documentElement.dataset.homeView = 'island';
    applyTheme(useUiStore.getState().themeMode);
    return () => {
      delete document.documentElement.dataset.homeView;
      applyTheme(useUiStore.getState().themeMode);
    };
  }, []);

  // has_been_welcomed is flipped by the classic home's first open; a profile
  // that starts on the island has to flip it too.
  useEffect(() => {
    void sei
      .getConfig()
      .then((cfg) => (cfg.has_been_welcomed === true ? undefined : sei.saveConfig({ ...cfg, has_been_welcomed: true })))
      .catch(() => {});
  }, []);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = (): void => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const open = isPanel(placeOf({ view, homeTab }));
  // Why there is no town any more, while a panel is still open.
  const [gone, setGone] = useState<FallbackReason | null>(null);
  const onGone = useCallback((reason: FallbackReason): void => {
    if (isPanel(placeOf(useUiStore.getState()))) setGone(reason);
    else useIslandStore.getState().fail(reason);
  }, []);
  useEffect(() => {
    if (gone && !open) useIslandStore.getState().fail(gone);
  }, [gone, open]);

  const wanted = open ? panelLayout(view, gameFullscreen, width) : null;
  const layout = gone && wanted === 'side' ? 'window' : wanted;

  const party = useParty();
  const cloud = useCloudOnly(view.kind === 'chat', party.length);
  const appRail = useIslandStore((s) => s.showRail);
  const rail = 'characterId' in view && hasRail(view, appRail, party.length + cloud.length > 1) ? <PanelRail view={view} party={party} cloud={view.kind === 'chat' ? cloud : []} /> : null;
  const sideWidth = layout === 'side' ? SIDE_PANEL_MIN_W + (rail ? RAIL_W : 0) : 0;

  // Whoever was about to be called was removed elsewhere.
  const nobody = view.kind === 'call' && !who;
  useEffect(() => {
    if (nobody) closePanel();
  }, [nobody]);

  // Keyboard users land in the panel, unless the screen took focus itself.
  const placeKey = open ? `${view.kind}:${homeTab}` : null;
  useEffect(() => {
    const el = panelRef.current;
    if (!placeKey || !el || el.contains(document.activeElement)) return;
    el.focus({ preventScroll: true });
  }, [placeKey]);

  return (
    <div ref={rootRef} className={styles.root}>
      {/* `inert`: with the town covered, Tab must not reach the controls behind. */}
      <div className={styles.town} inert={layout === 'window' || layout === 'bare'}>
        {gone ? null : (
          <TownBoundary onGone={onGone}>
            <Town layout={layout} sideWidth={sideWidth} onGone={onGone} />
          </TownBoundary>
        )}
      </div>
      {layout ? (
        <section
          ref={panelRef}
          className={styles.panel}
          data-layout={layout}
          data-island-panel={view.kind}
          style={layout === 'side' ? { width: sideWidth } : undefined}
          aria-label={title}
          tabIndex={-1}
        >
          {view.kind === 'look' ? (
            // Has a bar of its own.
            <YourLook onBack={goBack} />
          ) : view.kind === 'arcade' ? (
            <ArcadePage view={view} />
          ) : view.kind === 'portal' ? (
            <PortalPage view={view} />
          ) : view.kind === 'credits' ? (
            <PlanPage />
          ) : (
            <>
              <header className={styles.head}>
                {/* A form goes back step by step with a button of its own. */}
                {back && !isForm(view) ? (
                  <button type="button" className={styles.btn} onClick={goBack} aria-label={t('Back')} data-island-back>
                    <IslandIcon name="back" />
                  </button>
                ) : null}
                {who ? (
                  <i className={styles.headFace}>
                    <Face who={who} />
                  </i>
                ) : null}
                <h1 className={styles.title}>
                  {who && view.kind !== 'character' ? (
                    <button type="button" onClick={() => openPageFrom(view, who.id)} aria-label={t("Open {name}'s profile", { name: who.name })}>
                      {title}
                    </button>
                  ) : (
                    title
                  )}
                </h1>
                <div ref={setActions} className={styles.headActions} />
                <button type="button" className={styles.btn} onClick={() => leave(closePanel)} aria-label={t('Close')} data-island-close>
                  <IslandIcon name="close" />
                </button>
              </header>
              <PanelFrameContext.Provider value={frame}>
                <div className={styles.under}>
                  {rail}
                  {/* The page before a call is the island's own too. */}
                  <div className={styles.body}>{view.kind === 'call' ? who && <CallPage who={who} /> : children}</div>
                </div>
              </PanelFrameContext.Provider>
            </>
          )}
        </section>
      ) : null}
      {asking ? (
        <LeaveModal
          onStay={() => setAsking(null)}
          onLeave={() => {
            setAsking(null);
            asking();
          }}
        />
      ) : null}
    </div>
  );
}
