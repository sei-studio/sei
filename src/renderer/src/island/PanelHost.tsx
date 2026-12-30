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
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../lib/i18n';
import { sei } from '../lib/ipcClient';
import { useDataStore } from '../lib/stores/useDataStore';
import { useIslandStore, type FallbackReason } from '../lib/stores/useIslandStore';
import { useUiStore, type View } from '../lib/stores/useUiStore';
import { useEscape } from './escape';
import { IslandIcon } from './IslandIcon';
import { YourLook } from './look/YourLook';
import { Town } from './Town';
import { closePanel, goBack, trackBack } from './panelNav';
import { isPanel, panelLayout, placeOf, SIDE_PANEL_MIN_W } from './panelRules';
import styles from './Island.module.css';

function usePanelTitle(view: View): string {
  const t = useT();
  const id = 'characterId' in view ? view.characterId : view.kind === 'character' ? view.id : null;
  const name = useDataStore((s) => (id ? s.characters.find((c) => c.id === id)?.name : undefined));
  switch (view.kind) {
    case 'home':
      return t('World');
    case 'look':
      return t('Your look');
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
  const title = usePanelTitle(view);
  useEscape();
  useEffect(() => trackBack(), []);

  // The grain and vignette over the window belong to the classic look.
  useEffect(() => {
    document.documentElement.dataset.homeView = 'island';
    return () => {
      delete document.documentElement.dataset.homeView;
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
  const sideWidth = layout === 'side' ? SIDE_PANEL_MIN_W : 0;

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
          style={layout === 'side' ? { width: SIDE_PANEL_MIN_W } : undefined}
          aria-label={title}
          tabIndex={-1}
        >
          {view.kind === 'look' ? (
            // Has a bar of its own, and is the only screen the island draws itself.
            <YourLook onBack={goBack} />
          ) : (
            <>
              <header className={styles.head}>
                {back ? (
                  <button type="button" className={styles.btn} onClick={goBack} aria-label={t('Back')} data-island-back>
                    <IslandIcon name="back" />
                  </button>
                ) : null}
                <h1 className={styles.title}>{title}</h1>
                <button type="button" className={styles.btn} onClick={closePanel} aria-label={t('Close')} data-island-close>
                  <IslandIcon name="close" />
                </button>
              </header>
              <div className={styles.body}>{children}</div>
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
