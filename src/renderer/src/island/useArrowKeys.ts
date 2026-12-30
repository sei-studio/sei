/**
 * The arrow keys walk the player through the bare town. They stay out of the
 * way as soon as anything else could want them: a field, a menu, a dialog.
 */
import { useEffect, useRef } from 'react';
import { useUiStore } from '../lib/stores/useUiStore';

const SIDES: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
/** Well under the time one stride takes, so holding a key is one walk. */
const EVERY_MS = 110;
const WANTS_ARROWS = 'input,textarea,select,[contenteditable="true"],[role="menu"],[role="listbox"],[role="radiogroup"],[role="tablist"],[role="slider"]';

/** Pure: the way on the screen the held keys point to, null when they cancel out. */
export function heading(held: Iterable<string>): [number, number] | null {
  let x = 0;
  let y = 0;
  for (const key of held) {
    x += SIDES[key]?.[0] ?? 0;
    y += SIDES[key]?.[1] ?? 0;
  }
  return x || y ? [x, y] : null;
}

function taken(): boolean {
  return (
    useUiStore.getState().modal !== null ||
    document.activeElement?.closest(WANTS_ARROWS) != null ||
    document.querySelector('[aria-modal="true"]') !== null
  );
}

/** `step`: one stride; false when nobody may walk now. */
export function useArrowKeys(on: boolean, step: (right: number, down: number) => boolean): void {
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (!on) return;
    const held = new Set<string>();
    let timer = 0;
    const stop = (): void => {
      held.clear();
      window.clearInterval(timer);
      timer = 0;
    };
    const go = (): void => {
      const to = heading(held);
      if (taken()) return stop();
      if (to && !stepRef.current(...to)) stop();
    };
    const down = (e: KeyboardEvent): void => {
      // While Cmd is down a Mac does not tell when another key is let go.
      if (e.key === 'Meta') return stop();
      if (!(e.key in SIDES) || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || taken()) return;
      e.preventDefault();
      if (held.has(e.key)) return;
      held.add(e.key);
      window.clearInterval(timer);
      timer = window.setInterval(go, EVERY_MS);
      go();
    };
    const up = (e: KeyboardEvent): void => {
      if (held.delete(e.key) && !held.size) stop();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    // The key can be let go in another window.
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', stop);
    return () => {
      stop();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', stop);
    };
  }, [on]);
}
