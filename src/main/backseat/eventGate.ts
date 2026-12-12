/**
 * 261213 (QA R3-R5): which non-user ticks the speak gap lets through.
 *
 * An EVENT tick is the companion noticing something happen: a loud moment
 * (gain), something appearing on the HUD (hud), or a hard cut looked at after
 * the short dwell (fastSwitch). Before 261213 every non-user tick waited
 * MIN_SPEAK_GAP_MS plus the quiet backoff (quietExtraMs), which grows while
 * nobody answers her; in the QA runs that dropped every kill after the
 * second (gap 18 s, then 48 s) and the companion spent a firefight saying
 * there was nothing to shoot. The backoff exists to stop idle remarks piling
 * up on a player who is not answering, not to blind her to what happens.
 *
 * So an event waits only the base gap, and instead event LINES are capped:
 * at most EVENT_LINES_MAX in any EVENT_WINDOW_MS, so a busy stretch gets a
 * couple of reactions, not a commentary (a hard cut is not counted,
 * countsTowardEventCap). Idle looks and ordinary switches keep the backoff
 * unchanged. Pure, so the tests and the QA replay share it.
 */
import { EVENT_LINES_MAX, EVENT_WINDOW_MS, MIN_SPEAK_GAP_MS, quietExtraMs, type BackseatTick } from '../../shared/backseatIpc';

export function isEventTick(tick: Pick<BackseatTick, 'kind' | 'joltReason' | 'fastSwitch'>): boolean {
  if (tick.kind !== 'jolt') return false;
  return tick.joltReason === 'gain' || tick.joltReason === 'hud' || (tick.joltReason === 'switch' && tick.fastSwitch === true);
}

/**
 * 261213b (second QA pass): whether an event line counts toward
 * EVENT_LINES_MAX. A hard cut does not: a card game's hover highlight used
 * the cap up and the victory screen after it went unremarked (0/3). A cut is
 * rare by construction (switchDwellFor needs 10 s of calm before it).
 */
export function countsTowardEventCap(tick: Pick<BackseatTick, 'kind' | 'joltReason' | 'fastSwitch'>): boolean {
  return isEventTick(tick) && !(tick.joltReason === 'switch' && tick.fastSwitch === true);
}

/** `busy`: refused only for time (the base gap), so the same event may be
 *  sent again once it opens. A capped event is not busy, it is dropped. */
export type GapVerdict = { ok: true } | { ok: false; why: string; busy: boolean };

/**
 * Whether a non-user tick may take a turn now. `eventLineTimes` holds when
 * recent event ticks produced a spoken line (any order; old ones are ignored).
 */
export function speakGapVerdict(
  tick: Pick<BackseatTick, 'kind' | 'joltReason' | 'fastSwitch'>,
  now: number,
  lastSpokeAt: number,
  unansweredLines: number,
  eventLineTimes: readonly number[],
): GapVerdict {
  if (tick.kind === 'user') return { ok: true };
  const since = now - lastSpokeAt;
  if (isEventTick(tick)) {
    if (since < MIN_SPEAK_GAP_MS) {
      return { ok: false, why: `spoke ${(since / 1000).toFixed(1)}s ago, event gap ${MIN_SPEAK_GAP_MS / 1000}s`, busy: true };
    }
    if (!countsTowardEventCap(tick)) return { ok: true };
    const recent = eventLineTimes.filter((t) => now - t < EVENT_WINDOW_MS).length;
    if (recent >= EVENT_LINES_MAX) return { ok: false, why: `${recent} event lines in the last ${EVENT_WINDOW_MS / 1000}s`, busy: false };
    return { ok: true };
  }
  const gapMs = MIN_SPEAK_GAP_MS + quietExtraMs(unansweredLines);
  if (since < gapMs) {
    return { ok: false, why: `spoke ${(since / 1000).toFixed(1)}s ago, gap ${(gapMs / 1000).toFixed(0)}s, ${unansweredLines} unanswered`, busy: false };
  }
  return { ok: true };
}

/** Keep the event-line log short: drop entries past the window. */
export function pruneEventLines(times: number[], now: number): number[] {
  return times.filter((t) => now - t < EVENT_WINDOW_MS);
}
