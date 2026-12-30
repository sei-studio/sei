import { useEffect, useRef } from 'react';
import { playTableSound } from './tableSounds';

/** After the last disc has landed or the last ship has gone down. */
const AFTER_S = 1.3;

/**
 * The short tune when a game that was running on this screen ends. A finished
 * game that is only shown again (back from another screen) stays silent.
 */
export function useEndSound(gameId: string | null, status: string | null, outcome: 'win' | 'loss' | 'draw' | null): void {
  const prev = useRef<{ gameId: string | null; status: string | null }>({ gameId: null, status: null });
  useEffect(() => {
    const was = prev.current;
    prev.current = { gameId, status };
    if (status !== 'ended' || !outcome || was.status !== 'active' || was.gameId !== gameId) return;
    playTableSound(outcome, AFTER_S);
  }, [gameId, status, outcome]);
}
