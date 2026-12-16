/**
 * Who has the floor on a shared screen (261204, renderer side).
 *
 * In-app feedback (Resident Evil 2, Backseat on a call): when the player
 * spoke, the companion often went on about the game before answering. Two
 * mechanical causes, both fixed with this state:
 *   - an unprompted look (idle, gain jolt, content switch) could start while
 *     the player was mid-sentence, and its line then played over them or
 *     right after them, ahead of the answer. `holding()` says to skip or
 *     defer such a look while they talk and for a short tail after, which is
 *     where their words are still being transcribed.
 *   - a screen line already generated or queued when the player spoke still
 *     played first. `lastUserLineAt()` feeds the staleness gate, which drops
 *     a screen line whose frame is older than the player's newest line.
 *
 * The hold is bounded (PLAYER_HOLD_MAX_MS): on speakers the mic can hear the
 * game as speech for a long stretch, and that must not mute her. Pure and
 * clock-injected so it is tested without a capture.
 */

/** Longest a single stretch of speech can hold the screen looks back. */
export const PLAYER_HOLD_MAX_MS = 10_000;
/** After speech ends: the utterance is still being transcribed and sent. */
export const PLAYER_HOLD_TAIL_MS = 2_000;
/** A stretch with no line from the player this long after it closed had no words. */
export const PHANTOM_AFTER_MS = 5_000;
/** How far back the mic's record counts for telling a noisy room. */
export const NOISE_WINDOW_MS = 30_000;
/** Wordless stretches in that window that make the room noisy. */
export const NOISE_PHANTOMS = 2;
/** How long the mic must stay open before a screen line is dropped for it. */
export const TALK_MIN_MS = 600;
/** 261213d: at the playhead a screen line gives way sooner: the player has
 *  just started a sentence and the line would land on top of it. */
export const PLAYHEAD_TALK_MIN_MS = 400;
/** 261213d (QA4 must-fix 1): in a noisy room a stretch still holds the floor
 *  once it has run longer than this... */
export const NOISY_TALK_MIN_MS = 1_200;
/** ...and longer than the longest wordless stretch on record by this much. */
export const NOISY_TALK_MARGIN_MS = 300;

export interface PlayerFloor {
  /** The mic's voice activity opened (true) or closed (false). */
  setSpeaking(active: boolean): void;
  /** The player sent a line (spoken or typed) to this share. */
  noteUserLine(): void;
  /** The last stretch of voice activity turned out to have no words (a
   *  junk transcript, an echo): it ends the tail at once. */
  noteNoWords(): void;
  /** When that last happened, or null. Same clock as a tick's capturedAt. */
  lastUserLineAt(): number | null;
  /** True while an unprompted look should wait for the player. */
  holding(): boolean;
  /** True while the player is most likely saying something right now (the
   *  mic has been open `minMs`, or in a noisy room longer than its blips): a
   *  screen line not yet heard gives way to them. */
  talking(minMs?: number): boolean;
  /** 261213d: the player stopped talking a moment ago and their line is
   *  still being transcribed: a turn answering that moment is on its way. */
  awaitingLine(): boolean;
  /** The mic keeps opening with no words behind it (speakers, keyboard,
   *  squad chat): bare voice activity is not the player taking the floor. */
  noisy(): boolean;
  /** 261214: how long the mic has been open in the current stretch, or null
   *  while it is closed. */
  openForMs(): number | null;
}

interface Stretch {
  start: number;
  end: number | null;
  /** true: a line came of it; false: it had none; null: not known yet. */
  words: boolean | null;
}

/**
 * 261213d (QA4 must-fix 1): the noisy-room rule above made the floor go away
 * for the player too. Squad chat on speakers set `noisy()`, and from then on
 * a real five-second sentence held nothing, so a kill line landed in the
 * middle of it (3 of 4 noisy runs). The blips that make a room noisy are
 * short; a sentence is not. So in a noisy room a stretch still takes the
 * floor once it has run longer than every wordless stretch on record (plus
 * NOISY_TALK_MARGIN_MS, never under NOISY_TALK_MIN_MS). A mic that bleeds
 * long stretches raises that bar with it, so bleed still cannot mute her, and
 * the PLAYER_HOLD_MAX_MS cap stays.
 */

/**
 * 261213c (QA3 must-fix 1): voice activity alone is weak evidence. With the
 * game or a squad on speakers the mic opens every few seconds and no words
 * ever come of it; holding the looks for each opening (plus the tail) kept
 * her quiet through a whole match, kills, death and round included. So the
 * floor keeps a short record of what each opening turned into. A stretch
 * that led to a line from the player had words; one that did not by
 * PHANTOM_AFTER_MS after it closed (or that the transcript threw away as
 * junk) had none. Once NOISE_PHANTOMS wordless stretches sit in the last
 * NOISE_WINDOW_MS and they outnumber the ones with words, a short opening
 * no longer holds anything (261213d: a long one still does, see below): the
 * player still gets the floor the moment their
 * words arrive (their line supersedes any look, and the stale gate drops a
 * screen line from before it).
 */
