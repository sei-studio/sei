/**
 * A call as loudness only, for the speaker-delay tests (261227, T847): what
 * she says, what a room makes of it, and what else the mic hears. One level
 * per 32 ms. scripts/echo-bench does the same with real audio.
 */
export const STEP = 32;

export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const power = (db: number): number => 10 ** (db / 10);

/** `ms` of someone talking, levels in dBFS around -20: syllables of uneven
 *  length and loudness, dips between them, a pause every few words. */
export function speech(ms: number, seed: number): number[] {
  const rnd = lcg(seed);
  const out: number[] = [];
  while (out.length * STEP < ms) {
    const words = 2 + Math.floor(rnd() * 5);
    for (let s = 0; s < words * 2; s += 1) {
      const top = -14 - rnd() * 12;
      for (let i = 0, n = 2 + Math.floor(rnd() * 5); i < n; i += 1) out.push(top - Math.abs(i - n / 2) * 2);
      for (let i = 0, n = Math.floor(rnd() * 3); i < n; i += 1) out.push(-32 - rnd() * 12);
    }
    for (let i = 0, n = 4 + Math.floor(rnd() * 9); i < n; i += 1) out.push(-65);
  }
  return out.slice(0, Math.floor(ms / STEP));
}

/** A sound in the room: its level at a time, in dBFS (null = silent). */
export type Sound = (t: number) => number | null;

/** Somebody else talking from `at` (a second voice, a television). */
export function talking(at: number, ms: number, seed: number, db = -26): Sound {
  const levels = speech(ms, seed);
  return (t) => {
    const l = levels[Math.floor((t - at) / STEP)];
    return t < at || l === undefined ? null : l + 20 + db;
  };
}
export function steadyNoise(db: number): Sound {
  return () => db;
}
/** Hits and a restless bed. */
export function gameSound(seed: number, db = -36): Sound {
  const rnd = lcg(seed);
  let hit = 0;
  return () => {
    if (rnd() < 0.03) hit = 4;
    hit -= 1;
    return db + (hit > 0 ? 8 : -4 + rnd() * 5);
  };
}
/** A beat every half second. */
export function music(db = -34): Sound {
  return (t) => db - ((t % 500) / 500) * 14;
}

/** What the mic hears: her voice `delay` ms late at `leak` dB under what was
 *  played (null = headphones), the sounds, and a quiet room. */
export function createRoom(o: { delay: number; leak: number | null; seed?: number }): {
  out: Map<number, number>;
  sounds: Sound[];
  set(o: { delay: number; leak: number | null }): void;
  /** Level at the mic for the step ending at `t`. */
  mic(t: number): number;
} {
  const rnd = lcg(o.seed ?? 1);
  let { delay, leak } = o;
  let reverb = 0;
  const out = new Map<number, number>();
  const sounds: Sound[] = [];
  return {
    out,
    sounds,
    set(n) {
      delay = n.delay;
      leak = n.leak;
    },
    mic(t) {
      const db = leak === null ? undefined : out.get(Math.floor((t - delay) / STEP));
      const direct = db === undefined ? 0 : power(db - leak!);
      reverb = reverb * 0.4 + direct * 0.3;
      let sum = direct + reverb + power(-58 + rnd() * 2);
      for (const s of sounds) {
        const l = s(t);
        if (l !== null) sum += power(l);
      }
      return Math.max(-70, 10 * Math.log10(sum) + (rnd() - 0.5) * 2);
    },
  };
}
