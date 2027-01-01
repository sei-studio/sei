/** What closing the last window ends, and what it leaves (T904). */
import { describe, expect, it } from 'vitest';
import { lastWindowClosed, type LastWindowDeps } from './lastWindowClosed';

async function close(platform: NodeJS.Platform, o: { room?: boolean; island?: boolean; leaving?: boolean; update?: boolean; inGame?: boolean } = {}): Promise<string[]> {
  const did: string[] = [];
  const d: LastWindowDeps = {
    platform,
    keepRunning: () => !!(o.room || o.island),
    islandOn: () => !!o.island,
    leaving: () => !!o.leaving,
    endSessions: async () => void did.push('sessions end'),
    tellOnce: () => void did.push('told'),
    updateReady: () => !!o.update,
    companionsInGame: () => !!o.inGame,
    quit: (r) => void did.push(`quit ${r}`),
    restartForIsland: async (r) => void did.push(`restart ${r}`),
  };
  await lastWindowClosed(d);
  return did;
}

describe('Windows', () => {
  it('quits, as ever, when nothing is on the desktop', async () => {
    expect(await close('win32')).toEqual(['quit window_closed']);
    expect(await close('win32', { inGame: true, update: true })).toEqual(['quit window_closed']);
  });
  it('with the island on, ends what runs and stays', async () => {
    expect(await close('win32', { island: true, inGame: true })).toEqual(['told', 'sessions end']);
    expect(await close('win32', { island: true, room: true })).toEqual(['told', 'sessions end']);
    expect(await close('win32', { island: true, update: true })).toEqual(['told', 'sessions end']);
  });
  it('with only her room on the desktop, leaves everything as it was', async () => {
    expect(await close('win32', { room: true, inGame: true })).toEqual([]);
  });
  it('does not hold up a restart into an update', async () => {
    expect(await close('win32', { island: true, leaving: true })).toEqual(['quit window_closed']);
  });
});

describe('macOS', () => {
  it('stays, and only tells where the island is switched off', async () => {
    expect(await close('darwin')).toEqual([]);
    expect(await close('darwin', { inGame: true, island: true })).toEqual(['told']);
  });
  it('quits for an update, and restarts when the island has to come back', async () => {
    expect(await close('darwin', { update: true })).toEqual(['quit update_ready_window_closed']);
    expect(await close('darwin', { update: true, island: true })).toEqual(['restart update_ready_window_closed']);
    expect(await close('darwin', { update: true, island: true, inGame: true })).toEqual(['told']);
  });
  it('does not restart a second time when the update closes the windows', async () => {
    expect(await close('darwin', { update: true, island: true, leaving: true })).toEqual(['quit update_ready_window_closed']);
  });
});
