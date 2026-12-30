/** Who stands where in the town (T845). */
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { figuresFor, HOUSES, OWN_FIGURES, PLAYER_FIGURE, PLAYER_ID, residentOf, STAND_INS, townPeople, type Activity } from './people';

const sui = { id: DEFAULT_CHARACTER_UUIDS.sui, name: 'Sui', created: '2026-02-01' };
const party = [
  { id: 'c', name: 'Cy', created: '2026-03-01' },
  { id: 'a', name: 'Al', created: '2026-01-01' },
  sui,
];
const idle = (): Activity => null;

describe('town people', () => {
  it('Sui has her own house, the others follow who joined first, not who chatted last', () => {
    expect(residentOf(party, 'house1')?.name).toBe('Sui');
    expect(residentOf(party, 'house2')?.id).toBe('a');
    expect(residentOf([...party].reverse(), 'house2')?.id).toBe('a');
    expect(residentOf(party, 'house3')?.id).toBe('c');
    expect(residentOf(party, 'house4')).toBeNull();
    expect(residentOf(party, 'portal')).toBeNull();
  });
  it('nobody moves out when Sui joins, and a party without her fills all the houses', () => {
    const others = party.filter((c) => c !== sui);
    for (const h of ['house2', 'house3', 'house4', 'house5'] as const) expect(residentOf(others, h)?.id).toBe(residentOf(party, h)?.id);
    const five = [...others, ...['d', 'e', 'f'].map((id, i) => ({ id, name: id, created: `2026-0${4 + i}-01` }))];
    expect(HOUSES.map((h) => residentOf(five, h)?.id)).toEqual(['f', 'a', 'c', 'd', 'e']);
  });
  it('the player comes first and always from their own house', () => {
    expect(townPeople(party, 'Ann', idle)[0]).toMatchObject({ id: PLAYER_ID, name: 'Ann', isPlayer: true, at: 'yourHouse' });
  });
  it('stands at home, or where the activity is', () => {
    const doing: Record<string, Activity> = { a: 'call', c: 'game' };
    const at = Object.fromEntries(townPeople(party, 'Ann', (id) => doing[id] ?? null).map((p) => [p.name, p.at]));
    expect(at).toEqual({ Ann: 'yourHouse', Al: 'campfire', Sui: 'house1', Cy: 'portal' });
    expect(townPeople(party, 'Ann', () => 'share')[1].at).toBe('tower');
  });
  it('a party over the houses still shows everybody, each with a different figure', () => {
    const many = [...party, ...Array.from({ length: 12 }, (_, i) => ({ id: `x${i}`, name: `X${i}`, created: `2026-05-${10 + i}` }))];
    const people = townPeople(many, 'Ann', idle);
    expect(people).toHaveLength(16);
    expect(new Set(people.map((p) => p.figure)).size).toBe(16);
    expect(people.find((p) => p.name === 'Sui')?.figure).toBe('sui');
    expect(people.filter((p) => p.at === 'guild')).toHaveLength(10);
    const crowd = Array.from({ length: 40 }, (_, i) => ({ id: `y${i}`, name: 'y' }));
    expect([...figuresFor(crowd).values()].every(Boolean)).toBe(true);
  });
  it('a companion keeps the figure when somebody joins later', () => {
    const before = figuresFor(party);
    const after = figuresFor([...party, { id: 'z', name: 'Z', created: '2026-09-01' }]);
    for (const [id, f] of before) expect(after.get(id)).toBe(f);
  });
  it('every figure is drawn', () => {
    const files = readdirSync(fileURLToPath(new URL('./scene/assets/people', import.meta.url)));
    for (const f of [PLAYER_FIGURE, ...Object.values(OWN_FIGURES), ...STAND_INS]) expect(files).toContain(`${f}.png`);
    expect(STAND_INS).not.toContain(PLAYER_FIGURE);
    for (const f of Object.values(OWN_FIGURES)) expect(STAND_INS).not.toContain(f);
  });
  it('stands where the town says, but a game or a call counts at once', () => {
    const f = { at: 'bridge', walking: false, sit: false, follow: false, doing: null, walk: 1, icon: null, by: 'player' } as const;
    const town = { figures: { a: f, c: { ...f, follow: true, at: null } } };
    const at = (activityOf: (id: string) => Activity): unknown[] => townPeople(party, 'Ann', activityOf, town).map((p) => [p.name, p.at, p.follows]);
    expect(at(idle)).toEqual([['Ann', 'yourHouse', undefined], ['Al', 'bridge', undefined], ['Sui', 'house1', undefined], ['Cy', null, PLAYER_ID]]);
    expect(at(() => 'game').slice(1)).toEqual([['Al', 'portal', undefined], ['Sui', 'portal', undefined], ['Cy', 'portal', undefined]]);
    expect(at(() => 'call')[1]).toEqual(['Al', 'campfire', undefined]);
    const onCall = { figures: { a: { ...f, doing: { kind: 'call' as const } } } };
    expect(townPeople(party, 'Ann', () => 'call', onCall)[1].at).toBe('bridge');
  });
});
