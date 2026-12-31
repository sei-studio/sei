import { useCallback } from 'react';

const STEP: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** For a group of buttons that lie anywhere: an arrow key goes to the nearest one on that side. Tab still walks through all. */
export function useArrows(): (e: React.KeyboardEvent<HTMLElement>) => void {
  return useCallback((e) => {
    const step = STEP[e.key], from = (e.target as HTMLElement).closest('button');
    if (!step || !from) return;
    const mid = (b: Element): [number, number] => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
    const [x, y] = mid(from);
    let best: HTMLElement | null = null, least = Infinity;
    for (const b of e.currentTarget.querySelectorAll('button')) {
      const [bx, by] = mid(b), along = (bx - x) * step[0] + (by - y) * step[1], aside = Math.abs((bx - x) * step[1]) + Math.abs((by - y) * step[0]);
      if (b !== from && along > 1 && along + aside * 2 < least) { least = along + aside * 2; best = b; }
    }
    e.preventDefault();
    best?.focus();
  }, []);
}
