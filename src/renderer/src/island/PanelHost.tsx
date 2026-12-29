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
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../lib/i18n';
import { sei } from '../lib/ipcClient';
import { useChessStore } from '../lib/stores/useChessStore';
import { useDataStore } from '../lib/stores/useDataStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore, type View } from '../lib/stores/useUiStore';
import { IslandIcon } from './IslandIcon';
import { YourLook } from './look/YourLook';
import { Town } from './Town';
import { closePanel, goBack, trackBack } from './panelNav';
import { escapeStep, isPanel, panelLayout, placeOf, SIDE_PANEL_MIN_W } from './panelRules';
import styles from './Island.module.css';

const POPOVERS = '[aria-modal="true"],[role="menu"],[role="listbox"],[role="tooltip"],[aria-expanded="true"]';

function dialogOpen(): boolean {
  const ui = useUiStore.getState();
  if (ui.modal || ui.gameFullscreen) return true;
  if (Object.values(useChessStore.getState().ui).some((u) => u?.pendingPromotion)) return true;
  return document.querySelector('[aria-modal="true"]') !== null;
}

function typingText(): HTMLElement | null {
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    const text = !['checkbox', 'radio', 'range', 'button', 'file', 'color'].includes(el.type);
    return text && el.value !== '' ? el : null;
  }
  return el instanceof HTMLElement && el.isContentEditable && el.textContent ? el : null;
}

/**
 * Escape, last in line. The app has a dozen small popovers with their own
 * window-level Escape handler, so this one looks first (capture), lets all of
 * them run, and acts only when none of them closed anything.
 */
function useEscape(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return;
      const blocked = dialogOpen();
      const typing = typingText();
      const popovers = document.querySelectorAll(POPOVERS).length;
      window.setTimeout(() => {
        const handled = e.defaultPrevented || document.querySelectorAll(POPOVERS).length < popovers;
        const ui = useUiStore.getState();
        const island = useIslandStore.getState();
        const place = placeOf(ui);
        const step = escapeStep({
          blocked: blocked || handled,
          typing: typing !== null,
          panel: isPanel(place),
          bare: isPanel(place) && panelLayout(ui.view, ui.gameFullscreen, window.innerWidth) === 'bare',
          back: island.back !== null,
          box: island.box !== null,
        });
        if (step === 'blur') typing?.blur();
        else if (step === 'close-box') island.setBox(null);
        else if (step === 'back') goBack();
        else if (step === 'close') closePanel();
      }, 0);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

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
  const layout = open ? panelLayout(view, gameFullscreen, width) : null;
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
        <Town layout={layout} sideWidth={sideWidth} />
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
