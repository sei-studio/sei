/** What turns a quiet microphone up, and what must not (270102, T916). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMicGain, createQuietVoice, GAIN_MAX_DB, loudHalfDb, micKeyOf, savedMicLevel, saveMicLevel } from './micGain';

const amp = (db: number): number => 10 ** (db / 20);

describe('createMicGain', () => {
  it('leaves an ordinary and a loud microphone alone', () => {
    for (const db of [-14, -20, -26, -33]) {
      const g = createMicGain({ saved: null });
      for (let i = 0; i < 8; i += 1) g.words(db);
      expect(g.db()).toBe(0);
    }
  });

  it('turns a quiet one up after two lines with words, never past the limit', () => {
    const g = createMicGain({ saved: null });
    g.words(-40);
    expect(g.db()).toBe(0);
    g.words(-40);
    expect(g.db()).toBe(10);
    const far = createMicGain({ saved: -70 });
    expect(far.db()).toBe(GAIN_MAX_DB);
  });

  it('one quiet line of a player who is otherwise normal changes nothing', () => {
    const g = createMicGain({ saved: null });
    for (const db of [-25, -27, -43, -26, -24]) g.words(db);
    expect(g.db()).toBe(0);
  });

  it('a clearly louder line turns it down at once', () => {
    const g = createMicGain({ saved: -46 });
    expect(g.db()).toBe(16);
    g.words(-26);
    expect(g.db()).toBe(0);
  });

  it('a line that may be her from the speakers never turns it up', () => {
    const g = createMicGain({ saved: null });
    for (let i = 0; i < 6; i += 1) g.words(-42, false);
    expect(g.db()).toBe(0);
    expect(g.level()).toBeNull();
  });

  it('a guess without words behind it is taken back, and not made for ever', () => {
    const g = createMicGain({ saved: null });
    for (let i = 0; i < 3; i += 1) {
      expect(g.unknown()).toBe(true);
      expect(g.quietVoice([-45, -45])).toBe(true);
      expect(g.db()).toBe(15);
      g.wordless();
      g.wordless();
      expect(g.db()).toBe(0);
    }
    expect(g.unknown()).toBe(false);
    expect(g.quietVoice([-45, -45])).toBe(false);
  });

  it('never guesses on a microphone somebody was heard on', () => {
    const g = createMicGain({ saved: -25 });
    expect(g.unknown()).toBe(false);
    expect(g.quietVoice([-45, -45, -45])).toBe(false);
    expect(g.db()).toBe(0);
  });

  it('three answers right after her lines prove a guess, and never turn it up further', () => {
    const g = createMicGain({ saved: null });
    g.quietVoice([-42, -42]);
    g.words(-47, false);
    g.words(-47, false);
    expect(g.level()).toBeNull();
    expect(g.db()).toBe(12);
    g.words(-47, false);
    expect(g.level()).toBe(-42);
    expect(g.db()).toBe(12);
    g.wordless();
    g.wordless();
    expect(g.db()).toBe(12);
  });

  it('her own voice behind a guess: taken back at once, and no quick guess again', () => {
    const g = createMicGain({ saved: null });
    g.quietVoice([-42, -42]);
    g.words(-42, false); // a scrap of her that read as other words
    g.echo();
    expect(g.db()).toBe(0);
    expect(g.level()).toBeNull();
    expect(g.quick()).toBe(false);
    expect(g.unknown()).toBe(true);
  });

  it('leaves out what a raised slider already gives, and a lowered one adds nothing', () => {
    expect(createMicGain({ saved: -44, gateScale: 0.5 }).db()).toBe(8);
    expect(createMicGain({ saved: -38, gateScale: 0.5 }).db()).toBe(0);
    expect(createMicGain({ saved: -44, gateScale: 2 }).db()).toBe(14);
    const g = createMicGain({ saved: -44 });
    g.setGateScale(0.5);
    expect(g.db()).toBe(8);
    g.setGateScale(1);
    expect(g.db()).toBe(14);
  });

  it('words behind a guess keep it, and are what is saved', () => {
    const saved: number[] = [];
    const g = createMicGain({ saved: null, onLearned: (db) => saved.push(db) });
    g.quietVoice([-45, -44]);
    expect(saved).toEqual([]);
    g.words(-44);
    expect(g.db()).toBeGreaterThan(10);
    expect(saved).toEqual([-44]);
  });
});

describe('createQuietVoice', () => {
  const MS = 128;
  const run = (q: ReturnType<typeof createQuietVoice>, n: number, db: number, voiced: number, from: number): number[] | null => {
    let out: number[] | null = null;
    for (let i = 0; i < n; i += 1) {
      out = q.note({ rms: amp(db), ms: MS, noiseFloor: 0.0005, voicedMs: () => voiced }, from + i * MS) ?? out;
    }
    return out;
  };
  it('counts a voice under the level, once per stretch', () => {
    const q = createQuietVoice();
    expect(run(q, 10, -42, 100, 0)).toHaveLength(1);
    run(q, 5, -70, 0, 2_000);
    expect(run(q, 10, -42, 100, 4_000)).toHaveLength(2);
  });
  it('not a sound without a voice, not a stretch under 400 ms, not one a minute ago', () => {
    const q = createQuietVoice();
    expect(run(q, 20, -42, 0, 0)).toBeNull();
    expect(run(q, 3, -42, 100, 5_000)).toBeNull();
    run(q, 3, -70, 0, 6_000);
    expect(run(q, 6, -42, 100, 8_000)).toHaveLength(1);
    run(q, 3, -70, 0, 10_000);
    expect(run(q, 6, -42, 100, 80_000)).toHaveLength(1);
  });
  it('counts one that began in her tail only once the tail is over', () => {
    const q = createQuietVoice();
    const at = (ms: number, early: boolean) => q.note({ rms: amp(-42), ms: MS, noiseFloor: 0.0005, voicedMs: () => 100 }, ms, early);
    for (let i = 0; i < 6; i += 1) expect(at(i * MS, true)).toBeNull();
    expect(at(6 * MS, false)).toHaveLength(1);
  });
  it('not a voice at an ordinary level', () => {
    expect(run(createQuietVoice(), 10, -28, 100, 0)).toBeNull();
  });
});

it('the level of a line is its loud half', () => {
  expect(loudHalfDb([amp(-30), amp(-30), amp(-60), amp(-60)])).toBeCloseTo(-30, 1);
});

describe('what is kept per device', () => {
  afterEach(() => vi.unstubAllGlobals());
  const track = (deviceId: string, label: string): MediaStreamTrack =>
    ({ label, getSettings: () => ({ deviceId }) }) as unknown as MediaStreamTrack;
  it('a level per microphone, without its name, for the last eight', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
    const a = micKeyOf(track('default', 'Default - Yeti'));
    const b = micKeyOf(track('default', 'Default - Headset'));
    expect(a).not.toBe(b);
    saveMicLevel(a, -41.4);
    saveMicLevel(b, -25);
    expect([savedMicLevel(a), savedMicLevel(b)]).toEqual([-41, -25]);
    expect([...mem.values()].join()).not.toMatch(/Yeti|Headset/);
    for (let i = 0; i < 8; i += 1) saveMicLevel(`k${i}`, -30);
    expect(savedMicLevel(a)).toBeNull();
    expect(micKeyOf(undefined)).toBeNull();
    saveMicLevel(null, -30);
  });
});
