import { describe, expect, it } from 'vitest';
import { KTANE_MODULES } from '../../src/shared/ktaneManual';
import { emptySheet } from '../../src/shared/ktaneSheet';
import { BOMBS, spokenLines } from './bombs';
import { Budget } from './budget';
import * as S from './solver';
import { clipId, factsOf, sameFacts, sheetErrors, walkMaze } from './voiceScore';

describe('the spoken bombs', () => {
  it('cover every supported module in six bombs, and keep two held out', () => {
    const main = BOMBS.filter((b) => !b.held);
    expect(main.length).toBeGreaterThanOrEqual(6);
    expect(BOMBS.filter((b) => b.held)).toHaveLength(2);
    const used = new Set(main.flatMap((b) => b.lines.map((l) => l.module)));
    expect(KTANE_MODULES.filter((m) => !used.has(m))).toEqual([]);
  });

  it('have real serial numbers, mazes with a way through, and passwords with one answer', () => {
    for (const b of BOMBS) {
      expect(b.facts.serial).toMatch(/^[A-NP-XZ\d]{2}\d[A-NP-XZ]{2}\d$/);
      for (const l of b.lines) {
        if (l.maze) {
          expect(S.mazeIndexFor(l.maze.circles[0])).toBe(S.mazeIndexFor(l.maze.circles[1]));
          const way = S.maze(l.maze.circles[0], l.maze.from, l.maze.to)!;
          expect(walkMaze(l.maze.circles[0], l.maze.from, l.maze.to, way).done).toBe(true);
        } else if (l.expect !== 'chat') expect(l.key).not.toBe('');
        if (l.module === 'password') expect(l.key.startsWith(l.expect === 'do' ? 'The word is' : 'Several words')).toBe(true);
      }
    }
  });

  it('give every sentence and voice its own clip', () => {
    const ids = BOMBS.flatMap((b) => spokenLines(b).map((t) => clipId(t, b.voice)));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('Budget', () => {
  it('never sends the request that could pass the limit, and stays stopped', async () => {
    const b = new Budget(1);
    let sent = 0;
    const one = (worst: number, real: number) => b.pay('x', worst, async () => (sent++, real), (r) => r);
    await one(0.5, 0.2);
    await one(0.5, 0.4);
    await expect(one(0.5, 0.1)).rejects.toThrow(/cost limit/);
    await expect(one(0.01, 0.01)).rejects.toThrow(/cost limit/);
    expect(sent).toBe(2);
    expect(b.spent).toBeCloseTo(0.6);
  });

  it('counts requests that are still running, and books a failed one in full', async () => {
    const b = new Budget(1);
    let done!: () => void;
    const slow = b.pay('x', 0.6, () => new Promise<number>((r) => (done = () => r(0.1))), (r) => r);
    await expect(b.pay('x', 0.6, async () => 0, (r) => r)).rejects.toThrow(/cost limit/);
    done();
    await slow;
    expect(b.spent).toBeCloseTo(0.1);
    const f = new Budget(1);
    await expect(f.pay('x', 0.3, async () => Promise.reject(new Error('500')), () => 0)).rejects.toThrow('500');
    expect(f.spent).toBeCloseTo(0.3);
  });

  it('refuses a missing limit and an unknown price', async () => {
    expect(() => new Budget(NaN)).toThrow();
    await expect(new Budget(1).pay('x', NaN, async () => 0, () => 0)).rejects.toThrow(/cost limit/);
  });
});

describe('what recognition changed', () => {
  it('reads spelled and written digits and letters the same', () => {
    expect(factsOf('T, X, five, E, K, nine. Two batteries.')).toEqual(['tx5ek92', 'batteries']);
    expect(sameFacts('Serial T, X, five, E, K, nine', 'Serial TX5EK9')).toBe(true);
    expect(sameFacts('Four wires. Red, white, red, blue.', '4 wires red white red blue')).toBe(true);
    expect(sameFacts('Four wires. Red, white, red.', 'Four wires. Red, white, bread.')).toBe(false);
  });

  it('checks her notes against the bomb', () => {
    const facts = { serial: 'TX5EK9', batteries: 2, indicators: ['lit CAR'], ports: ['parallel'] };
    const good = { ...emptySheet(), serial: 'TX5EK9', batteries: 2, indicators: [{ label: 'CAR', lit: true }], ports: ['parallel'] };
    expect(sheetErrors(good, facts)).toEqual([]);
    expect(sheetErrors({ ...good, serial: 'TX5EA9' }, facts)).toHaveLength(1);
    expect(sheetErrors(emptySheet(), facts)).toHaveLength(4);
  });

  it('stops a maze walk at a wall', () => {
    expect(walkMaze([1, 2], [1, 6], [6, 1], ['U', 'L'])).toEqual({ at: [1, 5], done: false, wall: 'L at (1,5)' });
  });
});
