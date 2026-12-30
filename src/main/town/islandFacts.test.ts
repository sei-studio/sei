/** What the choice of their day is told about the island and about each of them (T845). */
import { expect, it } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';
import { newGrowth, type Growth } from '../../shared/grow';
import { startSlots } from '../../shared/grow/state';
import { factsNow, traitsOf } from './islandFacts';

const NOW = new Date(2026, 5, 10, 12).getTime();
const island = (o: (g: Growth) => void = () => {}): Growth => { const g = newGrowth('seed', NOW, 0); g.clock.age = 20; o(g); return g; };
const home = (slots: Growth['homes'][string]['slots'] = {}, yard: Growth['homes'][string]['yard'] = []): Growth['homes'][string] => ({ slots: { ...startSlots(), ...slots }, paint: {}, yard, moved: 0, next: 99, turns: 0, had: [] });
const needs = (g: Growth): string[] => factsNow(g, ['a', 'b']).map((f) => `${f.need}${f.who ? ` ${f.who}` : ''}${f.name ? ` ${f.name}` : ''}${f.spot ? ` ${f.spot}` : ''}${f.fresh ? ' fresh' : ''}`).sort();

it('an empty island has nothing', () => expect(needs(island())).toEqual([]));
it('a house has the mailbox it was built with, and what is new only while it is new', () => {
  expect(needs(island((g) => { g.homes.a = home(); }))).toEqual(['part:mailbox a']);
  expect(needs(island((g) => { g.homes.a = home({ roof_top: { part: 'moon vane', since: 18, by: 'self' } }); }))).toEqual(['home a moon vane fresh', 'part:mailbox a']);
  expect(needs(island((g) => { g.homes.a = home({ roof_top: { part: 'moon vane', since: 10, by: 'self' } }); }))).toEqual(['part:mailbox a']);
  expect(needs(island((g) => { g.homes.a = home({ gate: { part: 'small lamp', since: 1, by: 'player' } }, [{ part: 'cat', since: 1, by: 'player' }]); }))).toEqual(['part:cat a']);
  expect(needs(island((g) => { g.homes.b = home({ garden_left: { part: 'ball lamp', find: 'amber', since: 19, by: 'player' } }); }))).toContain('home b ball lamp made of amber fresh');
  expect(needs(island((g) => { g.homes.gone = home(); }))).toEqual([]);
});
it('plants on the ground of the island, by their spot, and grown only right after', () => {
  expect(needs(island((g) => { g.ground = { 'home:0': { plant: 'oak', since: 19 }, 'home:1': { part: 'tree', since: 1, by: 'player' }, 'shore:0': { plant: 'oak', since: 1 } }; }))).toEqual(['plant oak home:0']);
  expect(needs(island((g) => { g.ground = { 'home:0': { plant: 'oak', since: 15 } }; }))).toEqual(['grown oak home:0 fresh', 'plant oak home:0']);
  expect(needs(island((g) => { g.ground = { 'home:0': { plant: 'oak', since: 8 } }; }))).toEqual(['plant oak home:0']);
});
it('a finished request, ore, and what the two of them did lately', () => {
  const quest = { id: 1, day: 1, type: 'talk' as const, need: 3, have: 1, marks: [], coins: 1, gives: {} };
  expect(needs(island((g) => { g.board = [quest, null, null, null]; }))).toEqual([]);
  expect(needs(island((g) => { g.board = [{ ...quest, have: 3 }, null, null, null]; }))).toEqual(['quest fresh']);
  expect(needs(island((g) => { g.finds.ore = 2; }))).toEqual(['find:ore']);
  expect(needs(island((g) => { g.finds.ore = 2; g.last.world = 19; }))).toEqual(['find:ore fresh']);
  const bond = (kind: 'chess' | 'draw', age: number): Growth['bonds'][string] => ({ days: 1, date: '', did: {}, lately: [{ kind, age }] });
  expect(needs(island((g) => { g.bonds = { a: bond('chess', 18), b: bond('draw', 3), gone: bond('chess', 20) }; }))).toEqual(['more:chess a fresh']);
});

it('likes come from the look and the description, and stay the same', () => {
  const t = traitsOf('a', { look: { hat: 'Witch hat' }, about: 'A quiet astronomer who loves the stars and the moon. Shy.' });
  expect(t).toMatchObject({ kind: 'person', arms: true });
  expect(t.likes[0]).toBe('night');
  expect(t.likes.at(-1)).toBe('calm');
  expect(traitsOf('b', { look: {}, about: 'A loud, playful pirate, always energetic.' }).likes).toEqual(expect.arrayContaining(['sea', 'lively']));
  // Nothing is known: something of their own all the same.
  const plain = traitsOf('c', { look: null, about: '' });
  expect(plain.likes.length).toBeGreaterThan(1);
  expect(traitsOf('c', { look: null, about: '' })).toEqual(plain);
});
it('bodies: what is not known yet, painted figures and those without arms do only what they can', () => {
  const of = (look: Record<string, unknown> | null, id = 'x'): unknown => { const t = traitsOf(id, { look, about: '' }); return [t.kind, t.arms]; };
  expect(of(null)).toEqual(['person', false]);
  expect(of({})).toEqual(['person', true]);
  for (const id of [DEFAULT_CHARACTER_UUIDS.sui, DEFAULT_CHARACTER_UUIDS.lyra]) expect(of({}, id)).toEqual(['person', false]);
  expect(of({ being: { kind: 'robot' } })).toEqual(['robot', true]);
  expect(of({ being: { kind: 'animal', species: 'fox' } })).toEqual(['animal', true]);
  expect(of({ being: { kind: 'animal', species: 'penguin' } })).toEqual(['animal', false]);
  expect(of({ being: { kind: 'animal', species: 'ghost' } })).toEqual(['ghost', false]);
  expect(of({ being: { kind: 'animal', species: 'owl' } })).toEqual(['animal', false]);
  expect(of({ being: { kind: 'animal', species: 'owl' }, top: 'Hoodie' })).toEqual(['animal', true]);
});
