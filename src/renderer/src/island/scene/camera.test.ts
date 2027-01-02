import { describe, expect, it } from 'vitest';
import { AXIS, camera, dragged, facingRow, inView, nearest, panFor, project, startSteps, toViewer, unproject, viewOf, yawFor, type Origin } from './camera';

const O: Origin = [7.75, 6.5, 500, 400];

describe('camera', () => {
  it('finds a spot again from its pixel and depth, from every side', () => {
    for (let yaw = -45; yaw < 405; yaw += 15) for (const p of [[3, 4, 1.9], [16.2, 0.5, 1.4], [-1, 13, 0.35]] as const) {
      const q = project([...p], camera(yaw), O), b = unproject(q[0], q[1], q[2], camera(yaw), O);
      p.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 3));
    }
  });

  it('knows two sides, and no way past them', () => {
    expect([yawFor('flat'), yawFor('diagonal')].map(viewOf)).toEqual([7, 0]);
    expect([-400, -45, -23, -22, 0, 90, 315].map(nearest)).toEqual([-45, -45, -45, 0, 0, 0, 0]);
    expect([-60, -30, 12].map(inView)).toEqual([-45, -30, 0]);
    for (let from = -45; from <= 0; from += 3) for (let by = -400; by <= 400; by += 7) {
      const y = dragged(from, by);
      expect(y >= -45 && y <= 0 && (y - from) * by >= 0, `${from} by ${by}: ${y}`).toBe(true);
    }
    expect(dragged(0, -20)).toBe(-20); // with the hand, until it comes near an end
  });

  it('shows the front to the viewer and turns people with the island', () => {
    for (let v = 0; v < 8; v++) { const [x, y] = toViewer(v * 45); expect(facingRow(x, y, v * 45)).toBe(0); expect(facingRow(-x, -y, v * 45)).toBe(3); }
    // on the first side +x runs to the right and +y to the left of the picture
    expect(facingRow(1, 0, 0, true)).toBe(2);
    expect(facingRow(0, 1, 0, true)).toBe(1);
    // seen from the other side it is the other way round
    expect(facingRow(1, 0, 180, true)).toBe(1);
    expect(facingRow(0, 1, 180, true)).toBe(2);
    // face on: +y comes straight at the viewer or runs away
    expect(facingRow(1, 0, 45, true)).toBe(0);
    expect(facingRow(1, 0, 225, true)).toBe(3);
  });

  it('a walker moves to the side the picture shows', () => {
    for (let v = 0; v < 8; v++) for (let a = 0; a < 360; a += 10) {
      const h = [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)], p = project([0, 0, 0], camera(v * 45), O), q = project([h[0], h[1], 0], camera(v * 45), O), row = facingRow(h[0], h[1], v * 45, true);
      if (row === 1) expect(q[0]).toBeLessThan(p[0]);
      if (row === 2) expect(q[0]).toBeGreaterThan(p[0]);
      if (row === 0) expect(q[1]).toBeGreaterThan(p[1]);
      if (row === 3) expect(q[1]).toBeLessThan(p[1]);
    }
  });

  it('moves a spot to the wanted place on the screen', () => {
    for (let v = 0; v < 8; v++) {
      const yaw = v * 45, pan = panFor([15, 3, 1.4], yaw, -200, 30, O), c = Math.cos((yaw * Math.PI) / 180), s = Math.sin((yaw * Math.PI) / 180), X = pan[0] * c - pan[1] * s, Y = pan[0] * s + pan[1] * c, q = project([15, 3, 1.4], camera(yaw), O);
      expect(q[0] - (O[2] + (X - Y) * 24)).toBeCloseTo(-200, 3);
      expect(q[1] - (O[3] + AXIS + (X + Y) * 12)).toBeCloseTo(30, 3);
    }
  });
});

describe('the step the town starts with', () => {
  // The island of today from its eight sides.
  const REACH = [[-508, 482, -456, 221], [-329, 450, -484, 255], [-313, 371, -479, 273], [-355, 440, -371, 246], [-482, 508, -298, 202], [-450, 329, -333, 287], [-371, 313, -458, 311], [-440, 355, -454, 240]] as const;
  it.each([
    ['the smallest window', 1000, 560, 1, 1],
    ['a laptop', 1440, 900, 1, 1],
    ['the same with a fine screen', 2880, 1800, 2, 2],
    ['full HD', 1920, 1080, 1, 1],
    ['a large window', 2400, 1322, 1, 2],
    ['a large screen', 2560, 1440, 1, 2],
    ['full HD with a fine screen', 3840, 2160, 2, 3],
    ['wide and low', 3440, 1000, 1, 1],
    ['narrow and high', 900, 1400, 1, 1],
  ])('%s', (_, w, h, whole, near) => {
    expect(startSteps(REACH, w, h)).toEqual({ whole, near });
  });
});
