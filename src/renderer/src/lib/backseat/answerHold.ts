/**
 * 261215 (backseat QA8): a screen look that could only be heard after her
 * answer to the player is held instead of written and thrown away.
 *
 * An answer to the player is never cut (audioQueue: only an `unprompted`
 * clip can be cut in on), and a screen line that has not started
 * QUEUED_LINE_MAX_AGE_MS after its frame is dropped (staleGate). Answers run
 * 10 to 13 s, so an event look taken while one played was a paid model call
 * whose line was always dropped unheard, and a big moment in that stretch
 * (QA8: a loud DETECTED banner in a stealth game in 3 of 3 runs, a WRONG
 * banner in a quiz in 2 of 3) was never reacted to at all.
 *
 * Now, before an event look is taken, `defer` asks whether a line written
 * from it could start before it goes stale. It cannot when the player's turn
 * is still being answered (`userTurnStarted`: the line is out and no answer has
 * been queued yet) or the answer has ANSWER_DEFER_LEFT_MS or more left to
 * play (`answerLeftMs`, AudioQueue.answerLeftMs). Then:
 *   - a banner (a burst whose HUD fire read as a banner across the screen,
 *     with or without a loud moment: eventLooks.burstCapClass 'banner') is
 *     HELD. About FOLLOW_UP_LEAD_MS before the answer ends, one fresh look
 *     is taken (`onFollowUp`), so her line comes right after the answer and
 *     is about the screen as it is then. Its note says the thing appeared
 *     while she was answering and lets her pass when it is over.
 *   - anything else is skipped: no look, no model call. Its line would have
 *     been dropped at the playhead anyway, and a sound or a corner change
 *     leaves nothing on screen for a later look to find.
 * At most one moment is held: more banners during the same answer fold into
 * it, so an answer is followed by one look at most (while one is held, any
 * other look, an event, an idle look or a scene switch, is folded into it or
 * not taken). It is never taken when
 * the player has spoken since the moment (their turn has its own picture and
 * answers it), and it waits while they hold the floor. It is dropped when
 * the moment is FOLLOW_UP_MAX_AGE_MS old by the time the answer ends.
 *
 * Pure over injected clocks and probes, so it is tested offline.
 */
import { QUEUED_LINE_MAX_AGE_MS } from './staleGate';
import { burstCapClass, type EventLookInfo, type EventLookReason } from './eventLooks';
import { EVENT_RETRY_MS } from '../../../../shared/backseatIpc';

/** A look now is held when the answer has at least this long left: its line
 *  would start about then, past QUEUED_LINE_MAX_AGE_MS after its frame once
 *  the grid's own age and the estimate's error are counted. */
export const ANSWER_DEFER_LEFT_MS = QUEUED_LINE_MAX_AGE_MS - 1_000;
/** The held look is taken when the answer has about this long left, about a
 *  look's round trip (STT flush, grid, model), so the line lands as the
 *  answer ends rather than a round trip after it. */
export const FOLLOW_UP_LEAD_MS = 2_500;
/** A moment older than this when the answer ends is let go. */
export const FOLLOW_UP_MAX_AGE_MS = 20_000;
/** After the player's line is sent, how long its answer may take to reach
 *  the audio queue before the queue alone is believed again (a turn that
 *  failed or said nothing). QA8 reply latency: median 3.6 s, max 6.5 s. */
export const ANSWER_PENDING_MAX_MS = 8_000;
/** How often a held moment checks the answer. */
export const ANSWER_POLL_MS = 250;
/** How many times a follow-up main turned away for time ('busy': its speak
 *  gap after the answer, or a turn in flight) is tried again, EVENT_RETRY_MS
 *  apart. A busy answer costs no model call. */
export const FOLLOW_UP_MAX_TRIES = 6;

export interface HeldMoment {
  reason: EventLookReason;
  /** The newest trigger of the moment (the burst's eventAt): the player
   *  speaking after it and the max age are counted from here. */
  eventAt: number;
  /** The first trigger folded in: when the thing appeared (the note's "about
   *  N seconds ago"). */
  firstAt: number;
  info: EventLookInfo;
  /** Follow-up looks main already turned away for time. */
  tries: number;
}

export type DeferVerdict = 'look' | 'held' | 'skipped';

export interface AnswerHold {
  /** Before an event look: 'look' to take it now, 'held' when it became the
   *  follow-up, 'skipped' when it should not be taken at all. */
  defer(reason: EventLookReason, eventAt: number, info: EventLookInfo): DeferVerdict;
  /** True when a line from a look taken now could not start before it went
   *  stale behind her answer. */
  blocksLook(): boolean;
  /** The follow-up's tick came back busy: hold it again (bounded). */
  retry(m: HeldMoment): void;
  /** The player's line is being sent: until its answer reaches the audio
   *  queue (or ANSWER_PENDING_MAX_MS), a look now would play behind it. */
  userTurnStarted(): void;
  /** The send finished; `sent` false = nothing went to main, no answer comes.
   *  (main answers a non-start tick fire and forget, so the send usually
   *  resolves long before the answer exists.) */
  userTurnEnded(sent: boolean): void;
  /** Drop the held moment (the player spoke, a pause, a stop). */
  cancel(): void;
  held(): HeldMoment | null;
}

