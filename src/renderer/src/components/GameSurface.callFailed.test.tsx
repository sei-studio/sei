/**
 * 261231 (T854): a call pressed in a game view starts in place, so when it
 * cannot start (no microphone) the game's own row has to say why. The real
 * startCall runs, with a microphone that is not there; the row is then drawn
 * from the store. Same stubbed audio as useVoiceStore.callNotice.test.ts.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fail: { name: 'NotFoundError', message: '' }, micStatus: 'granted' }));

vi.mock('../lib/voice/audioQueue', () => ({
  createAudioQueue: () => ({ stop: () => {}, clear: () => {}, duck: () => {}, speaking: () => false, setOutputMuted: () => {} }),
}));
vi.mock('../lib/voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../lib/voice/pitchBus', () => ({ warm: () => {} }));
vi.mock('../lib/voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {}, isVoiceModelReady: async () => true }));
vi.mock('../lib/voice/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/voice/dictation')>()),
  createDictation: async () => {
    throw Object.assign(new Error(h.fail.message), { name: h.fail.name });
  },
}));

const known: Record<string, unknown> = {
  platform: 'win32',
  getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
  permissionsStatus: async () => h.micStatus,
  voiceElevenKeyStatus: async () => ({ present: false }),
  speechPackStatus: async () => ({ packs: {} }),
};
(globalThis as { window?: unknown }).window = {
  sei: new Proxy(known, {
    get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : async () => undefined),
  }),
  addEventListener: () => {},
  removeEventListener: () => {},
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
  clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
};
(globalThis as { document?: unknown }).document ??= { documentElement: { getAttribute: () => 'light' } };

const { useVoiceStore } = await import('../lib/stores/useVoiceStore');
const { useMcDashboardStore } = await import('../lib/stores/useMcDashboardStore');
const { startOrOpenCall } = await import('../lib/callLaunch');
const { GameChromeRow } = await import('./GameSurface');

/** The server renderer reads a store's initial state. */
const row = (): string => {
  Object.assign(useVoiceStore.getInitialState(), useVoiceStore.getState());
  return renderToStaticMarkup(<GameChromeRow characterId="x" revealed={false} onEnd={() => {}} confirmEnd={false} />);
};

/** The phone button, with the Minecraft panel open. */
async function pressCall(): Promise<void> {
  useMcDashboardStore.getState().setLaunch('x', true);
  startOrOpenCall('x');
  await vi.waitFor(() => expect(useVoiceStore.getState().status).toBe('error'), { timeout: 5_000 });
}

describe('a call that cannot start from a game view (T854)', { timeout: 30_000 }, () => {
  beforeEach(() => {
    h.fail = { name: 'NotFoundError', message: '' };
    h.micStatus = 'granted';
    useVoiceStore.setState({ status: 'idle', error: null, participants: [], micBlocked: null } as never);
  });

  it('says that no microphone was found, once, and goes away when closed', async () => {
    expect(row()).not.toContain('role="alert"');
    await pressCall();
    const html = row();
    expect(html.match(/No microphone was found\. Connect one and try again\./g)).toHaveLength(1);
    expect(html).toContain('Close');
    useVoiceStore.getState().clearCallError();
    expect(useVoiceStore.getState()).toMatchObject({ status: 'idle', error: null });
    expect(row()).not.toContain('role="alert"');
  });

  it('says so for a microphone another app holds, too', async () => {
    h.fail = { name: 'NotReadableError', message: '' };
    await pressCall();
    expect(row()).toContain('Your microphone could not be opened.');
  });

  it('leaves refused access to its own card', async () => {
    h.fail = { name: 'NotAllowedError', message: '' };
    await pressCall();
    expect(useVoiceStore.getState().micBlocked).not.toBeNull();
    expect(row()).not.toContain('role="alert"');
  });

  it('closing an old error never touches a running call', () => {
    useVoiceStore.setState({ status: 'live', participants: ['x'] } as never);
    useVoiceStore.getState().clearCallError();
    expect(useVoiceStore.getState()).toMatchObject({ status: 'live', participants: ['x'] });
  });
});
