/**
 * Is the player's microphone giving this call anything (261228, T853)?
 *
 * Some players are never heard on a call, and most of those never even open
 * the speech level. The likely cause is a silent or wrong default device,
 * which looks like nothing at all to them. This decides when to say so, and
 * counts what the mic did for voice_call_ended
 * (shared/callMic.ts). Pure bookkeeping on a passed-in clock; the timers, the
 * listen on the raw device and the screen live in callMic.ts.
 *
 * NO SIGNAL (shown). Twenty seconds unmuted in which no frame came or every
 * one was digital zero, with no speech from this device. Our own noise
 * suppression can turn a quiet room into exact zeros, so that alone proves
 * nothing: the same device is then listened to for two seconds with every
 * processing step off, and only zeros there show the line. A listen that
 * cannot open shows nothing. One listen and one line per opened device, so a
 * quiet listener is never asked about twice.
 *
 * TELLING THE COMPANION takes more than that. A noise gate (Krisp, NVIDIA
 * Broadcast) gives exact zeros on the raw device too while its owner says
 * nothing, so she is told only once the line has stood for NOTE_AFTER_MS with
 * no sound and no answer to it of any kind.
 *
 * TOO QUIET (counted, not shown). Three voiced stretches of 400 ms or more
 * within a minute that stay under the speech level, while she is silent,
 * nothing is shared and nothing has opened speech in the call.
 */
import type { CallMicReport, MicDeviceKind, MicHintAction, MicLevel, MicMissing, MicPeak, MicProbe } from '@shared/callMic';
import { QUIET_DB } from './micGain';

export const NO_SIGNAL_MS = 20_000;
/** A device change with this long without a sound opens the mic again. */
export const FLAT_REOPEN_MS = 5_000;
/** How long the line stands unanswered before the companion is told. */
export const NOTE_AFTER_MS = 120_000;
/** A gap between ticks this long is a computer that slept, not a dead mic.
 *  The app's window is never throttled in the background (windowChrome.ts). */
const TICK_GAP_MS = 5_000;
const VERY_LOW_PEAK = 0.003;
/** dictation.ts START_RMS_FLOOR: the default speech level in a quiet room. */
const SPEECH_PEAK = 0.012;

const QUIET_RUN_MS = 400;
const QUIET_RUNS = 3;
const QUIET_WINDOW_MS = 60_000;
/** A voice stands this far over the room, and never under this level. */
const QUIET_OVER_FLOOR = 1.5;
const QUIET_BAR_MIN = 0.0015;
/** Of a 128 ms frame, how much must be voiced for the frame to count. */
const QUIET_FRAME_VOICED_MS = 64;

export interface MicFrame {
  rms: number;
  ms: number;
  /** Her audio is playing: this may be her voice, not the player's. */
  hold: boolean;
  /** The level that opens speech right now, and the room under it. */
  openLevel: number;
  noiseFloor: number;
  /** Voiced time in the frame over a level (dictation.ts voicedMsOf). */
  voicedMs: (bar: number) => number;
}

const levelClass = (db: unknown): MicLevel =>
  typeof db !== 'number' ? 'unknown' : db >= -18 ? 'loud' : db >= QUIET_DB ? 'normal' : db >= QUIET_DB - 10 ? 'quiet' : 'very_quiet';

interface Slice {
  since: number;
  mutedBase: number;
  frames: boolean;
  nonzero: boolean;
  peak: number;
  segments: number;
  transcripts: number;
  lines: number;
  noWords: number;
  mutes: number;
  probe: MicProbe;
  hint: boolean;
  action: MicHintAction;
  heardAfterHint: boolean;
  quiet: boolean;
  told: boolean;
  reopened: number;
  missing: MicMissing | null;
  foundLater: boolean;
  typed: boolean;
  lost: boolean;
}

export type MicHealth = ReturnType<typeof createMicHealth>;

