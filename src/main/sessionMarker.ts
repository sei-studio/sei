/**
 * The "session open" marker (261031, T278, scale plan C4).
 *
 * A crash that kills the main process sends nothing: 37% of October's app
 * opens never sent an `app_quit`, and a crash could not be told from a force
 * quit or a Windows shutdown. So each launch writes `<userData>/session.json`
 * with `state: 'open'` and what it is (session id, version, channel, start
 * time), keeps a heartbeat and the surface in use current in it, rewrites it
 * as `state: 'closing'` when a quit starts (before-quit) and `'closed'` once
 * the process actually exits ('quit', after the teardown). `'os_shutdown'`
 * when Windows logs off or the OS shuts down, `'start_failed'` when bootstrap
 * failed and the app exited with an error. The NEXT launch reads it before
 * writing its own (prev_exit in brackets):
 *
 *   state 'open'         [unclean] the previous session died without
 *                        quitting: a crash, a hang the user force-quit, a
 *                        kill, a power loss.
 *   state 'closing'      [quit_hang] a quit started and never finished: the
 *                        teardown hung and the process was killed.
 *   state 'start_failed' [start_failed] bootstrap threw; the app exited 1.
 *                        These three are reported as `app_unclean_exit` with
 *                        the previous session's version, uptime and surface.
 *   state 'closed'       [clean] a clean quit.
 *   state 'os_shutdown'  [os_shutdown] the OS ended it; not counted as a crash.
 *   no / unreadable file [none] the first launch with this code (or a wiped
 *                        userData).
 *
 * Device-global (one per userData, not per profile): the process is what
 * crashes, whoever is signed in. Pure node fs, synchronous on purpose (the
 * clean-quit write must land before the process exits), atomic tmp+rename,
 * never throws. Unit-tested in sessionMarker.test.ts.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CALL_STAGE_PAIRS, isCallStage } from '../shared/callStages';
import type { CallTrail } from './callTrail';
import type { MainWatch } from './mainWatchdog';

export const SESSION_MARKER_FILE = 'session.json';

export type MarkerState = 'open' | 'closing' | 'closed' | 'os_shutdown' | 'start_failed';
/** A terminal state close() can record. */
export type EndState = 'closed' | 'os_shutdown' | 'start_failed';
export type PrevExit = 'clean' | 'unclean' | 'quit_hang' | 'start_failed' | 'os_shutdown' | 'none';

const PREV_EXIT: Record<MarkerState, PrevExit> = {
  open: 'unclean',
  closing: 'quit_hang',
  start_failed: 'start_failed',
  closed: 'clean',
  os_shutdown: 'os_shutdown',
};

/** The previous session ended badly: reported as app_unclean_exit, not crash-free. */
export function isBadExit(prevExit: PrevExit): boolean {
  return prevExit === 'unclean' || prevExit === 'quit_hang' || prevExit === 'start_failed';
}

export interface SessionMarker {
  v: 1;
  state: MarkerState;
  session_id: string;
  version: string;
  channel: string;
  packaged: boolean;
  started_at: number;
  /** Last heartbeat (or any update). Uptime of a crashed session = last_beat_at - started_at. */
  last_beat_at: number;
  /** Product surface in use at the last update (analytics surfaceForEvent vocabulary). */
  surface: string | null;
  /** The main window's renderer was unresponsive at the last update (a hang). */
  renderer_unresponsive?: boolean;
  /** The last app_crash kind this session reported, if any. */
  crash_kind?: string | null;
  /** The open voice call's steps so far (261226, callTrail.ts); absent = no call. */
  call?: CallTrail | null;
  /** When the quit started (before-quit). */
  closing_at?: number;
  /** When the clean quit / shutdown was recorded. */
  ended_at?: number;
}

export interface PreviousSession {
  prevExit: PrevExit;
  marker: SessionMarker | null;
}

function isMarker(v: unknown): v is SessionMarker {
  if (!v || typeof v !== 'object') return false;
  const m = v as Partial<SessionMarker>;
  return (
    m.v === 1 &&
    typeof m.state === 'string' &&
    Object.prototype.hasOwnProperty.call(PREV_EXIT, m.state) &&
    typeof m.session_id === 'string' &&
    typeof m.version === 'string' &&
    typeof m.started_at === 'number' &&
    typeof m.last_beat_at === 'number'
  );
}

