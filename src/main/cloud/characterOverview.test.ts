import { describe, it, expect, vi } from 'vitest';
import { characterOverviewInfo, type OverviewDeps } from './characterOverview';

const ME = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '22222222-2222-4222-8222-222222222222';
const ID = '33333333-3333-4333-8333-333333333333';

function deps(over: Partial<OverviewDeps> & { character?: Record<string, unknown> | null } = {}): OverviewDeps {
  const { character = { id: ID, owner: AUTHOR, is_default: false }, ...rest } = over;
  return {
    getCharacter: async () => character as never,
    currentUserId: () => ME,
    profileNames: vi.fn(async () => new Map([[AUTHOR, 'kitsune']])),
    addCounts: async () => new Map([[ID, 72]]),
    sampleVoiceId: () => 'v-sarah',
    pictureState: vi.fn(async () => null),
    ...rest,
  };
}

describe('characterOverviewInfo (profile Overview, 261110)', () => {
  it("someone else's companion: the author's name and the add count", async () => {
    expect(await characterOverviewInfo(ID, deps())).toEqual({ creatorName: 'kitsune', addCount: 72, sampleVoiceId: 'v-sarah', share: null });
  });

  it('no count read while the counts are hidden (addCounts null)', async () => {
    expect((await characterOverviewInfo(ID, deps({ addCounts: null }))).addCount).toBeNull();
  });

  it('no author name for your own companions or a built-in, and no lookup', async () => {
    const own = deps({ character: { id: ID, owner: ME, is_default: false } });
    expect((await characterOverviewInfo(ID, own)).creatorName).toBeNull();
    expect(own.profileNames).not.toHaveBeenCalled();
    const builtin = deps({ character: { id: ID, owner: AUTHOR, is_default: true } });
    expect((await characterOverviewInfo(ID, builtin)).creatorName).toBeNull();
  });

  it('your own companion: what its picture means for sharing, asked for your own only', async () => {
    const own = async (p: { state: string; reason: string | null } | null, shared = true) =>
      (await characterOverviewInfo(ID, deps({ character: { id: ID, owner: ME, is_default: false, shared }, pictureState: async () => p }))).share;
    expect(await own({ state: 'open', reason: null })).toBeNull();
    expect(await own(null)).toBeNull();
    expect(await own({ state: 'waiting', reason: null })).toEqual({ state: 'waiting' });
    expect(await own({ state: 'waiting', reason: null }, false)).toBeNull();
    expect(await own({ state: 'blocked', reason: 'violence' }, false)).toEqual({ state: 'blocked', reason: 'violence' });
    expect(await own({ state: 'blocked', reason: 'something new' })).toEqual({ state: 'blocked', reason: null });
    const foreign = deps();
    await characterOverviewInfo(ID, foreign);
    expect(foreign.pictureState).not.toHaveBeenCalled();
    const offline = deps({ character: { id: ID, owner: ME, shared: true }, pictureState: async () => Promise.reject(new Error('offline')) });
    expect((await characterOverviewInfo(ID, offline)).share).toBeNull();
  });

  it('never throws: failures read as unknown', async () => {
    const broken = deps({
      profileNames: async () => {
        throw new Error('offline');
      },
      addCounts: async () => {
        throw new Error('offline');
      },
      sampleVoiceId: () => {
        throw new Error('bad metadata');
      },
    });
    expect(await characterOverviewInfo(ID, broken)).toEqual({
      creatorName: null,
      addCount: null,
      sampleVoiceId: null,
      share: null,
    });
    expect(await characterOverviewInfo(ID, deps({ character: null }))).toEqual({
      creatorName: null,
      addCount: null,
      sampleVoiceId: null,
      share: null,
    });
  });
});
