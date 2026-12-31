import { useCallback, useState } from 'react';

/** The size of an element in CSS pixels, for pages that lay themselves out. Until it is on the page: that of the window. */
export function useSize(): [(el: HTMLElement | null) => void, { w: number; h: number }] {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: Math.max(1, window.innerHeight - 64) }));
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const measure = (): void => {
      const w = el.clientWidth, h = el.clientHeight;
      if (w && h) setSize((old) => (old.w === w && old.h === h ? old : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}
