import { useEffect, useMemo, useRef, useState } from 'react';
import { BATTLESHIP_SHOT_GAP_MS, BATTLESHIP_TURN_GAP_MS, type BATTLESHIPGameState } from '@shared/battleshipIpc';
import { gameUpTo } from './fleetUtil';

/** A shot is seen once its peg is on the board (FleetScene's splash). */
export const PEG_LANDS_MS = 260;

/**
 * The game as the board shows it. With more than one shot a turn, main lands a
 * whole turn in one push; here its shots come down one after the other, and
 * whatever follows from the last one (the next turn, "is thinking", the result
 * card, the end tune) waits for it. The classic game passes straight through.
 *
 * `onShown` hears how many shots the player has seen: main holds the play row
 * and the companion's lines until the last one, so the chat never tells how a
 * turn ends before the board does.
 *
 * A game that is opened again (back from another screen) is shown as it stands,
 * and so is one that ended without a last shot (given up, closed).
 */
export function useShotPlayback(
  live: BATTLESHIPGameState | null,
  onShown?: (gameId: string, shots: number) => void,
): BATTLESHIPGameState | null {
  const [shown, setShown] = useState<{ gameId: string; count: number } | null>(null);
  const landedAt = useRef(0);
  const gameId = live?.gameId ?? null;
  const total = live?.history.length ?? 0;
  const salvo = !!live && live.shotsPerTurn > 1;
  const straight = !salvo || (live.status === 'ended' && live.result?.reason !== 'all-ships-sunk');
  const count = straight || shown?.gameId !== gameId ? total : Math.min(shown!.count, total);
  /** The next shot is the other side's: what the turn before came to stays readable for a moment. */
  const nextTurn = !!live && count > 0 && count < total && live.history[count].by !== live.history[count - 1].by;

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
      Math.max(0, landedAt.current + (nextTurn ? BATTLESHIP_TURN_GAP_MS : BATTLESHIP_SHOT_GAP_MS) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [gameId, count, total, nextTurn]);

  const tell = useRef(onShown);
  tell.current = onShown;
  useEffect(() => {
    if (!salvo || gameId === null || count === 0) return;
    const timer = window.setTimeout(() => tell.current?.(gameId, count), PEG_LANDS_MS);
    return () => window.clearTimeout(timer);
  }, [salvo, gameId, count]);

  // The board goes away (another screen, another character) while shots land:
  // nobody watches them any more, so nothing waits for the rest.
  const leave = useRef(() => {});
  useEffect(() => () => leave.current(), [gameId]);
  useEffect(() => {
    leave.current = () => {
      if (salvo && gameId !== null && total > 0) onShown?.(gameId, total);
    };
  });

  return useMemo(() => (live ? gameUpTo(live, count) : null), [live, count]);
}
