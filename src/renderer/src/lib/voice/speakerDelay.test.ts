/** Measuring how late the speakers play (261227, T847), on levels alone. */
import { describe, expect, it } from 'vitest';
import { createRoom, gameSound, music, speech, steadyNoise, STEP, talking, type Sound } from './__fixtures__/callLevels';
import { echoLineInReach, echoTailMs, ECHO_TAIL_MS } from './echoGate';
import { createSpeakerDelay } from './speakerDelay';

const T0 = 1_000_000;

/** A call where she says `lines` lines of 3 s with 2.5 s between them. */
function call(o: {
  delay: number;
  leak: number | null;
  seed: number;
  lines?: number;
  /** What else sounds, told where her lines are. */
  sounds?: (lines: Array<{ from: number; to: number }>) => Sound[];
  /** Runs as the n-th line starts. */
  onLine?: (n: number, now: number, c: { room: ReturnType<typeof createRoom>; est: ReturnType<typeof createSpeakerDelay> }) => void;
  muted?: (t: number) => boolean;
}) {
  const est = createSpeakerDelay();
  const room = createRoom(o);
  const lines = Array.from({ length: o.lines ?? 8 }, (_, i) => ({ from: T0 + i * 5_504, to: T0 + i * 5_504 + 3_008 }));
  room.sounds.push(...(o.sounds?.(lines) ?? []));
  const levels = lines.map((_, i) => speech(3_008, o.seed * 100 + i));
  /** What was known, once a second. */
  const known: Array<number | null> = [];
  /** How much of her voice had been played when it was first known, s. */
  let after: number | null = null;
  let spoken = 0;
  for (let t = T0; t < lines.at(-1)!.to + 2_500; t += STEP) {
    const n = lines.findIndex((l) => t >= l.from && t < l.to);
    if (n >= 0) {
      if (t === lines[n].from) o.onLine?.(n, t, { room, est });
      const db = levels[n][(t - lines[n].from) / STEP];
      room.out.set(Math.floor(t / STEP), db);
      est.played(t, db);
      spoken += STEP / 1000;
    }
    const heard = room.mic(t);
    if (!o.muted?.(t)) est.mic(t, heard);
    if ((t - T0) % 1_024 === 0) {
      known.push(est.delayMs());
      if (after === null && known.at(-1) !== null) after = spoken;
    }
  }
  return { known, after, est };
}
const SEEDS = [1, 2, 3];

describe('speakers that play late', () => {
  it.each([500, 1_000, 1_500, 2_000, 2_400])('are measured, %i ms, from her first lines', (delay) => {
    for (const seed of SEEDS) {
      const c = call({ delay, leak: 14, seed });
      expect(c.after, `seed ${seed}`).toBeLessThan(9);
      const all = c.known.filter((d) => d !== null);
      for (const d of all) expect(Math.abs(d! - delay), `seed ${seed}: ${d}`).toBeLessThanOrEqual(100);
      expect(c.known.at(-1)).not.toBeNull();
    }
  });

  it.each<[string, Parameters<typeof call>[0]['sounds']]>([
    ['the player answering and talking over her', (ls) => ls.map((l, i) => talking(i % 2 ? l.from + 1_500 : l.to + 1_900, 1_500, 900 + i))],
    ['a second voice', (ls) => [talking(ls[0].from, 60_000, 77, -36)]],
    ['game sound', () => [gameSound(5)]],
    ['music', () => [music()]],
    ['a fan', () => [steadyNoise(-42)]],
  ])('are measured through %s', (_n, sounds) => {
    for (const seed of SEEDS) {
      const c = call({ delay: 1_500, leak: 10, seed, sounds });
      expect(Math.abs((c.known.at(-1) ?? 0) - 1_500), `seed ${seed}: ${c.known.at(-1)}`).toBeLessThanOrEqual(100);
    }
  });
});

describe('no echo, no delay', () => {
  const answers = (gap: number) => (ls: Array<{ from: number; to: number }>) => ls.map((l, i) => talking(l.to + gap, 1_600, 700 + i));
  it.each<[string, Parameters<typeof call>[0]['sounds']]>([
    ['nothing else', undefined],
    ['the player answering at once', answers(150)],
    ['the player answering exactly a second later, every time', answers(1_000)],
    ['the player talking over all of it', (ls) => ls.map((l, i) => talking(l.from + 300, 3_000, 800 + i))],
    ['a second voice all through', (ls) => [talking(ls[0].from, 120_000, 78, -30)]],
    ['steady noise', () => [steadyNoise(-38)]],
    ['game sound', () => [gameSound(6)]],
    ['music', () => [music()]],
  ])('on headphones with %s', (_n, sounds) => {
    for (const seed of SEEDS) expect(call({ delay: 0, leak: null, seed, sounds, lines: 10 }).known.filter((d) => d !== null), `seed ${seed}`).toEqual([]);
  });

  it('when the echo canceller leaves next to nothing', () => {
    for (const seed of SEEDS) {
      const c = call({ delay: 150, leak: 46, seed, sounds: answers(400), lines: 10 });
      expect(c.known.filter((d) => d !== null && d >= 400), `seed ${seed}`).toEqual([]);
    }
  });

  it('when the mic is muted while she talks', () => {
    const c = call({ delay: 1_000, leak: 14, seed: 3, muted: () => true });
    expect(c.known.every((d) => d === null)).toBe(true);
    expect(c.est.counts()).toEqual({ checks: 0, matches: 0 });
  });
});

describe('a different output', () => {
  it('is measured again from the start once it is announced', () => {
    for (const seed of SEEDS) {
      const at: { before?: number | null; after?: number | null } = {};
      const c = call({
        delay: 2_000, leak: 14, seed, lines: 12,
        onLine: (n, now, { room, est }) => {
          if (n === 6) {
            at.before = est.delayMs();
            room.set({ delay: 120, leak: null });
            est.reset(now);
            at.after = est.delayMs();
          }
        },
      });
      expect(at.before).toBeGreaterThan(0);
      expect(at.after).toBeNull();
      expect(c.known.slice(-30).every((d) => d === null), `seed ${seed}`).toBe(true);
    }
  });

  it('corrects itself in a few lines when it is not', () => {
    for (const seed of SEEDS) {
      const toPhones = call({ delay: 2_000, leak: 14, seed, lines: 14, onLine: (n, _t, { room }) => void (n === 7 && room.set({ delay: 0, leak: null })) });
      expect(toPhones.known.at(-1), `seed ${seed}`).toBeNull();
      const toLate = call({ delay: 200, leak: 14, seed, lines: 14, onLine: (n, _t, { room }) => void (n === 7 && room.set({ delay: 1_600, leak: 14 })) });
      expect(Math.abs((toLate.known.at(-1) ?? 0) - 1_600), `seed ${seed}: ${toLate.known.at(-1)}`).toBeLessThanOrEqual(100);
    }
  });
});

describe('echoTailMs', () => {
  it('is 500 ms unless the speakers are known to be late', () => {
    for (const d of [null, 0, 150, 300, 399]) expect(echoTailMs(d)).toBe(ECHO_TAIL_MS);
    expect(echoTailMs(600)).toBe(1_050);
    expect(echoTailMs(2_000)).toBe(2_450);
  });
  it('widens how far back a line is looked for', () => {
    const line = { t0: 0, t1: 3_000 };
    const echo = { t0: 4_800, t1: 6_200 };
    expect(echoLineInReach(line, echo)).toBe(false);
    expect(echoLineInReach(line, echo, echoTailMs(2_000))).toBe(true);
  });
});
