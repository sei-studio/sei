/** Who stands where in the town (T845). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { PLAYER_ID, residentOf, townPeople, type Activity } from './people';

const party = [
  { id: 'c', name: 'Cy', created: '2026-03-01' },
  { id: 'a', name: 'Al', created: '2026-01-01' },
  { id: DEFAULT_CHARACTER_UUIDS.sui, name: 'Sui', created: '2026-02-01' },
];
const idle = (): Activity => null;

describe('town people', () => {
  it('houses follow who joined first, not who chatted last', () => {
    expect(residentOf(party, 'house1')?.id).toBe('a');
    expect(residentOf([...party].reverse(), 'house1')?.id).toBe('a');
    expect(residentOf(party, 'house4')).toBeNull();
    expect(residentOf(party, 'portal')).toBeNull();
  });
  it('the player comes first and always from their own house', () => {
    expect(townPeople(party, 'Ann', idle)[0]).toMatchObject({ id: PLAYER_ID, name: 'Ann', isPlayer: true, at: 'yourHouse' });
  });
  it('stands at home, or where the activity is', () => {
    const doing: Record<string, Activity> = { a: 'call', c: 'game' };
    const at = Object.fromEntries(townPeople(party, 'Ann', (id) => doing[id] ?? null).map((p) => [p.name, p.at]));
    expect(at).toEqual({ Ann: 'yourHouse', Al: 'campfire', Sui: 'house2', Cy: 'portal' });
    expect(townPeople(party, 'Ann', () => 'share')[1].at).toBe('tower');
  });
  it('known companions have their own figure, a party over four still shows', () => {
    const many = [...party, ...['x', 'y'].map((id) => ({ id, name: id, created: '2026-05-01' }))];
    const people = townPeople(many, 'Ann', idle);
    expect(people).toHaveLength(6);
    expect(people.find((p) => p.name === 'Sui')?.figure).toBe('sui');
    expect(people.find((p) => p.id === 'y')).toMatchObject({ figure: 'companion', at: 'guild' });
  });
});
