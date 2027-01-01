/** Who stands where in the town (T845). */
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { placeOfDoing, type TownDoing } from '@shared/town';
import { HOUSES, OWN_FIGURES, PLAYER_FIGURE, PLAYER_ID, residentOf, townPeople, type Activity, type Looks } from './people';

const sui = { id: DEFAULT_CHARACTER_UUIDS.sui, name: 'Sui', created: '2026-02-01' };
const party = [
  { id: 'c', name: 'Cy', created: '2026-03-01' },
  { id: 'a', name: 'Al', created: '2026-01-01' },
  sui,
];
const idle = (): Activity => null;
const looks: Looks = { you: null, companions: new Map(party.map((c) => [c.id, { hair: 'Bob', topColor: `#0000${c.id.charCodeAt(0).toString(16)}` }])) };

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
    expect(townPeople(party, 'Ann', idle, looks)[0]).toMatchObject({ id: PLAYER_ID, name: 'Ann', isPlayer: true, at: 'yourHouse' });
  });
  it('stands at home, or where the activity is', () => {
    const doing: Record<string, Activity> = { a: 'call', c: 'game' };
    const at = Object.fromEntries(townPeople(party, 'Ann', (id) => doing[id] ?? null, looks).map((p) => [p.name, p.at]));
    expect(at).toEqual({ Ann: 'yourHouse', Al: 'campfire', Sui: 'house1', Cy: 'portal' });
    expect(townPeople(party, 'Ann', () => 'share', looks)[1].at).toBe('tower');
  });
  it('a party over the houses still shows everybody', () => {
    const many = [...party, ...Array.from({ length: 12 }, (_, i) => ({ id: `x${i}`, name: `X${i}`, created: `2026-05-${10 + i}` }))];
    const people = townPeople(many, 'Ann', idle, { you: null, companions: new Map(many.map((c) => [c.id, {}])) });
    expect(people).toHaveLength(16);
    expect(people.filter((p) => p.at === 'guild')).toHaveLength(10);
  });
  it('Sui has the figure drawn for her, the others wear their look', () => {
    const figures = Object.fromEntries(townPeople(party, 'Ann', idle, looks).map((p) => [p.name, p.figure]));
    expect(figures.Sui).toBe('sui');
    expect(JSON.parse(figures.Al)).toEqual(looks.companions.get('a'));
  });
  it('the player wears their own look, or the plain figure', () => {
    expect(townPeople(party, 'Ann', idle, looks)[0].figure).toBe(PLAYER_FIGURE);
    const you = { hair: 'Afro' };
    expect(JSON.parse(townPeople(party, 'Ann', idle, { ...looks, you })[0].figure)).toEqual(you);
  });
  it('somebody who is still being looked at comes later, nobody stands in', () => {
    const people = townPeople(party, 'Ann', idle, { you: null, companions: new Map() });
    expect(people.map((p) => p.name)).toEqual(['Ann', 'Sui']);
  });
  it('every figure is drawn', () => {
    const files = readdirSync(fileURLToPath(new URL('./scene/assets/people', import.meta.url)));
    for (const f of [PLAYER_FIGURE, ...Object.values(OWN_FIGURES)]) expect(files).toContain(`${f}.png`);
  });
  it('stands where the town says, but a game or a call counts at once', () => {
    const f = { at: 'bridge', walking: false, sit: false, follow: false, doing: null, walk: 1, icon: null, by: 'player' } as const;
    const town = { figures: { a: f, c: { ...f, follow: true, at: null } } };
    const at = (activityOf: (id: string) => Activity): unknown[] => townPeople(party, 'Ann', activityOf, looks, town).map((p) => [p.name, p.at, p.follows]);
    expect(at(idle)).toEqual([['Ann', 'yourHouse', undefined], ['Al', 'bridge', undefined], ['Sui', 'house1', undefined], ['Cy', null, PLAYER_ID]]);
    expect(at(() => 'game').slice(1)).toEqual([['Al', 'portal', undefined], ['Sui', 'portal', undefined], ['Cy', 'portal', undefined]]);
    expect(at(() => 'call')[1]).toEqual(['Al', 'campfire', undefined]);
    // Our own games are played at the Arcade; one behind the Portal stays there.
    const playing = (doing: TownDoing) => townPeople(party, 'Ann', () => 'game', looks, { figures: { a: { ...f, at: placeOfDoing(doing), doing } } })[1].at;
    expect([playing({ kind: 'chess' }), playing({ kind: 'board', game: 'Fleet Battle' }), playing({ kind: 'game', game: 'Minecraft' })]).toEqual(['arcade', 'arcade', 'portal']);
    const onCall = { figures: { a: { ...f, doing: { kind: 'call' as const } } } };
    expect(townPeople(party, 'Ann', () => 'call', looks, onCall)[1].at).toBe('bridge');
  });
});
