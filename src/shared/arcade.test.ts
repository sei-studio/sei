/** The town as the companions know it, with and without the Arcade (T845). */
import { afterEach, describe, expect, it, vi } from 'vitest';

const ARCADE = 'arcade' as string as 'portal';
const party = [{ id: 'a', name: 'Ann', created: '2026-01-01' }];
async function town(built: boolean): Promise<typeof import('./town')> {
  vi.resetModules();
  vi.doMock('./arcade', () => ({ ARCADE_BUILT: built }));
  return import('./town');
}
afterEach(() => { vi.doUnmock('./arcade'); });

describe('the Arcade', () => {
  it('until it stands, nobody hears of it, nobody can be sent there, and chess is played at the portal', async () => {
    const t = await town(false), r = t.rosterOf(party, 'Mika');
    expect(t.townText(r, 'a')).not.toMatch(/arcade/i);
    expect(t.placeList(r, 'a')).not.toMatch(/arcade/i);
    expect(t.resolveTown('the arcade', r, 'a')).toBeNull();
    expect(t.isTownPlace('arcade')).toBe(false);
    expect(t.TOWN_PLACES).not.toContain('arcade');
    expect([t.placeOfDoing({ kind: 'chess' }), t.placeOfDoing({ kind: 'draw' })]).toEqual(['portal', 'portal']);
  });
  it('once it stands it is a place like the others', async () => {
    const t = await town(true), r = t.rosterOf(party, 'Mika');
    expect(t.townText(r, 'a')).toContain('It has a campfire, guild, portal, Arcade, lookout tower,');
    expect(t.placeList(r, 'a')).toContain('portal, Arcade, lookout tower');
    for (const w of ['arcade', 'to the Arcade', 'the game hall']) expect(t.resolveTown(w, r, 'a')).toEqual({ place: 'arcade' });
    expect([t.atPlace(ARCADE, r, 'a'), t.toPlace(ARCADE, r, 'a')]).toEqual(['at the Arcade', 'to the Arcade']);
    expect(t.isTownPlace('arcade')).toBe(true);
    expect(t.placeKind(ARCADE)).toBe('arcade');
    expect([t.placeOfDoing({ kind: 'chess' }), t.placeOfDoing({ kind: 'draw' })]).toEqual(['arcade', 'arcade']);
    expect([t.placeOfDoing({ kind: 'game', game: 'Minecraft' }), t.placeOfDoing({ kind: 'share' }), t.placeOfDoing({ kind: 'call' })]).toEqual(['portal', 'tower', 'campfire']);
  });
});
