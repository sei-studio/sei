/** The Settings microphone test on a quiet microphone (270102, T916). */
import { expect, it } from 'vitest';
import { createMicTest } from './micTest';

function rig(saved: number | null) {
  const read = createMicTest(saved);
  const buf = new Float32Array(2048);
  let now = 0;
  return (ms: number, db: number | null) => {
    const a = db === null ? 0 : 10 ** (db / 20) * Math.SQRT2;
    for (let i = 0; i < buf.length; i += 1) buf[i] = a * Math.sin((2 * Math.PI * 180 * i) / 16_000);
    let out = { level: 0, bar: 0, raised: false };
    for (const end = now + ms; now < end; now += 16) out = read(buf, 1, now);
    return out;
  };
}

it('turns up a quiet one on its second word, and speech then passes the mark', () => {
  const run = rig(null);
  run(5_000, null);
  const first = run(800, -44);
  expect(first.raised).toBe(false);
  expect(first.level).toBeLessThan(first.bar);
  run(600, null);
  const second = run(800, -44);
  expect(second.raised).toBe(true);
  expect(second.level).toBeGreaterThan(second.bar);
});

it('uses what a call learned from the first reading', () => {
  expect(rig(-44)(100, -44).raised).toBe(true);
});

it('leaves an ordinary one alone', () => {
  const run = rig(null);
  run(5_000, null);
  for (let i = 0; i < 4; i += 1) {
    expect(run(800, -26)).toMatchObject({ raised: false });
    run(600, null);
  }
});
