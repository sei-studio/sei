/** What the desktop's picture is made of (T904). */
import { describe, expect, it } from 'vitest';
import type { IslandDesktopTown } from '@shared/islandDesktop';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { Cost } from './cost';
import { desktopPeople, timeOfDay } from './town';

const SUI = DEFAULT_CHARACTER_UUIDS.sui,
  ANN = '11111111-1111-4111-8111-111111111111',
  BEN = '22222222-2222-4222-8222-222222222222';
const town = (o: Partial<IslandDesktopTown> = {}): IslandDesktopTown => ({
  party: [
    { id: SUI, name: 'Sui', created: '2026-01-01' },
    { id: ANN, name: 'Ann', created: '2026-01-02' },
    { id: BEN, name: 'Ben', created: '2026-01-03' },
  ],
  look: null,
  looks: { [ANN]: { look: { hair: 'long' }, portrait: 'x' } },
  doing: {},
  snapshot: null,
  playerAt: null,
  growth: null,
  season: null,
  ...o,
});

describe('who is on the desktop', () => {
  it('everybody with a look, and the player; who was never seen in the window comes later', () => {
    const who = desktopPeople(town()).map((p) => p.id);
    expect(who).toContain('player');
    expect(who).toContain(SUI);
    expect(who).not.toContain(BEN);
  });
  it('puts the player where they are, and a companion where they do something together', () => {
    const p = desktopPeople(town({ playerAt: 'jetty', doing: { [SUI]: 'share' } }));
    expect(p.find((x) => x.isPlayer)?.at).toBe('jetty');
    expect(p.find((x) => x.id === SUI)?.at).toBe('tower');
  });
  it('is night from seven in the evening to six', () => {
    expect([5, 6, 18, 19].map((h) => timeOfDay(new Date(2027, 0, 2, h)))).toEqual(['night', 'day', 'day', 'night']);
  });
});

describe('what a picture costs', () => {
  it('is not known at once, and one slow picture is no slow computer', () => {
    const c = new Cost();
    for (let i = 0; i < 5; i++) c.note(3, i);
    expect(c.ms).toBeNull();
    c.note(400, 6);
    expect(c.ms).toBe(3);
  });
  it('knows a very slow computer after two pictures, and takes it back when that was a hiccup', () => {
    const c = new Cost();
    c.note(5000, 0);
    expect(c.ms).toBeNull();
    c.note(4800, 5000);
    expect(c.ms).toBe(4800);
    const d = new Cost();
    for (const ms of [3000, 900, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]) d.note(ms, 1);
    expect(d.ms).toBe(5);
  });
  it('goes by the heavy pictures, keeps that while the light ones follow, and looks again later', () => {
    const c = new Cost();
    for (let i = 0; i < 12; i++) c.note(i % 2 ? 60 : 5, i);
    expect(c.ms).toBe(60);
    for (let i = 0; i < 40; i++) c.note(5, 100 + i);
    expect(c.ms).toBe(60);
    for (let i = 0; i < 8; i++) c.note(5, 11 * 60_000 + i);
    expect(c.ms).toBe(5);
  });
});
