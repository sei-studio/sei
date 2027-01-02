/**
 * 261231 (T854): a call pressed in a game view starts in place, so when it
 * cannot start (no speech recognition) the game's own row has to say why. The
 * real startCall runs, with a dictation that fails; the row is then drawn from
 * the store. Without a microphone there is nothing to excuse any more (T912):
 * the call goes on and the row says the player can type. Same stubbed audio as useVoiceStore.callNotice.test.ts.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { tagCallSetupStage } from '../lib/voice/callSetupFailure';

const h = vi.hoisted(() => ({ fail: { name: 'ModelLoadError', message: '', stage: 'stt_boot' }, micStatus: 'granted' }));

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
    throw tagCallSetupStage(Object.assign(new Error(h.fail.message), { name: h.fail.name }), h.fail.stage as never);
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
const { useCallMicStore } = await import('../lib/voice/callMic');
const { useMcDashboardStore } = await import('../lib/stores/useMcDashboardStore');
const { startOrOpenCall } = await import('../lib/callLaunch');
const { GameChromeRow } = await import('./GameSurface');

/** The server renderer reads a store's initial state. */
const row = (chat?: 'beside' | 'hidden'): string => {
  Object.assign(useVoiceStore.getInitialState(), useVoiceStore.getState());
  Object.assign(useCallMicStore.getInitialState(), useCallMicStore.getState());
  const expand = chat ? { expanded: chat === 'hidden', unread: false, onToggle: () => {} } : undefined;
  return renderToStaticMarkup(<GameChromeRow characterId="x" revealed={false} onEnd={() => {}} confirmEnd={false} expand={expand} />);
};

/** The phone button, with the Minecraft panel open. */
async function pressCall(status: 'error' | 'live' = 'error'): Promise<void> {
  useMcDashboardStore.getState().setLaunch('x', true);
  startOrOpenCall('x');
  await vi.waitFor(() => expect(useVoiceStore.getState().status).toBe(status), { timeout: 10_000 });
}

describe('a call that cannot start from a game view (T854)', { timeout: 30_000 }, () => {
  beforeEach(() => {
    h.fail = { name: 'ModelLoadError', message: '', stage: 'stt_boot' };
    h.micStatus = 'granted';
    useVoiceStore.setState({ status: 'idle', error: null, participants: [], micBlocked: null } as never);
  });

  it('says why, once, and goes away when closed', async () => {
    expect(row()).not.toContain('role="alert"');
    await pressCall();
    const html = row();
    expect(html.match(/Voice recognition could not start\. Check your connection and try again\./g)).toHaveLength(1);
    expect(html).toContain('Close');
    useVoiceStore.getState().clearCallError();
    expect(useVoiceStore.getState()).toMatchObject({ status: 'idle', error: null });
    expect(row()).not.toContain('role="alert"');
  });

  it.each([
    ['NotFoundError', 'No microphone found. You can type instead'],
    ['NotReadableError', 'Another app seems to be using your microphone.'],
  ])('goes on without a microphone (%s) and says so (T912)', async (name, line) => {
    h.fail = { name, message: '', stage: 'mic_capture' };
    await pressCall('live');
    expect(useVoiceStore.getState()).toMatchObject({ participants: ['x'], error: null });
    // The chat is beside the game: its composer is the box to type in.
    const beside = row('beside');
    expect(beside).toContain(line);
    expect(beside).toContain('No microphone, press to try again');
    expect(beside).not.toContain('data-testid="call-typing"');
    expect(beside).not.toContain('role="alert"');
    expect(row('hidden')).toContain('data-testid="call-typing"');
    // Draw! has no chat to hide, and a box of its own.
    expect(row()).not.toContain('data-testid="call-typing"');
    useVoiceStore.getState().endCall();
    expect(row()).not.toContain('data-testid="call-no-mic"');
  });

  it('leaves refused access to its own card', async () => {
    h.fail = { name: 'NotAllowedError', message: '', stage: 'mic_capture' };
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
