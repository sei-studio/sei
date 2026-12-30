/**
 * The keyboard in the town (T845): focus goes back to the control that opened
 * something, and menus take focus and the arrow keys.
 */
import { useEffect, useRef } from 'react';

/** The control (`data-key`) the player used last. A click on the island itself ends it. */
let last: string | null = null;

export function forgetControl(): void {
  last = null;
}

/** With everything closed again, focus that went down with a panel or a box returns to where it came from. */
export function useFocusReturn(closed: boolean): void {
  useEffect(() => {
    const onFocus = (e: FocusEvent): void => {
      const key = (e.target as HTMLElement | null)?.closest?.('[data-key]')?.getAttribute('data-key');
      if (key) last = key;
    };
    window.addEventListener('focusin', onFocus, true);
    return () => {
      window.removeEventListener('focusin', onFocus, true);
      forgetControl();
    };
  }, []);
  useEffect(() => {
    if (!closed || last === null || !focusLost()) return;
    document.querySelector<HTMLElement>(`[data-key="${last}"]`)?.focus({ preventScroll: true });
  }, [closed]);
}

/**
 * Marks <html> while the mouse is what the player uses. Escape closes things
 * for mouse users too, and the browser would then draw a focus ring on the
 * button they had clicked; look.css leaves it out until a key moves something.
 */
export function useInputKind(): void {
  useEffect(() => {
    const root = document.documentElement;
    const onPointer = (): void => {
      root.dataset.byPointer = 'true';
    };
    const onKey = (e: KeyboardEvent): void => {
      if (!['Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) delete root.dataset.byPointer;
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
      delete root.dataset.byPointer;
    };
  }, []);
}

export function focusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

/** For a `role="menu"`: the first line gets the focus, the arrow keys move it. `key`: what the menu is about. */
export function useMenu(key: string): { ref: React.RefObject<HTMLDivElement | null>; onKeyDown: (e: React.KeyboardEvent) => void } {
  const ref = useRef<HTMLDivElement | null>(null);
  const items = (): HTMLElement[] => [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
  useEffect(() => {
    items()[0]?.focus({ preventScroll: true });
  }, [key]);
  const onKeyDown = (e: React.KeyboardEvent): void => {
    const all = items();
    const now = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: now + 1, ArrowUp: now < 0 ? -1 : now - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined || all.length === 0) return;
    e.preventDefault();
    all[(to + all.length) % all.length].focus();
  };
  return { ref, onKeyDown };
}