export function createPlayerFloor(now: () => number = Date.now): PlayerFloor {
  let speakingSince: number | null = null;
  let quietSince: number | null = null;
  let lastLine: number | null = null;
  const stretches: Stretch[] = [];

  const resolve = (t: number): void => {
    for (const s of stretches) {
      if (s.words === null && s.end !== null && t - s.end >= PHANTOM_AFTER_MS) s.words = false;
    }
    while (stretches.length && t - stretches[0].start > NOISE_WINDOW_MS + PHANTOM_AFTER_MS) stretches.shift();
  };
  const noisy = (): boolean => {
    const t = now();
    resolve(t);
    let phantoms = 0;
    let spoken = 0;
    for (const s of stretches) {
      if (t - s.start > NOISE_WINDOW_MS) continue;
      if (s.words === false) phantoms++;
      else if (s.words === true) spoken++;
    }
    return phantoms >= NOISE_PHANTOMS && phantoms > spoken;
  };
  /** How long a stretch must run to hold the floor: 0 in a quiet room. */
  const floorBar = (): number => {
    if (!noisy()) return 0;
    const t = now();
    let longest = 0;
    for (const s of stretches) {
      if (s.words !== false || s.end === null || t - s.start > NOISE_WINDOW_MS) continue;
      longest = Math.max(longest, s.end - s.start);
    }
    return Math.max(NOISY_TALK_MIN_MS, longest + NOISY_TALK_MARGIN_MS);
  };

  return {
    setSpeaking(active) {
      const t = now();
      if (active) {
        if (speakingSince === null) {
          speakingSince = t;
          stretches.push({ start: t, end: null, words: null });
        }
        quietSince = null;
      } else if (speakingSince !== null) {
        // The tail only follows speech that was still inside the hold, and
        // in a noisy room only a stretch long enough to have been them.
        const held = t - speakingSince;
        quietSince = held < PLAYER_HOLD_MAX_MS && held >= floorBar() ? t : null;
        speakingSince = null;
        const last = stretches[stretches.length - 1];
        if (last && last.end === null) last.end = t;
      }
    },
    noteUserLine() {
      const t = now();
      lastLine = t;
      // Their line is out: main has the floor for the answer from here.
      quietSince = null;
      // Every opening it could have come from had words (a sentence the mic
      // split at a pause is several stretches).
      for (const s of stretches) {
        if (s.words !== false && (s.end === null || t - s.end < PHANTOM_AFTER_MS + PLAYER_HOLD_TAIL_MS)) s.words = true;
      }
    },
    noteNoWords() {
      quietSince = null;
      for (let i = stretches.length - 1; i >= 0; i--) {
        const s = stretches[i];
        if (s.end === null) continue;
        if (s.words === null) s.words = false;
        break;
      }
    },
    lastUserLineAt: () => lastLine,
    holding() {
      const t = now();
      if (speakingSince !== null) {
        const held = t - speakingSince;
        return held >= floorBar() && held < PLAYER_HOLD_MAX_MS;
      }
      return quietSince !== null && t - quietSince < PLAYER_HOLD_TAIL_MS;
    },
    talking(minMs = TALK_MIN_MS) {
      if (speakingSince === null) return false;
      const held = now() - speakingSince;
      return held >= Math.max(minMs, floorBar()) && held < PLAYER_HOLD_MAX_MS;
    },
    awaitingLine() {
      return quietSince !== null && now() - quietSince < PLAYER_HOLD_TAIL_MS;
    },
    noisy,
    openForMs: () => (speakingSince === null ? null : now() - speakingSince),
  };
}

/**
 * 261213d (QA4 must-fix 4): whether a screen line not yet heard gives way to
 * the player, asked by the stale gate on arrival and again at the playhead.
 * It gives way while they are talking (sooner at the playhead, where it would
 * land on top of them), and while the sentence they just finished is still
 * being transcribed: their turn is about to answer the same moment, and the
 * line would be the first half of a double reply (a kill remarked on, then
 * remarked on again in the answer to "did you see that").
 */
export function screenLineGivesWay(floor: PlayerFloor, when: 'arrival' | 'playhead'): boolean {
  return floor.talking(when === 'playhead' ? PLAYHEAD_TALK_MIN_MS : TALK_MIN_MS) || floor.awaitingLine();
}

/** 261214: a held line is asked again this long after the bar would decide. */
export const PLAYHEAD_HOLD_STEP_MS = 60;

/**
 * 261214 (QA6 fix-next 6): how long a screen line that has reached the
 * playhead, unheard, waits before it starts: the mic opened less than
 * PLAYHEAD_TALK_MIN_MS ago, so it is not yet known whether the player is
 * talking. screenLineGivesWay only answers once the mic has been open that
 * long, so a line arriving in that gap started right on top of them (QA6
 * teamfeed: two round-won lines began 0.0-0.2 s after the player did). Held,
 * it is asked again when the bar decides: dropped if they are talking,
 * played if the mic closed (a cough, a click). Never in a noisy room, where
 * bare voice activity holds nothing.
 */
export function playheadHoldMs(floor: PlayerFloor): number {
  const open = floor.openForMs();
  if (open === null || open >= PLAYHEAD_TALK_MIN_MS || floor.noisy()) return 0;
  return PLAYHEAD_TALK_MIN_MS - open + PLAYHEAD_HOLD_STEP_MS;
}
