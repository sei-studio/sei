import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceVoiceStatus } from '@shared/deviceVoice';

type Packs = Record<string, { state: 'absent' | 'downloading' | 'ready'; bytes: number; pct?: number }>;
const h = vi.hoisted(() => ({
  listener: null as null | ((push: { packs: Packs }) => void),
  off: vi.fn(),
  ensure: vi.fn(),
  status: vi.fn(),
  track: vi.fn(),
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
    voiceDeviceVoiceStatus: h.status,
    track: h.track,
  },
}));

import {
  DEVICE_VOICE_QUIET_MS,
  DEVICE_VOICE_UNPACK_QUIET_MS,
  deviceVoiceCallNotice,
  deviceVoiceFailureNotice,
  deviceVoiceOutcomeNotice,
  deviceVoiceReadAloudNotice,
  deviceVoiceUnsupported,
  packWaitStep,
  requestDeviceVoice,
} from './deviceVoice';

const B = 82_038_311;
const push = (state: 'absent' | 'downloading' | 'ready', pct?: number): void =>
  h.listener?.({
    packs: {
      'tts-en': { state, bytes: B, ...(pct !== undefined ? { pct } : {}) },
      'tts-zh': { state: 'absent', bytes: 1 },
    },
  });
/** Let the failure's status ask (a promise chain) settle. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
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
  h.status.mockReset();
  h.track.mockReset();
  h.duringEnsure = [];
});
afterEach(() => {
  vi.useRealTimers();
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
    expect(deviceVoiceOutcomeNotice({ kind: 'ready' })).toBe('[on-device voice ready]');
  });

  it('the failure line follows the error class', () => {
    const connection = "[the free on-device voice couldn't download, check your connection]";
    for (const c of ['network', 'stall', 'http_4xx', 'http_5xx']) expect(deviceVoiceFailureNotice(c)).toBe(connection);
    expect(deviceVoiceFailureNotice('disk_full')).toBe(
      "[the free on-device voice couldn't download, not enough disk space]",
    );
    expect(deviceVoiceFailureNotice('disk_permission')).toBe("[the free on-device voice couldn't be saved to disk]");
    const later = "[the free on-device voice couldn't download, try again later]";
    for (const c of ['corrupt', 'size_mismatch', 'other', undefined]) expect(deviceVoiceFailureNotice(c)).toBe(later);
    expect(deviceVoiceOutcomeNotice({ kind: 'failed', errorClass: 'disk_full' })).toBe(
      "[the free on-device voice couldn't download, not enough disk space]",
    );
    const full: DeviceVoiceStatus = { state: 'failed', packId: 'tts-en', bytes: B, errorClass: 'disk_full' };
    expect(deviceVoiceCallNotice(full)).toBe("[the free on-device voice couldn't download, not enough disk space]");
  });

  it('a language with no free voice gets its own honest line, never a download line', () => {
    const s: DeviceVoiceStatus = { state: 'not_needed', reason: 'unsupported_language' };
    const line = "[there's no free on-device voice for this language yet, add an ElevenLabs key in Playtime]";
    expect(deviceVoiceReadAloudNotice(s)).toBe(line);
    expect(deviceVoiceUnsupported(s)).toBe(true);
    // The call says it when her first line cannot be voiced (useVoiceStore).
    expect(deviceVoiceCallNotice(s)).toBeNull();
    expect(deviceVoiceUnsupported({ state: 'not_needed', reason: 'own_key' })).toBe(false);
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
    expect(outcome).toHaveBeenCalledWith({ kind: 'ready' });
    expect(h.off).toHaveBeenCalled();
    push('absent');
    expect(outcome).toHaveBeenCalledTimes(1);
  });

  it("the companion's id rides along when given (her language decides)", async () => {
    h.ensure.mockResolvedValue({ state: 'not_needed', reason: 'unsupported_language' });
    const req = await requestDeviceVoice('read_aloud', vi.fn(), { characterId: 'sui' });
    expect(h.ensure).toHaveBeenCalledWith({ trigger: 'read_aloud', characterId: 'sui' });
    expect(deviceVoiceUnsupported(req.status)).toBe(true);
  });

  it('reports a failed download with the error class main kept', async () => {
    h.ensure.mockResolvedValue(downloading(true));
    h.status.mockResolvedValue({ state: 'failed', packId: 'tts-en', bytes: B, errorClass: 'disk_full' });
    const outcome = vi.fn();
    await requestDeviceVoice('read_aloud', outcome, { characterId: 'sui' });
    push('downloading');
    push('absent');
    await settle();
    expect(h.status).toHaveBeenCalledWith({ characterId: 'sui' });
    expect(outcome).toHaveBeenCalledTimes(1);
    expect(outcome).toHaveBeenCalledWith({ kind: 'failed', errorClass: 'disk_full' });
    expect(h.off).toHaveBeenCalled();
  });

  it("a failure main no longer describes (or a failed ask) reads as 'other'", async () => {
    for (const answer of [
      () => h.status.mockResolvedValue({ state: 'needed', packId: 'tts-en', bytes: B }),
      () => h.status.mockRejectedValue(new Error('gone')),
    ]) {
      answer();
      h.ensure.mockResolvedValue(downloading(true));
      const outcome = vi.fn();
      await requestDeviceVoice('call', outcome);
      push('downloading');
      push('absent');
      await settle();
      expect(outcome).toHaveBeenCalledWith({ kind: 'failed', errorClass: 'other' });
    }
  });

  it('no update for 90 s ends the wait as a stall', async () => {
    vi.useFakeTimers();
    h.ensure.mockResolvedValue(downloading(true));
    const outcome = vi.fn();
    await requestDeviceVoice('call', outcome);
    push('downloading', 10);
    vi.advanceTimersByTime(DEVICE_VOICE_QUIET_MS - 1000);
    push('downloading', 40); // progress resets the clock
    vi.advanceTimersByTime(DEVICE_VOICE_QUIET_MS - 1000);
    expect(outcome).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(outcome).toHaveBeenCalledWith({ kind: 'failed', errorClass: 'stall' });
    expect(h.track).toHaveBeenCalledWith('device_voice_setup', { stage: 'stalled', trigger: 'call', pack: 'tts-en', pct: 40 });
    expect(h.off).toHaveBeenCalled();
    // A late push after the stall changes nothing.
    push('ready');
    expect(outcome).toHaveBeenCalledTimes(1);
  });

  it('the same pct again is not progress; the unpack after 100% gets longer', async () => {
    vi.useFakeTimers();
    h.ensure.mockResolvedValue(downloading(true));
    const outcome = vi.fn();
    await requestDeviceVoice('call', outcome);
    push('downloading', 50);
    vi.advanceTimersByTime(DEVICE_VOICE_QUIET_MS - 1000);
    push('downloading', 50);
    vi.advanceTimersByTime(1000);
    expect(outcome).toHaveBeenCalledWith({ kind: 'failed', errorClass: 'stall' });

    const outcome2 = vi.fn();
    await requestDeviceVoice('call', outcome2);
    push('downloading', 100);
    vi.advanceTimersByTime(DEVICE_VOICE_QUIET_MS + 1000);
    expect(outcome2).not.toHaveBeenCalled();
    push('ready');
    expect(outcome2).toHaveBeenCalledWith({ kind: 'ready' });
    expect(DEVICE_VOICE_UNPACK_QUIET_MS).toBeGreaterThan(DEVICE_VOICE_QUIET_MS);
  });

  it('a stall with no push at all after main said downloading', async () => {
    vi.useFakeTimers();
    h.ensure.mockResolvedValue(downloading(true));
    const outcome = vi.fn();
    await requestDeviceVoice('read_aloud', outcome);
    vi.advanceTimersByTime(DEVICE_VOICE_QUIET_MS);
    expect(outcome).toHaveBeenCalledWith({ kind: 'failed', errorClass: 'stall' });
  });

  it('cancel stops the stall timer', async () => {
    vi.useFakeTimers();
    h.ensure.mockResolvedValue(downloading(true));
    const outcome = vi.fn();
    const req = await requestDeviceVoice('call', outcome);
    req.cancel();
    vi.advanceTimersByTime(DEVICE_VOICE_UNPACK_QUIET_MS * 2);
    expect(outcome).not.toHaveBeenCalled();
  });

  it('pushes that land before main answers are not lost (listener goes up first)', async () => {
    h.ensure.mockImplementation(async () => {
      push('downloading');
      push('ready');
      return downloading(true);
    });
    const outcome = vi.fn();
    await requestDeviceVoice('call', outcome);
    expect(outcome).toHaveBeenCalledWith({ kind: 'ready' });
  });

  it('joining a download already running: its end counts even without a fresh downloading push', async () => {
    h.ensure.mockResolvedValue(downloading(false));
    const outcome = vi.fn();
    await requestDeviceVoice('call', outcome);
    push('absent');
    await settle();
    expect(outcome).toHaveBeenCalledWith({ kind: 'failed', errorClass: 'other' });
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
