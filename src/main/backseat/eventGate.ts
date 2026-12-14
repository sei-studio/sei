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
import {
  EVENT_DEFER_MAX_MS,
  eventCapWaitMs,
  eventGapAfter,
  EVENT_LINES_MAX,
  EVENT_WINDOW_MS,
  MIN_SPEAK_GAP_MS,
  quietExtraMs,
  type BackseatTick,
  type EventCapClass,
  type EventLineMark,
  type SpokenLineKind,
} from '../../shared/backseatIpc';

type GateTick = Pick<BackseatTick, 'kind' | 'joltReason' | 'fastSwitch' | 'bigSwitch' | 'eventBig' | 'eventGain'>;

const isFastSwitch = (tick: GateTick): boolean => tick.joltReason === 'switch' && tick.fastSwitch === true;
/** 261213c (QA3 R3): a change on the full dwell that is news, not scenery
 *  (switchDwell.isBigChange). */
const isBigSwitch = (tick: GateTick): boolean => tick.joltReason === 'switch' && tick.bigSwitch === true;

export function isEventTick(tick: GateTick): boolean {
  if (tick.kind !== 'jolt') return false;
  return tick.joltReason === 'gain' || tick.joltReason === 'hud' || isFastSwitch(tick) || isBigSwitch(tick);
}

/**
 * 261213b (second QA pass): whether an event line counts toward
 * EVENT_LINES_MAX. A hard cut does not: a card game's hover highlight used
 * the cap up and the victory screen after it went unremarked (0/3). A cut is
 * rare by construction (switchDwellFor needs 10 s of calm before it).
 */
export function countsTowardEventCap(tick: GateTick): boolean {
  return isEventTick(tick) && !isFastSwitch(tick);
}

/**
 * 261213c (QA3 must-fix 2): how many recent event lines a tick may find and
 * still go ahead. Subtitles, tooltips and pickup toasts used the allowance up
 * and the death or the new quest behind them was turned away. A small event
 * (a sound, a HUD change that is not a banner) may use all but the last
 * slot; that one is kept for a banner (eventBig) or a scene change
 * (bigSwitch). A hard cut does not count at all.
 */
export function eventLineLimit(tick: GateTick): number {
  return eventCapClass(tick) === 'banner' ? EVENT_LINES_MAX : EVENT_LINES_MAX - 1;
}

/**
 * 261214 (QA6 fix-next 2): which allowance an event tick draws on
 * (eventCapWaitMs). A banner or a scene change, a loud moment (a gain look,
 * or a HUD look whose burst took in one), or a small HUD change.
 */
export function eventCapClass(tick: GateTick): EventCapClass {
  if ((tick.joltReason === 'hud' && tick.eventBig === true) || isBigSwitch(tick)) return 'banner';
  if (tick.joltReason === 'gain' || (tick.joltReason === 'hud' && tick.eventGain === true)) return 'big';
  return 'small';
}

/**
 * 261213d (QA4 must-fix 3): an event that is news on its own (a loud moment,
 * a banner, a hard cut, a scene change), as against a small HUD change (a
 * corner toast, a counter ticking). It may come EVENT_SPEAK_GAP_MS after her
 * last line instead of MIN_SPEAK_GAP_MS.
 */
export function isBigEvent(tick: GateTick): boolean {
  if (!isEventTick(tick)) return false;
  return (
    tick.joltReason === 'gain' ||
    (tick.joltReason === 'hud' && (tick.eventBig === true || tick.eventGain === true)) ||
    isFastSwitch(tick) ||
    isBigSwitch(tick)
  );
}

/** How long an event tick waits after her last line (eventGapAfter). 261213e:
 *  a big event supersedes a small event line or an idle remark, waits the
 *  short gap after a reply, and the base gap after another big event. */
export function eventGapMs(tick: GateTick, lastLine: SpokenLineKind): number {
  return eventGapAfter(isBigEvent(tick), lastLine);
}

