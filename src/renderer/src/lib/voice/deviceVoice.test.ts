import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceVoiceStatus } from '@shared/deviceVoice';

type Packs = Record<string, { state: 'absent' | 'downloading' | 'ready'; bytes: number; pct?: number }>;
const h = vi.hoisted(() => ({
  listener: null as null | ((push: { packs: Packs }) => void),
  off: vi.fn(),
  ensure: vi.fn(),
  /** Pushes main sends while the ensure is in flight. */
  duringEnsure: [] as Packs[],
}));
vi.mock('../ipcClient', () => ({
  sei: {
    onSpeechPackState: (cb: (push: { packs: Packs }) => void) => {
      h.listener = cb;
      return h.off;
    },
    voiceDeviceVoiceEnsure: h.ensure,
  },
}));

import {
  deviceVoiceCallNotice,
  deviceVoiceOutcomeNotice,
  deviceVoiceReadAloudNotice,
  packWaitStep,
  requestDeviceVoice,
} from './deviceVoice';

const B = 82_038_311;
const push = (state: 'absent' | 'downloading' | 'ready'): void =>
  h.listener?.({ packs: { 'tts-en': { state, bytes: B }, 'tts-zh': { state: 'absent', bytes: 1 } } });
const downloading = (started: boolean): DeviceVoiceStatus => ({
  state: 'downloading',
  packId: 'tts-en',
  bytes: B,
  pct: 0,
  started,
});

beforeEach(() => {
  h.listener = null;
  h.off.mockClear();
  h.ensure.mockReset();
  h.duringEnsure = [];
});

describe('packWaitStep', () => {
  it("ready ends the wait; 'absent' is a failure only after the download was seen running", () => {
    expect(packWaitStep(false, 'ready')).toBe('ready');
    expect(packWaitStep(false, 'absent')).toBeNull();
    expect(packWaitStep(true, 'absent')).toBe('failed');
    expect(packWaitStep(true, 'downloading')).toBeNull();
    expect(packWaitStep(true, undefined)).toBeNull();
  });
});

describe('notices', () => {
  it('one quiet line per state, nothing when no download is involved', () => {
    expect(deviceVoiceCallNotice(downloading(true))).toBe(
      '[downloading a free on-device voice, replies show as text until it is ready]',
    );
    expect(deviceVoiceReadAloudNotice(downloading(false))).toBe(
      '[downloading a free on-device voice, replies will be read aloud once it is ready]',
    );
    const failed: DeviceVoiceStatus = { state: 'failed', packId: 'tts-en', bytes: B, errorClass: 'network' };
    expect(deviceVoiceCallNotice(failed)).toBe("[the free on-device voice couldn't download, check your connection]");
    expect(deviceVoiceReadAloudNotice(failed)).toBe("[the free on-device voice couldn't download, check your connection]");
    for (const s of [null, { state: 'not_needed', reason: 'own_key' } as DeviceVoiceStatus]) {
      expect(deviceVoiceCallNotice(s)).toBeNull();
      expect(deviceVoiceReadAloudNotice(s)).toBeNull();
    }
    expect(deviceVoiceOutcomeNotice('ready')).toBe('[on-device voice ready]');
  });
});

describe('requestDeviceVoice', () => {
  it('follows a started download to ready, then stops listening', async () => {
    h.ensure.mockResolvedValue(downloading(true));
    const outcome = vi.fn();
    const req = await requestDeviceVoice('call', outcome);
    expect(h.ensure).toHaveBeenCalledWith({ trigger: 'call' });
    expect(req.status).toEqual(downloading(true));
    push('absent'); // main's state before the download starts: not a failure
    push('downloading');
    expect(outcome).not.toHaveBeenCalled();
    push('ready');
    expect(outcome).toHaveBeenCalledWith('ready');
    expect(h.off).toHaveBeenCalled();
    push('absent');
    expect(outcome).toHaveBeenCalledTimes(1);
  });

  it('reports a failed download (running, then absent again)', async () => {
    h.ensure.mockResolvedValue(downloading(true));
    const outcome = vi.fn();
    await requestDeviceVoice('read_aloud', outcome);
    push('downloading');
    push('absent');
    expect(outcome).toHaveBeenCalledWith('failed');
  });

  it('pushes that land before main answers are not lost (listener goes up first)', async () => {
    h.ensure.mockImplementation(async () => {
      push('downloading');
      push('ready');
      return downloading(true);
    });
    const outcome = vi.fn();
    await requestDeviceVoice('call', outcome);
    expect(outcome).toHaveBeenCalledWith('ready');
  });

  it('joining a download already running: its end counts even without a fresh downloading push', async () => {
    h.ensure.mockResolvedValue(downloading(false));
    const outcome = vi.fn();
    await requestDeviceVoice('call', outcome);
    push('absent');
    expect(outcome).toHaveBeenCalledWith('failed');
  });

  it('not needed / failed / a broken bridge: no wait is left behind', async () => {
    for (const answer of [
      { state: 'not_needed', reason: 'cloud' },
      { state: 'failed', packId: 'tts-en', bytes: B, errorClass: 'http_5xx' },
    ]) {
      h.off.mockClear();
      h.ensure.mockResolvedValue(answer);
      const outcome = vi.fn();
      const req = await requestDeviceVoice('call', outcome);
      expect(req.status).toEqual(answer);
      expect(h.off).toHaveBeenCalled();
      push('ready');
      expect(outcome).not.toHaveBeenCalled();
    }
    h.ensure.mockRejectedValue(new Error('no handler'));
    const req = await requestDeviceVoice('call', vi.fn());
    expect(req.status).toBeNull();
  });
});
