/**
 * The trail of an open voice call, kept on disk (261226, T804).
 *
 * Every step of a call start (shared/callStages.ts) is written to the session
 * marker synchronously as it happens, so a main process that then freezes or
 * dies leaves its last step behind. While the call is open the watchdog
 * (mainWatchdog.ts) records whether main itself stopped. The next launch puts
 * both on `app_unclean_exit` (sessionMarker.ts uncleanExitProps).
 *
 * This module holds no electron import: callers from anywhere in main can note
 * a step. crashReporting.ts connects it to the marker with
 * `connectCallTrail`; before that (and in tests) every call is a no-op.
 * Measures only: nothing here may delay or change a call.
 */
import type { CallStage } from '../shared/callStages';

/** Steps kept; the oldest after `dial` go first. A call start has about 15. */
export const TRAIL_MAX = 24;
/** Marker writes one call may cause, whatever the callers do. */
const NOTES_MAX = 200;

/** What the marker carries while a call is open. `[step, ms since the dial]`. */
export interface CallTrail {
  at: number;
  steps: Array<[CallStage, number]>;
}

export interface CallTrailDeps {
  /** Write the trail (null = no call open) to the marker. */
  save: (trail: CallTrail | null) => void;
  /** Start watching main for this call. */
  watch: (callAt: number) => { stop(): void };
  now?: () => number;
}

let deps: CallTrailDeps | null = null;
let trail: CallTrail | null = null;
let watchdog: { stop(): void } | null = null;
let notes = 0;

function guard(fn: () => void): void {
  try {
    fn();
  } catch {
    /* a breadcrumb is never load-bearing */
  }
}

export function connectCallTrail(d: CallTrailDeps | null): void {
  endCallTrail();
  deps = d;
}

/** A call is being dialed. A call already open (a group join) keeps its trail. */
export function beginCallTrail(): void {
  const d = deps;
  if (!d || trail) return;
  const at = (d.now ?? Date.now)();
  notes = 0;
  trail = { at, steps: [['dial', 0]] };
  guard(() => d.save(trail));
  guard(() => {
    watchdog = d.watch(at);
  });
}

/** A step of the open call. Ignored when no call is open. */
export function noteCallStage(stage: CallStage): void {
  const d = deps;
  if (!d || !trail || notes >= NOTES_MAX) return;
  notes++;
  const ms = Math.max(0, (d.now ?? Date.now)() - trail.at);
  const steps: CallTrail['steps'] = [...trail.steps, [stage, ms]];
  if (steps.length > TRAIL_MAX) steps.splice(1, steps.length - TRAIL_MAX);
  trail = { ...trail, steps };
  guard(() => d.save(trail));
}

/** The last open call ended: whatever happens next is not the call's. */
export function endCallTrail(): void {
  if (!trail) return;
  trail = null;
  guard(() => watchdog?.stop());
  watchdog = null;
  guard(() => deps?.save(null));
}
