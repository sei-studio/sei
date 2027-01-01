/**
 * 261231: a call pressed in the WorldLink room editor starts in place. When it
 * could not start the button just came back, without a word. The real startCall
 * runs, with a dictation that fails, as in GameSurface.callFailed.test.tsx; the
 * editor's talk box is then drawn. Without a microphone the call goes on and
 * that box stays, to type in (T912).
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { tagCallSetupStage } from '../../lib/voice/callSetupFailure';

const h = vi.hoisted(() => ({ fail: { name: 'ModelLoadError', message: '', stage: 'stt_boot' }, micStatus: 'granted' }));

vi.mock('../../lib/voice/audioQueue', () => ({
  createAudioQueue: () => ({ stop: () => {}, clear: () => {}, duck: () => {}, speaking: () => false, setOutputMuted: () => {} }),
}));
vi.mock('../../lib/voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../../lib/voice/pitchBus', () => ({ warm: () => {} }));
vi.mock('../../lib/voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {}, isVoiceModelReady: async () => true }));
vi.mock('../../lib/voice/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/voice/dictation')>()),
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

const { useVoiceStore } = await import('../../lib/stores/useVoiceStore');
const { useCallMicStore } = await import('../../lib/voice/callMic');
const { RoomTogether } = await import('./RoomTogether');

const ctx = {
  manifest: { avatar: { x: 10, y: 10, height: 5 }, components: [] },
  state: {},
  vp: { left: 0, top: 0, scale: 1, width: 800, height: 600 },
  analytics: {},
} as never;
/** The server renderer reads a store's initial state. */
const editor = (): string => {
  Object.assign(useVoiceStore.getInitialState(), useVoiceStore.getState());
  Object.assign(useCallMicStore.getInitialState(), useCallMicStore.getState());
  return renderToStaticMarkup(<RoomTogether ctx={ctx} token="t" characterId="x" name="Sui" />);
};
/** What the Call button does once the voice module is there. */
async function dial(): Promise<void> {
  await useVoiceStore.getState().startCall('x');
  await vi.waitFor(() => expect(useVoiceStore.getState().status).toBe('error'), { timeout: 5_000 });
}

describe('a call that cannot start from the room editor', { timeout: 30_000 }, () => {
  beforeEach(() => {
    h.fail = { name: 'ModelLoadError', message: '', stage: 'stt_boot' };
    useVoiceStore.setState({ status: 'idle', error: null, participants: [], micBlocked: null } as never);
  });

  it('says why, once, beside a talk box that still works, and goes away when closed', async () => {
    expect(editor()).not.toContain('role="alert"');
    await dial();
    const html = editor();
    expect(html.match(/Voice recognition could not start\. Check your connection and try again\./g)).toHaveLength(1);
    expect(html).toContain('data-setup-call');
    useVoiceStore.getState().clearCallError();
    expect(editor()).not.toContain('role="alert"');
  });

  it('goes on without a microphone, with the box to type in still there (T912)', async () => {
    h.fail = { name: 'NotFoundError', message: '', stage: 'mic_capture' };
    await useVoiceStore.getState().startCall('x');
    await vi.waitFor(() => expect(useVoiceStore.getState().status).toBe('live'), { timeout: 10_000 });
    const html = editor();
    expect(html).toContain('No microphone found. You can type instead');
    expect(html).toContain('No microphone, press to try again');
    expect(html).toContain('Say something to Sui');
    expect(html).not.toContain('data-setup-call');
    // One box: the editor's own, not the call screen's.
    expect(html).not.toContain('data-testid="call-typing"');
    // A mic turns up: the box stays (a line may be half written), the note goes.
    useCallMicStore.setState({ missing: null, notice: false });
    expect(editor()).toContain('Say something to Sui');
    expect(editor()).not.toContain('No microphone');
    useVoiceStore.getState().endCall();
    expect(editor()).toContain('data-setup-call');
  });

  it('leaves refused access to its own card', async () => {
    h.fail = { name: 'NotAllowedError', message: '', stage: 'mic_capture' };
    await dial();
    expect(useVoiceStore.getState().micBlocked).not.toBeNull();
    expect(editor()).not.toContain('role="alert"');
  });
});