/** 261213e: what kind of line a tick's turn speaks (eventGapAfter). */
/**
 * 261214 (QA6 fix-next 1): whether this tick's line may cut in on her own
 * older line (SpokenLineContext.cutIn). A loud moment or a banner: a kill, a
 * death, a round won or lost, which is gone in seconds. Not a switch, even a
 * big one: the player made it or the scene changed, and the replay showed a
 * switch line breaking into her answer to talk about an alt-tabbed chat.
 */
export function cutsIn(tick: GateTick): boolean {
  return isBigEvent(tick) && tick.kind === 'jolt' && tick.joltReason !== 'switch';
}

export function spokenLineKind(tick: GateTick): SpokenLineKind {
  if (tick.kind === 'user' || tick.kind === 'start') return 'reply';
  if (isBigEvent(tick)) return 'bigEvent';
  return isEventTick(tick) ? 'event' : 'other';
}

/** `busy`: refused only for time, so the same event may be sent again soon:
 *  inside the base gap, or (261213c) capped while a slot frees up within
 *  EVENT_DEFER_MAX_MS (the renderer keeps an event that long). */
export type GapVerdict = { ok: true } | { ok: false; why: string; busy: boolean };

/**
 * Whether a non-user tick may take a turn now. `eventLineTimes` holds the
 * recent event ticks that produced a spoken line (any order; old ones are
 * ignored). 261214: each one says whether it was a big event
 * (EventLineMark); a bare time counts as big (eventCapWaitMs).
 */
export function speakGapVerdict(
  tick: GateTick,
  now: number,
  lastSpokeAt: number,
  unansweredLines: number,
  eventLineTimes: ReadonlyArray<EventLineMark | number>,
  /** 261213e: what her last line was. Defaults to what eventLineTimes says
   *  (a logged event line at or after it: a big one, else an ordinary line). */
  lastLine?: SpokenLineKind,
): GapVerdict {
  if (tick.kind === 'user') return { ok: true };
  const since = now - lastSpokeAt;
  if (isEventTick(tick)) {
    const at = (l: EventLineMark | number): number => (typeof l === 'number' ? l : l.at);
    const last: SpokenLineKind =
      lastLine ?? (lastSpokeAt > 0 && eventLineTimes.some((l) => at(l) >= lastSpokeAt) ? 'bigEvent' : 'other');
    const eventGap = eventGapMs(tick, last);
    if (since < eventGap) {
      return { ok: false, why: `spoke ${(since / 1000).toFixed(1)}s ago, event gap ${eventGap / 1000}s`, busy: true };
    }
    if (!countsTowardEventCap(tick)) return { ok: true };
    const cls = eventCapClass(tick);
    const freesIn = eventCapWaitMs(eventLineTimes, now, cls);
    if (freesIn > 0) {
      const recent = eventLineTimes.filter((l) => now - at(l) < EVENT_WINDOW_MS);
      const big = recent.filter((l) => typeof l === 'number' || l.big).length;
      return {
        ok: false,
        why:
          `${recent.length} event lines (${big} big) in the last ${EVENT_WINDOW_MS / 1000}s ` +
          `(${cls} limit ${eventLineLimit(tick)}, frees in ${(freesIn / 1000).toFixed(1)}s)`,
        busy: freesIn <= EVENT_DEFER_MAX_MS,
      };
    }
    return { ok: true };
  }
  const gapMs = MIN_SPEAK_GAP_MS + quietExtraMs(unansweredLines);
  if (since < gapMs) {
    return { ok: false, why: `spoke ${(since / 1000).toFixed(1)}s ago, gap ${(gapMs / 1000).toFixed(0)}s, ${unansweredLines} unanswered`, busy: false };
  }
  return { ok: true };
}

/** Keep the event-line log short: drop entries past the window. */
export function pruneEventLines<T extends EventLineMark | number>(lines: T[], now: number): T[] {
  return lines.filter((l) => now - (typeof l === 'number' ? l : l.at) < EVENT_WINDOW_MS);
}