export function createMicHealth(opts: { muted: boolean; device: MicDeviceKind; now: number }) {
  const slices = new Map<string, Slice>();
  const each = (fn: (s: Slice) => void): void => slices.forEach(fn);

  let live = false;
  let muted = opts.muted;
  let mutedSince: number | null = muted ? opts.now : null;
  let mutedTotal = 0;
  let device = opts.device;
  /** The last moment that speaks for the mic: a sound, or the clock's start. */
  let clearAt = opts.now;
  let lastTick = opts.now;
  /** This opening of the device: it opened speech / was listened to raw. */
  let deviceSpoke = false;
  let probed = false;
  let hint = false;
  let dismissed = false;
  let spoke = false;
  let heard = false;
  /** The player answered in a way that keeps the companion out of it. */
  let keepQuiet = false;
  /** Since when the line stands with no answer; null when there is nothing to
   *  tell the companion. */
  let standing: number | null = null;
  /** A turn that carries the note is out. */
  let telling = false;
  let told = false;
  /** 270101 (T912): the call has no mic; there is nothing to judge until one opens. */
  let missing: MicMissing | null = null;

  let runMs = 0;
  let runGap = false;
  let runs: number[] = [];
  let quiet = false;

  const mutedMs = (now: number): number => mutedTotal + (mutedSince === null ? 0 : now - mutedSince);

  /** Nothing before `now` counts as silence. */
  function restart(now: number): void {
    clearAt = now;
    if (standing !== null) standing = now;
  }

  function noteQuiet(f: MicFrame, now: number): void {
    const bar = Math.max(QUIET_BAR_MIN, f.noiseFloor * QUIET_OVER_FLOOR);
    const voiced = f.rms >= bar && f.rms < f.openLevel && f.voicedMs(bar) >= QUIET_FRAME_VOICED_MS;
    if (voiced) {
      const before = runMs;
      runMs += f.ms;
      runGap = false;
      if (before < QUIET_RUN_MS && runMs >= QUIET_RUN_MS) {
        runs = [...runs.filter((t) => now - t < QUIET_WINDOW_MS), now];
        if (runs.length >= QUIET_RUNS) {
          quiet = true;
          each((s) => (s.quiet = true));
        }
      }
    } else if (runGap) runMs = 0;
    else runGap = true; // one frame between two syllables
  }

  return {
    /** The picked device was missing when the call opened its mic. */
    startedOn(kind: MicDeviceKind): void {
      device = kind;
    },
    /** The call connected: the clock starts here. */
    live(now: number): void {
      live = true;
      clearAt = now;
      lastTick = now;
    },
    join(id: string, now: number): void {
      slices.set(id, {
        since: now, mutedBase: mutedMs(now), frames: false, nonzero: false, peak: 0, segments: 0,
        transcripts: 0, lines: 0, noWords: 0, mutes: 0, probe: 'none', hint: false, action: 'none',
        heardAfterHint: false, quiet: false, told: false, reopened: 0, missing, foundLater: false, typed: false, lost: false,
      });
    },
    /** The call goes on without a mic. The first reason is the one reported.
     *  `lost`: it had one, and that one went away. */
    missing(why: MicMissing, lost = false): void {
      missing = why;
      hint = false; // "no sound comes from it" is not the news any more
      standing = null;
      each((s) => {
        s.missing ??= why;
        if (lost) s.lost = true;
      });
    },
    /** A mic opened after all: from here it is judged like any other. */
    found(kind: MicDeviceKind, now: number): void {
      missing = null;
      device = kind;
      restart(now);
      each((s) => (s.foundLater = s.missing !== null));
    },
    /** One unmuted frame. True when it took the shown line down. */
    frame(f: MicFrame, share: boolean, now: number): boolean {
      each((s) => {
        s.frames = true;
        if (f.rms > 0) s.nonzero = true;
        if (!f.hold && f.rms > s.peak) s.peak = f.rms;
      });
      if (live && !spoke && !quiet && !f.hold && !share) noteQuiet(f, now);
      else runMs = 0;
      if (!(f.rms > 0)) return false;
      clearAt = now;
      if (!hint) return false;
      hint = false; // sound comes after all: the line is no longer true
      standing = null;
      return true;
    },
    setMuted(on: boolean, now: number): void {
      if (on === muted) return;
      muted = on;
      runMs = 0;
      if (on) {
        mutedSince = now;
        each((s) => (s.mutes += 1));
      } else {
        mutedTotal = mutedMs(now);
        mutedSince = null;
        restart(now);
      }
    },
    /** The level opened speech. */
    speech(): void {
      spoke = true;
      deviceSpoke = true;
      each((s) => (s.segments += 1));
    },
    transcript(): void {
      each((s) => (s.transcripts += 1));
    },
    /** A clip opened speech and held no word. */
    noWords(): void {
      each((s) => (s.noWords += 1));
    },
    /** Words of the player went to a companion. */
    line(): void {
      heard = true;
      each((s) => {
        s.lines += 1;
        if (s.hint) s.heardAfterHint = true;
      });
    },
    heard: () => heard,
    /** The mic was opened again. One the player picked may be asked about
     *  again; one we reopened ourselves keeps what was already said. */
    reopened(kind: MicDeviceKind, byPlayer: boolean, now: number): void {
      device = kind;
      clearAt = now;
      deviceSpoke = false;
      each((s) => (s.reopened += 1));
      if (!byPlayer && (dismissed || hint)) return;
      probed = false;
      dismissed = false;
      hint = false;
      standing = null;
    },
    /** Nothing but zeros (or nothing) for `ms`, unmuted. */
    flat: (now: number, ms: number): boolean => live && !muted && now - clearAt >= ms,
    /** Once a second while live: true when the raw listen is due. */
    tick(now: number): boolean {
      const gap = now - lastTick;
      lastTick = now;
      if (gap > TICK_GAP_MS) restart(now);
      if (!live || missing || muted || probed || hint || deviceSpoke || heard) return false;
      if (now - clearAt < NO_SIGNAL_MS) return false;
      probed = true;
      return true;
    },
    /** What the raw listen heard. True: show the line. */
    probed(result: Exclude<MicProbe, 'none'>, now: number): boolean {
      each((s) => (s.probe = result));
      if (muted || now - lastTick > TICK_GAP_MS) {
        restart(now); // muted or slept during the listen: it proves nothing
        probed = false;
        return false;
      }
      if (result !== 'silent' || deviceSpoke || now - clearAt < NO_SIGNAL_MS) return false;
      hint = true;
      standing = now;
      each((s) => (s.hint = true));
      return true;
    },
    /** The raw listen was cut short (mute, another device): it may run again. */
    unprobed(now: number): void {
      probed = false;
      restart(now);
    },
    /** An answer to the line, whichever: from here it is between the player
     *  and their settings, and the companion stays out of it. */
    action(a: Exclude<MicHintAction, 'none'>): void {
      standing = null;
      each((s) => {
        if (s.hint) s.action = a;
      });
      if (a !== 'just_listening') return;
      dismissed = true;
      keepQuiet = true;
      hint = false;
    },
    /** A typed line on the call: they found another way to talk, or said
     *  they are only listening. Either way she does not bring the mic up.
     *  Spoken lines come by here too when she is alone on the call: `really`
     *  is a line they wrote. */
    typed(really: boolean): void {
      keepQuiet = true;
      if (really) each((s) => (s.typed = true));
    },
    /** Whether the turn about to go out may tell her. One at a time, and
     *  never again after one she spoke in; settle it with noteDone. */
    takeNote(now: number): boolean {
      if (keepQuiet || told || telling || muted || standing === null) return false;
      if (now - standing < NOTE_AFTER_MS) return false;
      telling = true;
      return true;
    },
    /** How that turn went. Skipped, failed, cut off or silent: she has not
     *  said it, so a later turn may still carry it. */
    noteDone(id: string, spoke: boolean): void {
      telling = false;
      if (!spoke) return;
      told = true;
      const s = slices.get(id);
      if (s) s.told = true;
    },
    /** A companion's slice, and forget it. `gain`: what the call learned about
     *  the microphone's loudness (micGain.ts). */
    take(id: string, open: boolean, now: number, gain?: { level: number | null; gain: number }): CallMicReport | undefined {
      const s = slices.get(id);
      if (!s) return undefined;
      slices.delete(id);
      const peak: MicPeak =
        s.peak >= SPEECH_PEAK ? 'speech' : s.peak >= VERY_LOW_PEAK ? 'below_gate' : s.nonzero ? 'very_low' : 'zero';
      const span = now - s.since;
      return {
        opened: open,
        frames: s.frames ? 'some' : 'none',
        peak,
        segments: s.segments,
        transcripts: s.transcripts,
        lines_sent: s.lines,
        no_words: s.noWords,
        level: levelClass(gain?.level),
        gain_db: typeof gain?.gain === 'number' ? gain.gain : 0,
        device,
        muted_pct: span > 0 ? Math.min(100, Math.round((100 * (mutedMs(now) - s.mutedBase)) / span)) : 0,
        in_app_mute: s.mutes,
        probe: s.probe,
        hint: s.hint ? 'no_signal' : 'none',
        hint_action: s.action,
        heard_after_hint: s.heardAfterHint,
        quiet: s.quiet,
        told: s.told,
        reopened: s.reopened,
        missing: s.missing !== null,
        missing_reason: s.missing ?? 'none',
        found_later: s.foundLater,
        typed: s.typed,
        lost: s.lost,
      };
    },
  };
}
