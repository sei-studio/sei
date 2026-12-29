import { describe, expect, it } from 'vitest';
import { AXIS, camera, facingRow, panFor, project, toViewer, unproject, viewOf, yawFor, type Origin } from './camera';

const O: Origin = [7.75, 6.5, 500, 400];

describe('camera', () => {
  it('finds a spot again from its pixel and depth, from every side', () => {
    for (let yaw = -45; yaw < 405; yaw += 15) for (const p of [[3, 4, 1.9], [16.2, 0.5, 1.4], [-1, 13, 0.35]] as const) {
      const q = project([...p], camera(yaw), O), b = unproject(q[0], q[1], q[2], camera(yaw), O);
      p.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 3));
    }
  });

  it('goes to the nearest side of the wanted kind and stays when already there', () => {
    expect(yawFor('diagonal', 90)).toBe(90);
    expect(yawFor('flat', 135)).toBe(135);
    expect(viewOf(yawFor('flat', 0))).toBe(7);
    expect(yawFor('diagonal', yawFor('flat', 0))).toBe(0);
    for (let y = -360; y <= 360; y += 45) { expect(Math.abs(yawFor('flat', y) / 45) % 2).toBe(1); expect(Math.abs(yawFor('diagonal', y) / 45) % 2).toBe(0); expect(Math.abs(yawFor('flat', y) - y)).toBeLessThanOrEqual(45); }
    expect([-45, 0, 360, 315].map(viewOf)).toEqual([7, 0, 0, 7]);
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
