/** T904: the classic app and a build without the island do not load the town, and every channel of it still has its function. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IpcChannel } from '../../shared/ipc';

const loaded = vi.hoisted(() => [] as string[]);
vi.mock('./town', () => {
  loaded.push('town');
  return { townForTurn: async () => 'her turn', townForget: async () => {}, townRefresh: () => {}, townWindowGone: () => {} };
});
vi.mock('./grow', () => {
  loaded.push('grow');
  return { growBeforeWipe: async () => {} };
});
import { growBeforeWipe, TOWN_ASKED, TOWN_SENT, townCalls, townForget, townForTurn, townRefresh, townWindowGone } from './door';

afterEach(() => vi.unstubAllEnvs());
const turn = (cfg: object, inGame = false): Promise<unknown> => townForTurn('a', cfg as never, { inGame });

describe('the door of the town', () => {
  it('in a build without the island nothing is loaded, whatever the settings say', async () => {
    vi.stubEnv('VITE_SEI_ISLAND', '');
    expect(await turn({ home_view: 'island' })).toBeNull();
    await townForget('a', true);
    await growBeforeWipe();
    townRefresh();
    townWindowGone();
    expect(townCalls()).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(loaded).toEqual([]);
  });
  it('a chat turn on the classic home, or in a game, does not load it either; on the island it does', async () => {
    vi.stubEnv('VITE_SEI_ISLAND', '1');
    for (const cfg of [{}, { home_view: 'classic' }]) expect(await turn(cfg)).toBeNull();
    expect(await turn({ home_view: 'island' }, true)).toBeNull();
    expect(loaded).toEqual([]);
    expect(await turn({ home_view: 'island' })).toBe('her turn');
    expect(loaded).toEqual(['town']);
  });
  it('every channel the window can use has one function, and nothing else has', async () => {
    vi.doUnmock('./town');
    vi.doUnmock('./grow');
    vi.resetModules();
    const { ASKED, SENT } = await import('./townIpc');
    expect(Object.keys(SENT).sort()).toEqual([...TOWN_SENT].sort());
    expect(Object.keys(ASKED).sort()).toEqual([...TOWN_ASKED].sort());
    const pushes = [IpcChannel.town.changed, IpcChannel.town.gesture, IpcChannel.islandAccount.changed, IpcChannel.quests.done];
    const all = [IpcChannel.town, IpcChannel.islandAccount, IpcChannel.quests].flatMap((g) => Object.values(g) as string[]);
    expect([...TOWN_SENT, ...TOWN_ASKED, ...pushes].sort()).toEqual(all.sort());
  });
  it('what everybody loads asks for the town only through here', () => {
    const read = (f: string): string => readFileSync(path.join(__dirname, '..', f), 'utf8');
    for (const f of ['ipc.ts', 'index.ts', 'chat/chatService.ts', 'auth/exportBuilder.ts', 'profile/localImport.ts', 'islandDesktop/keeps.ts', 'islandDesktop/quietStart.ts']) {
      const from = [...read(f).matchAll(/^import (?!type).*?from '([^']+)';$/gms)].map((m) => m[1]);
      expect(from.filter((x) => /town\/(?!door)|shared\/(town|townActs|townDay|grow|quests)$/.test(x)), f).toEqual([]);
    }
  });
});
