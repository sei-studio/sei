/**
 * The idle camera in the app (T845): after five minutes without a key, the
 * mouse or a finger the controls fade and the scene moves its camera by
 * itself; the first touch brings everything back and does nothing else. With
 * reduced motion only the controls fade. While the player works in another app
 * it goes on without its turns, and rests after twenty minutes of that.
 *
 * To see it at once in a dev run: `localStorage['sei.island.idle'] = '5'`
 * (seconds one move takes) and reload.
 */
import { useEffect, useRef, useState } from 'react';
import { useUiStore } from '../lib/stores/useUiStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import { IdleWatch } from './scene/idle/watch';
import type { IslandScene } from './sceneFactory';

/** Something is open, or about to be written. */
const OPEN = '[aria-modal="true"],[role="dialog"],[role="menu"],[role="listbox"],[aria-expanded="true"]';
const TEXT = 'input,textarea,select,[contenteditable="true"]';
const DEV_AFTER = 1500;

function devSeconds(): number | undefined {
  if (!import.meta.env.DEV) return undefined;
  const n = Number(window.localStorage?.getItem('sei.island.idle'));
  return n > 0 ? n : undefined;
}

export function somethingOpen(): boolean {
  return document.activeElement?.closest(TEXT) != null || document.querySelector(OPEN) !== null;
}

/** `off`: what the town itself knows of. True while the controls should be gone. */
export function useIdleCamera(scene: IslandScene | null, off: boolean): boolean {
  const [idle, setIdle] = useState(false);
  const modal = useUiStore((s) => s.modal !== null);
  const calling = useVoiceStore((s) => s.status === 'live' || s.status === 'connecting');
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const watch = useRef<IdleWatch | null>(null);
  // First of all listeners: the watch is there before the town's own ones, and stays.
  useEffect(() => {
    const seconds = devSeconds();
    const w = new IdleWatch(window, {
      after: seconds ? DEV_AFTER : undefined,
      busy: somethingOpen,
      start: () => {
        sceneRef.current?.setIdle({ seconds, quiet: () => w.quiet(), ended: () => w.ended() });
        setIdle(true);
      },
      stop: () => {
        sceneRef.current?.setIdle(null);
        setIdle(false);
      },
    });
    watch.current = w;
    return () => {
      w.dispose();
      watch.current = null;
    };
  }, []);
  useEffect(() => {
    watch.current?.off(scene === null || off || modal || calling);
  }, [scene, off, modal, calling]);
  return idle;
}
