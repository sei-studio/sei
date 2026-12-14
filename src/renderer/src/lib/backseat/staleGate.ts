/**
 * 261010 backseat staleness gate, renderer side. A line the companion said on
 * her own carries the capture time of the frame it was written from
 * (SpokenLineContext.ambientCapturedAt). Asked when the line arrives and again
 * as its clip reaches the playhead, this drops it when it is both old and the
 * screen has moved on (staleLineVerdict). It never looks at the words, and a
 * reply to the player never carries the field, so it is never asked about one.
 * Every drop is logged.
 *
 * 261204: it also drops such a line once the player has spoken since its
 * frame (`userSpokeAt`, the time of the newest user tick). Their words get
 * the next line, and a remark about the screen from before they spoke would
 * play ahead of that answer (in-app feedback: she kept talking about the
 * game while the player was asking her something). Typed or spoken alike.
 *
 * 261213b: and while the player holds the floor (`playerHasFloor`, their
 * voice is active or just stopped, playerFloor.ts). The line was written
 * before they started; played now it lands on top of them, and their answer
 * follows it (the comment-then-answer double in the QA passes).
 *
 * 261214: at the playhead it may also answer a number: hold the line that
 * many ms and ask again (the player's mic just opened, playerHoldMs).
 */
import { staleLineVerdict } from '../../../../shared/backseatIpc';

/**
 * 261213e (QA5 should-fix 5): a screen line whose frame is this old before
 * any of it has played is dropped, whatever the screen did. It waited behind
 * another line (her own long answer, usually), and the moment it was about
 * has passed: QA5 heard a cutscene line 9.9 s after its frame, 5 s after the
 * cutscene ended, and a death line 10.1 s late. Timing only, never the
 * words. A line that has started finishes: its later parts share its frame
 * time and are let through.
 */
export const QUEUED_LINE_MAX_AGE_MS = 6_000;
/** ...but only once the source has delivered a frame this much newer than
 *  the line's. A window that stalled, or repaints only on change, may hold
 *  one frame for many seconds; that frame is still the newest picture of the
 *  screen, and a line about it is no later than any other (r5 replay: the
 *  pause line on a stalled source was dropped at arrival, 9 s after its
 *  frame, with the game still paused). */
export const QUEUED_NEWER_FRAME_MS = 1_000;

/** Frame times of screen lines that have started playing (bounded). */
const startedFrames: number[] = [];
const STARTED_KEEP = 16;
function noteStarted(capturedAt: number): void {
  if (startedFrames.includes(capturedAt)) return;
  startedFrames.push(capturedAt);
  if (startedFrames.length > STARTED_KEEP) startedFrames.shift();
}

export function createStaleGate(
  text: string,
  capturedAt: number,
  deps: {
    sceneChangeSince: (at: number) => number | null;
    /** When the player last sent a line to this share, or null. */
    userSpokeAt?: () => number | null;
    /** 261213b: the player is talking or just stopped. */
    playerHasFloor?: (when: 'arrival' | 'playhead') => boolean;
    /** 261213e: when the source last delivered a frame, or null if unknown. */
    newestFrameAt?: () => number | null;
    /** 261214: ms a line at the playhead should wait because the player's
     *  mic only just opened (playerFloor.playheadHoldMs). */
    playerHoldMs?: () => number;
    now?: () => number;
    log?: (line: string) => void;
  },
): (when: 'arrival' | 'playhead', phase?: 'slot' | 'start') => boolean | number {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((l: string) => console.log(l));
  // 261214b (QA7): at the playhead the audio queue may ask twice: 'slot' when
  // an idle queue reaches the clip before its audio exists, 'start' when the
  // audio is here and it is about to be heard (AudioQueue opts.stale). The
  // same rule answers both; only 'start' (or no phase) counts the line as
  // started, so the mic-just-opened hold and the age rule still apply when
  // it is asked again at 'start'.
  return (when, phase) => {
    if (deps.playerHasFloor?.(when)) {
      log(`[backseat] line dropped at ${when}: the player is talking: "${text.slice(0, 60)}"`);
      return true;
    }
    const spokeAt = deps.userSpokeAt?.() ?? null;
    if (spokeAt !== null && spokeAt >= capturedAt) {
      log(
        `[backseat] line dropped at ${when}: the player spoke ${((spokeAt - capturedAt) / 1000).toFixed(1)}s ` +
          `after its frame, their answer goes first: "${text.slice(0, 60)}"`,
      );
      return true;
    }
    const age = now() - capturedAt;
    const delta = deps.sceneChangeSince(capturedAt);
    if (!staleLineVerdict(age, delta)) {
      const newest = deps.newestFrameAt?.() ?? null;
      const movedOn = newest === null || newest - capturedAt >= QUEUED_NEWER_FRAME_MS;
      if (age >= QUEUED_LINE_MAX_AGE_MS && movedOn && !startedFrames.includes(capturedAt)) {
        log(
          `[backseat] line dropped at ${when}: ${(age / 1000).toFixed(1)}s after its frame before any of it played: "${text.slice(0, 60)}"`,
        );
        return true;
      }
      if (when === 'playhead') {
        // 261214 (QA6 fix-next 6): the player's mic just opened. A line that
        // has not started waits until it is clear whether they are talking
        // (then it gives way above), instead of starting on top of them.
        const hold = startedFrames.includes(capturedAt) ? 0 : (deps.playerHoldMs?.() ?? 0);
        if (hold > 0) {
          log(`[backseat] line held at playhead ${hold}ms: the player's mic just opened: "${text.slice(0, 60)}"`);
          return hold;
        }
        if (phase !== 'slot') noteStarted(capturedAt);
      }
      return false;
    }
    log(
      `[backseat] stale line dropped at ${when}: ${(age / 1000).toFixed(1)}s after its frame, ` +
        `scene change ${delta === null ? 'unknown' : delta.toFixed(2)}: "${text.slice(0, 60)}"`,
    );
    return true;
  };
}