/** Only a banner is followed up (see the header). */
export function followsUp(reason: EventLookReason, info: Pick<EventLookInfo, 'big' | 'gain'>): boolean {
  return burstCapClass({ reason, big: info.big, gain: info.gain === true }) === 'banner';
}

export function createAnswerHold(opts: {
  /** AudioQueue.answerLeftMs for this companion; null = no answer queued. */
  answerLeftMs: () => number | null;
  /** When the player last sent a line (playerFloor.lastUserLineAt). */
  lastUserLineAt: () => number | null;
  /** The player is talking (playerFloor.holding). */
  playerHolding: () => boolean;
  /** How long until main would take a big event tick (its speak gap after
   *  her last line, mirrored). The follow-up waits it out instead of being
   *  turned away. (Until 261216 main answered event ticks fire and forget
   *  and a 'busy' never came back in the app; it is pushed back now, T698,
   *  and retry() takes it, but waiting first is still cheaper.) */
  gapLeftMs?: () => number;
  onFollowUp: (m: HeldMoment, agoMs: number) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  log?: (line: string) => void;
}): AnswerHold {
  const now = opts.now ?? Date.now;
  const setT: (fn: () => void, ms: number) => unknown = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT: (id: unknown) => void = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const log = opts.log ?? (() => {});
  /** When the player's line went out, until its answer shows in the queue. */
  let pendingSince: number | null = null;
  let moment: HeldMoment | null = null;
  let timer: unknown = null;

  /** How long until a line from a look now could start: Infinity while the
   *  answer is still being written. */
  const leftMs = (): number => {
    const q = opts.answerLeftMs();
    if (pendingSince !== null) {
      if (q !== null || now() - pendingSince >= ANSWER_PENDING_MAX_MS) pendingSince = null;
      else return Infinity;
    }
    return q ?? 0;
  };

  const stopTimer = (): void => {
    if (timer !== null) clearT(timer);
    timer = null;
  };
  const check = (): void => {
    timer = null;
    const m = moment;
    if (!m) return;
    const t = now();
    const spoke = opts.lastUserLineAt();
    if (spoke !== null && spoke >= m.eventAt) {
      log('follow-up dropped: the player spoke since the moment');
      moment = null;
      return;
    }
    const left = leftMs();
    // When the look would be taken (as soon as the answer is close to its
    // end); while the answer is still being written, now.
    const lookAt = left === Infinity ? t : t + Math.max(0, left - FOLLOW_UP_LEAD_MS);
    if (lookAt - m.eventAt > FOLLOW_UP_MAX_AGE_MS) {
      log(`follow-up dropped: the moment would be over ${FOLLOW_UP_MAX_AGE_MS / 1000}s old`);
      moment = null;
      return;
    }
    if (left > FOLLOW_UP_LEAD_MS || opts.playerHolding() || (opts.gapLeftMs?.() ?? 0) > 0) {
      timer = setT(check, ANSWER_POLL_MS);
      return;
    }
    moment = null;
    log(`follow-up look: a banner ${((t - m.firstAt) / 1000).toFixed(1)}s ago, during her answer`);
    opts.onFollowUp(m, t - m.firstAt);
  };
  const hold = (m: HeldMoment, delayMs = ANSWER_POLL_MS): void => {
    if (moment) {
      // One follow-up per answer: a second banner folds into the first.
      moment = {
        reason: m.reason === 'hud' || moment.reason === 'hud' ? 'hud' : m.reason,
        eventAt: Math.max(moment.eventAt, m.eventAt),
        firstAt: Math.min(moment.firstAt, m.firstAt),
        info: {
          big: moment.info.big || m.info.big,
          gain: moment.info.gain === true || m.info.gain === true,
          blocks: [...new Set([...moment.info.blocks, ...m.info.blocks])],
        },
        tries: Math.max(moment.tries, m.tries),
      };
    } else moment = m;
    if (timer === null) timer = setT(check, delayMs);
  };

  return {
    // A held moment blocks too: its look is the one look after this answer.
    blocksLook: () => moment !== null || leftMs() >= ANSWER_DEFER_LEFT_MS,
    defer(reason, eventAt, info) {
      const left = leftMs();
      if (left < ANSWER_DEFER_LEFT_MS && !moment) return 'look';
      const why = moment
        ? 'a look is already held for the end of her answer'
        : left === Infinity
          ? 'her answer is still being written'
          : `her answer has ${(left / 1000).toFixed(1)}s left`;
      if (!followsUp(reason, info)) {
        log(`${reason} look skipped: ${why}, its line would go stale before it could play`);
        return 'skipped';
      }
      log(`${reason} banner held for after her answer: ${why}`);
      hold({ reason, eventAt, firstAt: eventAt, info, tries: 0 });
      return 'held';
    },
    retry(m) {
      if (m.tries + 1 >= FOLLOW_UP_MAX_TRIES) {
        log('follow-up dropped: turned away too often');
        return;
      }
      hold({ ...m, tries: m.tries + 1 }, EVENT_RETRY_MS);
    },
    userTurnStarted() {
      pendingSince = now();
    },
    userTurnEnded(sent) {
      if (!sent) pendingSince = null;
    },
    cancel() {
      stopTimer();
      moment = null;
    },
    held: () => moment,
  };
}
