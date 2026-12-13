/**
 * 261213 (T684): one play session across world-closed rejoins and pauses.
 *
 * A Don't Starve Together world that closes (or that Sei took for closed,
 * the autopause loop) used to end the play session at the world wait, so a
 * paused game produced a `bot_session_ended` and a "played for 10 seconds"
 * row every ~12 s. Now, for DST, the span stays open through the wait and the
 * rejoin, and closes once on the real end with:
 *   rejoins             bodies that came back after a world close
 *   world_closed_count  world closes inside the span
 *   paused_ms / pauses  time the runtime held the brain for a paused world,
 *                       summed over every bot process (`run`) of the span
 *   link_silent         no body of the span ever talked after its spawn
 * Duration excludes the world waits. The play row is skipped for a span
 * under SILENT_ROW_MIN_MS whose bodies never talked (a frozen world: nothing
 * was played).
 *
 * Pure bookkeeping; main/index.ts owns the statuses and the capture.
 */
import { DstSessionMessageSchema } from '../shared/dstIpc';
import type { DstLivesProps } from './games/dontstarve/sessionLives';
import type { SessionEndProps } from './sessionEnd';

/** A span shorter than this whose bodies never talked writes no play row. */
export const SILENT_ROW_MIN_MS = 30_000;

interface RunStats {
  pausedMs: number;
  pauses: number;
  linkActive: boolean;
}

interface Span {
  rejoins: number;
  worldClosed: number;
  waitingSince: number | null;
  waitedMs: number;
  runs: Map<string, RunStats>;
  /** Lives counters of the bot processes that already ended inside the span. */
  lives: DstLivesProps | null;
}

export interface PlaySpanProps {
  rejoins: number;
  world_closed_count: number;
  paused_ms?: number;
  pauses?: number;
  link_silent?: boolean;
}

export interface PlaySpanEnd {
  /** Playtime: from first online to the end (or the wait it ended in), minus waits. */
  activeMs: number;
  props: PlaySpanProps;
  /** Lives counters summed over the span (when any were folded or passed in). */
  lives: DstLivesProps | null;
  /** No "played X" row: a short span whose bodies never talked. */
  skipRow: boolean;
}

export interface PlaySpans {
  /** First online of a new session. */
  open(characterId: string): void;
  /** The world closed and a rejoin is pending; `lives` = that bot's counters. */
  waitWorld(characterId: string, lives?: DstLivesProps): void;
  /** True while the span waits for its world. */
  waiting(characterId: string): boolean;
  /** Online again during a wait: the span continues. False when it was not waiting. */
  resume(characterId: string): boolean;
  /** A raw {type:'dst-session'} port message; invalid ones are ignored. */
  note(characterId: string, raw: unknown): void;
  /** The span's end, then forget it. `lives` = the last bot's counters. */
  close(characterId: string, startedAt: number, lives?: DstLivesProps): PlaySpanEnd;
}

export function sumLives(a: DstLivesProps | null, b: DstLivesProps | null | undefined): DstLivesProps | null {
  if (!a) return b ?? null;
  if (!b) return a;
  const migrations = (a.migrations ?? 0) + (b.migrations ?? 0);
  const catchups = (a.catchups ?? 0) + (b.catchups ?? 0);
  const cause = b.last_death_cause ?? a.last_death_cause;
  return {
    respawns: a.respawns + b.respawns,
    deaths: a.deaths + b.deaths,
    ...(cause ? { last_death_cause: cause } : {}),
    ...(migrations ? { migrations } : {}),
    ...(catchups ? { catchups } : {}),
  };
}

export function createPlaySpans(opts: { now?: () => number } = {}): PlaySpans {
  const now = opts.now ?? Date.now;
  const spans = new Map<string, Span>();
  const fresh = (): Span => ({ rejoins: 0, worldClosed: 0, waitingSince: null, waitedMs: 0, runs: new Map(), lives: null });

  return {
    open(id) {
      spans.set(id, fresh());
    },
    waitWorld(id, lives) {
      const s = spans.get(id) ?? fresh();
      spans.set(id, s);
      if (s.waitingSince != null) return;
      s.worldClosed += 1;
      s.waitingSince = now();
      s.lives = sumLives(s.lives, lives);
    },
    waiting(id) {
      return spans.get(id)?.waitingSince != null;
    },
    resume(id) {
      const s = spans.get(id);
      if (!s || s.waitingSince == null) return false;
      s.waitedMs += Math.max(0, now() - s.waitingSince);
      s.waitingSince = null;
      s.rejoins += 1;
      return true;
    },
    note(id, raw) {
      const s = spans.get(id);
      if (!s) return;
      const parsed = DstSessionMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      const m = parsed.data;
      const prev = s.runs.get(m.run);
      s.runs.set(m.run, {
        pausedMs: m.pausedMs,
        pauses: m.pauses,
        // Latched: a run that once talked stays active.
        linkActive: m.linkActive || prev?.linkActive === true,
      });
    },
    close(id, startedAt, lives) {
      const s = spans.get(id) ?? fresh();
      spans.delete(id);
      const endAt = s.waitingSince ?? now();
      const activeMs = Math.max(0, endAt - startedAt - s.waitedMs);
      const props: PlaySpanProps = { rejoins: s.rejoins, world_closed_count: s.worldClosed };
      let silent = false;
      if (s.runs.size > 0) {
        let pausedMs = 0;
        let pauses = 0;
        let active = false;
        for (const r of s.runs.values()) {
          pausedMs += r.pausedMs;
          pauses += r.pauses;
          active ||= r.linkActive;
        }
        props.paused_ms = pausedMs;
        props.pauses = pauses;
        props.link_silent = !active;
        silent = !active;
      }
      return { activeMs, props, lives: sumLives(s.lives, lives), skipRow: silent && activeMs < SILENT_ROW_MIN_MS };
    },
  };
}

/**
 * 261213 (QA bug 1): the end of a span that was waiting for its world when
 * the terminal status came. The world closed under the companion and never
 * came back for it: the wait giving up (GAME_WORLD_NOT_OPEN), the rejoin
 * backoff stopping (DST_WORLD_PAUSED) or a stop during the wait. That is the
 * world closing, as it was recorded before the span outlived the wait, never
 * a failed session. Its time ends where the wait began (PlaySpans.close).
 * An app quit or account switch keeps its own reason (its own next-step
 * route). null = not waiting, use the status's props.
 */
export function waitingSpanEnd(waiting: boolean, props: SessionEndProps): SessionEndProps | null {
  if (!waiting) return null;
  if (props.reason === 'app_quit' || props.reason === 'account_switch') return null;
  return {
    reason: 'world_closed',
    rejoin_wait: true,
    ...(props.reason !== 'world_closed' ? { wait_end: props.error_class ?? props.reason } : {}),
  };
}
