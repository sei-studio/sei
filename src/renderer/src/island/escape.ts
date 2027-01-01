/**
 * Escape on the island (T845), last in line. The app has a dozen small
 * popovers with their own Escape handler, so this one looks first (capture),
 * lets all of them run, and acts only when none of them wanted the key.
 *
 * Classic does nothing on Escape, so nothing typed is ever lost to it there.
 * Here a screen that holds unsaved input stays open too; Back and Close are
 * the ways out of it.
 */
import { useEffect } from 'react';
import { useChessStore } from '../lib/stores/useChessStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { closePanel, goBack } from './panelNav';
import { escapeStep, isForm, isPanel, panelLayout, placeOf } from './panelRules';

const POPOVERS = '[aria-modal="true"],[role="menu"],[role="listbox"],[role="tooltip"],[aria-expanded="true"]';
/** Screens inside a screen that close, or ask, by themselves. */
const OWN_ESCAPE = '[aria-modal="true"],[data-room-editor]';
const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color', 'image']);

type Field = HTMLInputElement | HTMLTextAreaElement;

function asField(el: unknown): Field | null {
  const tag = (el as Element | null)?.tagName;
  if (tag === 'TEXTAREA') return el as HTMLTextAreaElement;
  return tag === 'INPUT' && !NOT_TEXT.has((el as HTMLInputElement).type) ? (el as HTMLInputElement) : null;
}

/** What stood in each field when the player first came to it. */
const before = new Map<Field, string>();

function remember(e: Event): void {
  const f = asField(e.target);
  if (!f || before.has(f)) return;
  for (const old of before.keys()) if (!old.isConnected) before.delete(old);
  before.set(f, f.value);
}

/**
 * Text the player typed that is still only in its field. A search is not
 * input, some rows save on their own, and the editors on a companion's page
 * show a save bar while something in them is unsaved (`data-save-bar`).
 */
function hasTyped(): boolean {
  for (const [f, was] of before) {
    if (!f.isConnected || f.type === 'search' || f.closest('[data-island-quick-chat],[data-saves-itself],[data-editor]')) continue;
    if (f.value !== '' && f.value !== was) return true;
  }
  return false;
}

function dialogOpen(): boolean {
  const ui = useUiStore.getState();
  if (ui.modal || ui.gameFullscreen) return true;
  if (Object.values(useChessStore.getState().ui).some((u) => u?.pendingPromotion)) return true;
  return document.querySelector(OWN_ESCAPE) !== null;
}

function typingText(): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null;
  const f = asField(el);
  if (f) return f.value !== '' ? f : null;
  return el?.isContentEditable && el.textContent ? el : null;
}

export function useEscape(): void {
  useEffect(() => {
    // Set by the last listener on the way up; a press that never gets there was used by somebody.
    let arrived = false;
    const onArrive = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') arrived = true;
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return;
      arrived = false;
      const blocked = dialogOpen();
      const typing = typingText();
      const popovers = document.querySelectorAll(POPOVERS).length;
      window.setTimeout(() => {
        const used = !arrived || e.defaultPrevented || document.querySelectorAll(POPOVERS).length < popovers;
        const ui = useUiStore.getState();
        const island = useIslandStore.getState();
        const panel = isPanel(placeOf(ui));
        const step = escapeStep({
          blocked: blocked || used,
          typing: typing !== null,
          unsaved: panel && (isForm(ui.view) || hasTyped() || document.querySelector('[data-save-bar],[data-unsaved]') !== null),
          panel,
          bare: panel && panelLayout(ui.view, ui.gameFullscreen, window.innerWidth) === 'bare',
          back: island.back !== null,
          box: island.box !== null || island.labels,
        });
        if (step === 'blur') typing?.blur();
        else if (step === 'close-box') {
          island.setBox(null);
          island.setLabels(false);
        }
        else if (step === 'back') goBack();
        else if (step === 'close') closePanel();
      }, 0);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keydown', onArrive);
    window.addEventListener('focusin', remember, true);
    window.addEventListener('beforeinput', remember, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keydown', onArrive);
      window.removeEventListener('focusin', remember, true);
      window.removeEventListener('beforeinput', remember, true);
      before.clear();
    };
  }, []);
}
