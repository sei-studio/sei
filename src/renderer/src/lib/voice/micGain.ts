/**
 * Turning up a quiet microphone (270102, T916).
 *
 * Speech has to pass a fixed level to count (dictation.ts START_RMS_FLOOR).
 * Some microphones put an ordinary voice under it: the call never hears those
 * players, or only their loud syllables. The browser's own gain control stays
 * off (it turns up the room and her echo between sentences, 260706). This one
 * moves only on the player's own voice and holds still otherwise, so a quiet
 * mic reads like an ordinary one and every level in dictation.ts means what
 * it meant. It never turns a microphone down, and an ordinary one gets 0.
 *
 * What it learns from:
 *   - a finished line of the player that came back with WORDS, outside her
 *     lines and outside a screen share (never noise, never her voice);
 *   - on a microphone nobody has been heard on yet, a VOICE that stays under
 *     the level twice within a minute (createQuietVoice). That is a guess: it
 *     opens the gate once, and without words behind it it is taken back.
 *     Soon after her line it may be her from the speakers, so one echo verdict
 *     ends that, and it takes three answers to be remembered.
 *     Once a player was heard on a microphone this never runs on it again, so
 *     a television in the room is not turned up for somebody who is silent.
 *
 * Somebody near the microphone is louder than anything else it learned from,
 * so a clearly louder line replaces what was learned at once.
 *
 * The sensitivity slider counts first: what a player already gained by raising
 * it, the gain leaves out. Both together would let a television in that was
 * shut out before. Past the gain's limit the slider still helps.
 *
 * Kept per device on this computer (localStorage): the level, nothing else.
 */

/** A player's level is the loud half of their line, dBFS. */
export const QUIET_DB = -34;
/** Where a quiet one is brought. An ordinary headset reads about -26. */
const TARGET_DB = -30;
export const GAIN_MAX_DB = 18;
/** A change smaller than this is not worth moving for. */
const STEP_DB = 2;
/** Lines the level is the median of, and how many it takes to turn up. */
const KEEP = 6;
const ENOUGH = 2;
/** This much louder than what was learned is somebody else: the player. */
const LOUDER_DB = 6;
/** Guesses in a row with no words behind them before it stops guessing. */
const GUESSES = 3;
const GUESS_WORDLESS = 2;
/** Answers right after her line that prove a guess. One can be a scrap of her
 *  voice from late speakers that read as somebody else's words. */
const QUICK_ENOUGH = 3;

const RUN_MS = 400;
const RUN_WINDOW_MS = 60_000;
/** A voice stands this far over the room, and never under this level. */
const OVER_FLOOR = 1.5;
const BAR_MIN = 0.0015;
/** Of a 128 ms frame, how much must be voiced for the frame to count. */
const FRAME_VOICED_MS = 64;

export const dbfs = (rms: number): number => 20 * Math.log10(Math.max(rms, 1e-6));

/** The noise floor a call starts from, before it has heard the room. */
export const NOISE_FLOOR_START = 0.008;
/** The floor once the microphone is turned up by another factor. Early in a
 *  call it is still mostly the value it starts from, which says nothing about
 *  this room: turned up, it would shut the voice out. */
export const floorAfterGain = (floor: number, by: number): number =>
  by > 1 ? Math.min(floor * by, Math.max(floor, NOISE_FLOOR_START)) : floor * by;

const median = (x: readonly number[]): number => [...x].sort((a, b) => a - b)[(x.length - 1) >> 1];

/** The loud half of some frame levels, in dBFS. */
export function loudHalfDb(rms: readonly number[]): number {
  const top = [...rms].sort((a, b) => b - a).slice(0, Math.ceil(rms.length / 2));
  return top.length ? dbfs(Math.sqrt(top.reduce((a, v) => a + v * v, 0) / top.length)) : dbfs(0);
}

export interface VoiceFrame {
  rms: number;
  ms: number;
  noiseFloor: number;
  /** Voiced time in the frame over a level (dictation.ts voicedMsOf). */
  voicedMs: (bar: number) => number;
}

/** Stretches of a voice too quiet to count as speech. Every level is the
 *  microphone's own, before any gain. */
export function createQuietVoice() {
  let run: number[] = [];
  let runMs = 0;
  let gap = false;
  let done = false;
  let runs: Array<{ at: number; db: number }> = [];
  const over = (): void => {
    run = [];
    runMs = 0;
    gap = false;
    done = false;
  };
  return {
    /** The levels of the stretches of the last minute, when this frame
     *  completed one. `early`: her voice may still be in the room, so a
     *  stretch is not complete before that is over. */
    note(f: VoiceFrame, now: number, early = false): number[] | null {
      const bar = Math.max(BAR_MIN, f.noiseFloor * OVER_FLOOR);
      if (!(f.rms >= bar && f.voicedMs(bar) >= FRAME_VOICED_MS)) {
        if (gap) over();
        else gap = true; // one frame between two syllables
        return null;
      }
      gap = false;
      run.push(f.rms);
      runMs += f.ms;
      if (done || early || runMs < RUN_MS) return null;
      done = true;
      const db = loudHalfDb(run);
      if (db >= QUIET_DB) return null;
      runs = [...runs.filter((r) => now - r.at < RUN_WINDOW_MS), { at: now, db }];
      return runs.map((r) => r.db);
    },
    /** Her line, a share, a mute: what was heard so far is not one stretch. */
    cut: over,
  };
}

