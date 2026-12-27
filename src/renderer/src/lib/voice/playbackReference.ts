/**
 * The loudness of what the call is playing, and when (261227, T847), for
 * speakerDelay.ts.
 *
 * Read from the clip's own bytes and the element's clock, never from the
 * sound on its way out. Tapping the output (avatarLevelTap.ts) means moving
 * the element into the audio graph, and a measurement must not be able to
 * change or silence her voice. A clip is decoded once, off the main thread,
 * into one level per ENV_STEP_MS; while it plays its position is noted ten
 * times a second. Stretches where it was not really sounding are left out:
 * paused or faded by a possible barge-in, stalled, deafened.
 */
import { dbOf, ENV_STEP_MS } from './echoGate';

const RATE = 16_000;
const STEP = (RATE * ENV_STEP_MS) / 1000;
const POLL_MS = 100;
/** Position against the wall clock: outside this it stalled or jumped. */
const PACE_SLACK = 0.25;
/** A poll later than this is no guide to what happened in between. */
const MAX_POLL_GAP_MS = 1_500;

export interface ClipReference {
  /** Everything of the clip that arrived. Called once, before or after stop. */
  audio(parts: readonly ArrayBuffer[]): void;
  /** The clip is over, or was cut. */
  stop(): void;
}
/** Follow one clip's element, from before it starts. */
export type PlaybackReference = (el: HTMLAudioElement) => ClipReference;

/** The clip's levels, ENV_STEP_MS apart; null when it cannot be decoded. */
export type DecodeLevels = (parts: readonly ArrayBuffer[]) => Promise<number[] | null>;

export const decodeLevels: DecodeLevels = async (parts) => {
  if (typeof OfflineAudioContext === 'undefined') return null;
  const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    all.set(new Uint8Array(p), at);
    at += p.byteLength;
  }
  if (!all.length) return null;
  try {
    // Only a decoder: no output device is opened. It also resamples to RATE.
    const pcm = (await new OfflineAudioContext(1, 1, RATE).decodeAudioData(all.buffer)).getChannelData(0);
    const levels: number[] = [];
    for (let i = 0; i + STEP <= pcm.length; i += STEP) {
      let sum = 0;
      for (let k = i; k < i + STEP; k += 1) sum += pcm[k] * pcm[k];
      levels.push(dbOf(Math.sqrt(sum / STEP)));
    }
    return levels;
  } catch {
    return null; // not measured; the call goes on as before
  }
};

export function createPlaybackReference(
  played: (t: number, db: number) => void,
  decode: DecodeLevels = decodeLevels,
): PlaybackReference {
  return (el) => {
    let levels: number[] | null = null;
    let next = 0;
    let marks: Array<{ wall: number; pos: number; on: boolean }> = [];
    let stopped = false;

    /** Hand over the levels between the marks so far, keeping the last mark. */
    function emit(): void {
      if (!levels) return;
      for (let i = 1; i < marks.length; i += 1) {
        const a = marks[i - 1];
        const b = marks[i];
        const wall = b.wall - a.wall;
        const pos = b.pos - a.pos;
        const steady = wall > 0 && wall <= MAX_POLL_GAP_MS && Math.abs(pos / wall - 1) <= PACE_SLACK;
        // A level is stamped where its window ends, like the mic's.
        while (next < levels.length && (next + 1) * ENV_STEP_MS <= b.pos) {
          const end = (next + 1) * ENV_STEP_MS;
          if (steady && a.on && b.on && end > a.pos) played(a.wall + ((end - a.pos) * wall) / pos, levels[next]);
          next += 1;
        }
      }
      marks = marks.slice(-1);
    }
    function mark(): void {
      if (stopped) return;
      marks.push({ wall: Date.now(), pos: (el.currentTime || 0) * 1000, on: !el.paused && !el.muted && el.volume > 0.5 });
      emit();
    }
    const timer = setInterval(mark, POLL_MS);

    return {
      audio(parts) {
        void decode(parts).then((l) => {
          levels = l;
          emit();
        });
      },
      stop() {
        if (stopped) return;
        mark();
        stopped = true;
        clearInterval(timer);
      },
    };
  };
}
