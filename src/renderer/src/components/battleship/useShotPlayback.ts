import { useEffect, useMemo, useRef, useState } from 'react';
import type { BATTLESHIPGameState } from '@shared/battleshipIpc';
import { gameUpTo } from './fleetUtil';

/** From one shot of a turn landing to the next: quick, and each still its own small moment. */
export const SHOT_GAP_MS = 480;

/**
 * The game as the board shows it. With more than one shot a turn, main lands a
 * whole turn in one push; here its shots come down one after the other, and
 * whatever follows from the last one (the next turn, "is thinking", the result
 * card, the end tune) waits for it. The classic game passes straight through.
 *
 * A game that is opened again (back from another screen) is shown as it stands,
 * and so is one that ended without a last shot (given up, closed).
 */
export function useShotPlayback(live: BATTLESHIPGameState | null): BATTLESHIPGameState | null {
  const [shown, setShown] = useState<{ gameId: string; count: number } | null>(null);
  const landedAt = useRef(0);
  const gameId = live?.gameId ?? null;
  const total = live?.history.length ?? 0;
  const straight = !live || live.shotsPerTurn <= 1 || (live.status === 'ended' && live.result?.reason !== 'all-ships-sunk');
  const count = straight || shown?.gameId !== gameId ? total : Math.min(shown!.count, total);

  useEffect(() => {
    if (gameId === null) {
      setShown(null);
      return;
    }
    if (count >= total) {
      setShown((s) => (s?.gameId === gameId && s.count === total ? s : { gameId, count: total }));
      return;
    }
    const timer = window.setTimeout(
      () => {
        landedAt.current = Date.now();
        setShown({ gameId, count: count + 1 });
      },
      Math.max(0, landedAt.current + SHOT_GAP_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [gameId, count, total]);

  return useMemo(() => (live ? gameUpTo(live, count) : null), [live, count]);
}