export type MicGain = ReturnType<typeof createMicGain>;

/** `saved`: the level learned on this device before, or null. `gateScale`: the
 *  slider's factor on the speech level (micPrefs.ts micGateScale). */
export function createMicGain(opts: { saved: number | null; gateScale?: number; onLearned?: (db: number) => void }) {
  /** What the slider already gives, dB (0 or less). */
  const sliderDb = (scale: number): number => Math.min(0, dbfs(scale));
  let slider = sliderDb(opts.gateScale ?? 1);
  let levels: number[] = opts.saved === null ? [] : Array<number>(ENOUGH).fill(opts.saved);
  let guess: number | null = null;
  let guesses = 0;
  let wordless = 0;
  let quickLines = 0;
  /** Her voice was taken for a quiet player here: no more guesses so soon
   *  after her lines. */
  let sheIsHeard = false;
  let gain = 0;

  const gainFor = (db: number): number =>
    db < QUIET_DB + slider ? Math.min(GAIN_MAX_DB, Math.round(TARGET_DB + slider - db)) : 0;
  const settle = (): void => {
    const next = levels.length >= ENOUGH ? gainFor(median(levels)) : guess !== null ? gainFor(guess) : 0;
    if (next === 0 || gain === 0 || Math.abs(next - gain) >= STEP_DB) gain = next;
  };
  settle();

  return {
    /** What to turn the microphone up by now, dB. */
    db: (): number => gain,
    /** The slider moved. */
    setGateScale(scale: number): void {
      slider = sliderDb(scale);
      settle();
    },
    /** Nobody has been heard on this microphone: a quiet voice may be them. */
    unknown: (): boolean => levels.length === 0 && guess === null && guesses < GUESSES,
    /** createQuietVoice's stretches. True: turned up, to hear whether that is
     *  the player. */
    quietVoice(dbs: readonly number[]): boolean {
      if (levels.length || guess !== null || guesses >= GUESSES || dbs.length < ENOUGH) return false;
      guess = median(dbs);
      guesses += 1;
      wordless = 0;
      quickLines = 0;
      settle();
      return gain > 0;
    },
    /** A line of the player came back with words; its own level. `sure`: long
     *  enough after her last line that it can not be her from the speakers.
     *  One that may be only ever turns the microphone down; QUICK_ENOUGH of
     *  them prove a guess right as it stands. */
    words(line: number, sure = true): void {
      const db = !sure && guess !== null ? Math.max(line, guess) : line;
      if (!sure && gainFor(db) > gain) return;
      if (!sure && guess !== null && !levels.length) {
        wordless = 0;
        quickLines += 1;
        if (quickLines < QUICK_ENOUGH) return;
      }
      if (guess !== null) guess = db; // it was the player
      const known = levels.length ? median(levels) : null;
      levels = known !== null && db > known + LOUDER_DB ? Array<number>(ENOUGH).fill(db) : [...levels, db].slice(-KEEP);
      settle();
      opts.onLearned?.(median(levels));
    },
    /** A line came back with no words. */
    wordless(): void {
      if (guess === null || levels.length) return;
      wordless += 1;
      if (wordless < GUESS_WORDLESS) return;
      guess = null;
      settle();
    },
    /** A line was her own voice from the speakers. */
    echo(): void {
      if (guess === null || levels.length) return;
      guess = null;
      sheIsHeard = true;
      settle();
    },
    /** Whether a voice soon after her line may be guessed to be the player. */
    quick: (): boolean => !sheIsHeard,
    /** The level learned, or null. */
    level: (): number | null => (levels.length ? median(levels) : null),
  };
}

// ── what was learned, per device ────────────────────────────────────────────
const KEY = 'sei.micLevel';
const DEVICES_MAX = 8;

/** One device, as a short number: no device name is stored. "default" alone
 *  would mean another microphone tomorrow, its label names the real one. */
export function micKeyOf(track: MediaStreamTrack | undefined): string | null {
  const id = track?.getSettings?.().deviceId;
  if (!id) return null;
  let h = 5381;
  for (const c of `${id}|${track.label ?? ''}`) h = (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

function readAll(): Array<[string, number]> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v)
      ? v.filter((e): e is [string, number] => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1]))
      : [];
  } catch {
    return [];
  }
}

export function savedMicLevel(key: string | null): number | null {
  return (key && readAll().find(([k]) => k === key)?.[1]) || null;
}

export function saveMicLevel(key: string | null, db: number): void {
  if (!key) return;
  try {
    localStorage.setItem(KEY, JSON.stringify([[key, Math.round(db)], ...readAll().filter(([k]) => k !== key)].slice(0, DEVICES_MAX)));
  } catch {
    /* learned again next time */
  }
}