/** Read the previous launch's marker and classify how that session ended. */
export function readPreviousSession(file: string): PreviousSession {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return { prevExit: 'none', marker: null };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isMarker(parsed)) return { prevExit: 'none', marker: null };
    return { prevExit: PREV_EXIT[parsed.state], marker: parsed };
  } catch {
    // A torn write can only come from a process that died mid-write.
    return { prevExit: 'none', marker: null };
  }
}

export function writeMarker(file: string, marker: SessionMarker): boolean {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp.${process.pid}`);
  const body = JSON.stringify(marker);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(tmp, body, 'utf8');
    renameSync(tmp, file);
    return true;
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    // On Windows a rename over a file an antivirus or indexer has open fails
    // with EPERM/EBUSY. A lost `closed` write would read as a crash next
    // launch, so write in place instead: a write torn by dying right here
    // parses as 'none', never as 'unclean'.
    try {
      writeFileSync(file, body, 'utf8');
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * The live marker for this process. `open()` writes it; `update()` patches
 * and rewrites it (heartbeat, surface, hang flag); `closing()` marks a quit
 * that has started (updates still land, so a hung teardown keeps its
 * heartbeat); `close()` records the end (a clean exit, an OS shutdown, a
 * failed start), after which further updates are ignored so a late heartbeat
 * cannot reopen it.
 */
export interface SessionMarkerHandle {
  open(): void;
  update(patch: Partial<Pick<SessionMarker, 'surface' | 'renderer_unresponsive' | 'crash_kind' | 'call'>>, now?: number): void;
  closing(now?: number): void;
  close(state: EndState, now?: number): void;
  current(): SessionMarker;
}

export function createSessionMarker(
  file: string,
  init: { sessionId: string; version: string; channel: string; packaged: boolean; now?: number },
): SessionMarkerHandle {
  const startedAt = init.now ?? Date.now();
  let marker: SessionMarker = {
    v: 1,
    state: 'open',
    session_id: init.sessionId,
    version: init.version,
    channel: init.channel,
    packaged: init.packaged,
    started_at: startedAt,
    last_beat_at: startedAt,
    surface: null,
  };
  let ended = false;
  return {
    open() {
      writeMarker(file, marker);
    },
    update(patch, now = Date.now()) {
      if (ended) return;
      marker = { ...marker, ...patch, last_beat_at: Math.max(marker.last_beat_at, now) };
      writeMarker(file, marker);
    },
    closing(now = Date.now()) {
      if (ended || marker.state !== 'open') return;
      marker = { ...marker, state: 'closing', closing_at: now, last_beat_at: Math.max(marker.last_beat_at, now) };
      writeMarker(file, marker);
    },
    close(state, now = Date.now()) {
      // An OS shutdown can be followed by the normal quit path; keep the first.
      if (ended) return;
      ended = true;
      marker = { ...marker, state, last_beat_at: Math.max(marker.last_beat_at, now), ended_at: now };
      writeMarker(file, marker);
    },
    current() {
      return { ...marker };
    },
  };
}

/**
 * Record a start that failed before crash reporting wrote its own marker
 * (261031, T280), from boot.ts: the app graph failed to load, or the boot
 * guard found a previous normal start that never finished and session.json
 * has nothing from it (it died before whenReady). Without this, the failed
 * start leaves the older marker in place, usually a clean `closed`, and
 * vanishes from crash-free numbers.
 *
 * Writes `start_failed` for the launch that began at `startedAt`, unless
 * the file already holds a marker from that launch or a later one (crash
 * reporting got that far; its own state stands) or an older bad exit, which
 * no launch has reported yet (kept: one report is better than swapping one
 * for another). Returns whether it wrote.
 */
export function recordFailedStart(
  file: string,
  init: { sessionId: string; version: string; channel: string; packaged: boolean; startedAt: number; now?: number },
): boolean {
  const prev = readPreviousSession(file);
  if (prev.marker && prev.marker.started_at >= init.startedAt) return false;
  if (isBadExit(prev.prevExit)) return false;
  const now = Math.max(init.now ?? Date.now(), init.startedAt);
  return writeMarker(file, {
    v: 1,
    state: 'start_failed',
    session_id: init.sessionId,
    version: init.version,
    channel: init.channel,
    packaged: init.packaged,
    started_at: init.startedAt,
    // Nothing is known about how long it ran: uptime 0.
    last_beat_at: init.startedAt,
    surface: null,
    ended_at: now,
  });
}

/** analytics.sanitize() cuts strings at 200 characters, from the END, which
 * here is the part that matters. */
const TRAIL_CHARS = 200;

/** `dial:0 greet:14 ...`: the dial, then as many of the newest steps as fit. */
function trailText(steps: CallTrail['steps']): string {
  const [first, ...rest] = steps.map(([stage, ms]) => `${stage}:${Math.round(ms)}`);
  while (rest.length > 1 && [first, ...rest].join(' ').length > TRAIL_CHARS) rest.shift();
  return [first, ...rest].join(' ');
}

/** Steps that began and whose `_ready` never came: `overlay_open mic_open`. */
function pendingSteps(steps: CallTrail['steps']): string {
  const pending = new Set<string>();
  for (const [stage] of steps) {
    const partner = CALL_STAGE_PAIRS[stage];
    if (partner) pending.delete(partner);
    else if (Object.values(CALL_STAGE_PAIRS).includes(stage)) pending.add(stage);
  }
  return [...pending].join(' ').slice(0, TRAIL_CHARS);
}

/**
 * The open call's part of `app_unclean_exit` (261226, T804): which step the
 * call had reached and whether main was still running. Empty when no call was
 * open. Steps outside the vocabulary are dropped, so the file cannot put
 * anything else into the event.
 */
export function callExitProps(marker: SessionMarker, watch: MainWatch | null): Record<string, string | number | boolean> {
  const call = marker.call;
  if (!call || typeof call.at !== 'number' || !Array.isArray(call.steps)) return {};
  const steps = call.steps.filter(
    (s): s is CallTrail['steps'][number] => Array.isArray(s) && isCallStage(s[0]) && Number.isFinite(s[1]),
  );
  const last = steps.at(-1);
  if (!last) return {};
  // A file from another session, or an earlier call of this one, says nothing.
  const w = watch && watch.session_id === marker.session_id && watch.call_at === call.at ? watch : null;
  return {
    prev_call_stage: last[0],
    prev_call_stage_ms: Math.round(last[1]),
    prev_call_trail: trailText(steps),
    // 'none' = every step that began had finished.
    prev_call_pending: pendingSteps(steps) || 'none',
    prev_main_watched: w !== null,
    ...(w
      ? {
          prev_call_alive_ms: Math.max(0, Math.round(w.at - call.at)),
          prev_main_block_ms: Math.round(w.block_ms),
          prev_main_block_max_ms: Math.round(w.max_block_ms),
          prev_watchdog_late_ms: Math.max(0, Math.round(w.late_ms)),
        }
      : {}),
  };
}

/** The `app_unclean_exit` props for a previous session that ended badly (isBadExit). Shape only. */
export function uncleanExitProps(
  marker: SessionMarker,
  watch: MainWatch | null = null,
): Record<string, string | number | boolean | null> {
  return {
    prev_exit: PREV_EXIT[marker.state],
    prev_session_id: marker.session_id,
    prev_version: marker.version,
    prev_channel: typeof marker.channel === 'string' ? marker.channel : null,
    prev_packaged: marker.packaged === true,
    prev_uptime_ms: Math.max(0, Math.round(marker.last_beat_at - marker.started_at)),
    prev_surface: typeof marker.surface === 'string' ? marker.surface : 'none',
    prev_renderer_unresponsive: marker.renderer_unresponsive === true,
    prev_crash_kind: typeof marker.crash_kind === 'string' ? marker.crash_kind : null,
    prev_started_at: new Date(marker.started_at).toISOString(),
    // A hung quit: how long the teardown had been running at the last
    // heartbeat (HEARTBEAT_MS resolution).
    ...(marker.state === 'closing' && typeof marker.closing_at === 'number'
      ? { prev_quit_wait_ms: Math.max(0, Math.round(marker.last_beat_at - marker.closing_at)) }
      : {}),
    ...callExitProps(marker, watch),
  };
}
