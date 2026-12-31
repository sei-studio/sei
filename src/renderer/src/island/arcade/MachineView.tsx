/** The drawn machine under the Arcade's buttons and words (T904). The drawing itself happens in worker.ts. */
import React, { useEffect, useRef, useState } from 'react';
import type { ArcadeGame } from './games';
import styles from './Arcade.module.css';
import type { Machine } from './machine';
import type { Setup, Show, Shown } from './worker';

const address = (url: string): string => new URL(url, location.href).href;

export interface MachineViewProps {
  games: readonly ArcadeGame[];
  machine: Machine;
  size: { w: number; h: number };
  chosen: number;
  over: number;
  /** The first picture is there. */
  onShown: () => void;
}

export function MachineView({ games, machine: { w, h, k }, size, chosen, over, onShown }: MachineViewProps): React.ReactElement {
  const host = useRef<HTMLDivElement | null>(null);
  const worker = useRef<Worker | null>(null);
  const [live, setLive] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const onVis = (): void => setLive(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  useEffect(() => {
    const el = host.current;
    if (!el || typeof Worker === 'undefined') return;
    // A canvas can be given away only once, so every worker gets its own.
    const canvas = document.createElement('canvas');
    el.append(canvas);
    const w = (worker.current = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    w.onmessage = (e: MessageEvent<Shown>) => {
      el.dataset.shown = String(e.data.chosen);
      onShown();
    };
    w.onerror = (e) => console.warn('[sei] the arcade machine could not be drawn', e.message);
    const off = canvas.transferControlToOffscreen();
    const setup: Setup = {
      canvas: off,
      games: games.map((g) => ({ screen: address(g.screen), small: address(g.small), mid: g.mid })),
      calm: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
    w.postMessage(setup, [off]);
    return () => {
      w.terminate();
      worker.current = null;
      canvas.remove();
    };
  }, [games, onShown]);
  useEffect(() => {
    worker.current?.postMessage({ ...size, chosen, over, live } satisfies Show);
  }, [games, size, chosen, over, live]);
  return <div ref={host} className={styles.machine} style={{ width: w * k, height: h * k }} aria-hidden="true" />;
}
