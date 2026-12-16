/**
 * How main answers a `backseat:tick` (261216, T698). Pure so it can be tested
 * without Electron; src/main/ipc.ts wires it to handleTick and webContents.
 *
 * The opening look ('start') is answered with its outcome when its turn is
 * over: the renderer sends it from a detached task and takes a failed or
 * empty one again (shouldRetryOpening).
 *
 * Every other tick is answered AT ONCE, because the renderer must never wait
 * on a turn that takes a second or more. That used to be the whole story, so
 * the renderer never learned how an event or switch look went and the logic
 * built on the outcome (the busy retry, the event-cap mirror, the small HUD
 * cap, the hud-routine marking) only ran in the QA harness, which awaited the
 * turn. Now a tick that carries a `tickId` also gets its outcome PUSHED back
 * once the turn ends, tagged with that id; the renderer matches it up
 * (renderer/src/lib/backseat/tickOutcomes.ts). Ticks without one (idle looks,
 * the player's own lines) are unchanged.
 */
import type { BackseatTickOutcome, BackseatTickOutcomePush } from '../../shared/backseatIpc';

export function replyToTick(
  tick: { kind: string; characterId: string; tickId?: string },
  runTurn: () => Promise<BackseatTickOutcome>,
  push: (o: BackseatTickOutcomePush) => void,
): Promise<BackseatTickOutcome | undefined> {
  const run = (): Promise<BackseatTickOutcome> => runTurn().catch(() => 'failed' as const);
  if (tick.kind === 'start') return run();
  const { tickId, characterId } = tick;
  void run().then((outcome) => {
    if (!tickId) return;
    try {
      push({ characterId, tickId, outcome });
    } catch {
      /* the window went away mid-turn; nobody is waiting any more */
    }
  });
  return Promise.resolve(undefined);
}
