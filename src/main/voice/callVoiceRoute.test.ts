import { afterEach, describe, expect, it } from 'vitest';
import {
  _resetCallVoiceForTests,
  callVoiceRouteOf,
  noteCallLineFailed,
  noteCallLineVoiced,
  resetCallVoice,
  takeCallVoiceProps,
} from './callVoiceRoute';

afterEach(() => _resetCallVoiceForTests());

describe('callVoiceRoute', () => {
  it('groups providers into dashboard routes', () => {
    expect(callVoiceRouteOf('local')).toBe('device');
    expect(callVoiceRouteOf('elevenlabs_key')).toBe('elevenlabs');
    expect(callVoiceRouteOf('fish')).toBe('fish');
    expect(callVoiceRouteOf('fish_cloud')).toBe('fish');
    expect(callVoiceRouteOf('sei_cloud')).toBe('sei_cloud');
    expect(callVoiceRouteOf('sei_voices')).toBe('sei_cloud');
    expect(callVoiceRouteOf('unconfigured')).toBe('none');
  });

  it("a call nothing voiced is 'none' with its most common failure class", () => {
    noteCallLineFailed('sui', 'not_configured');
    noteCallLineFailed('sui', 'not_configured');
    noteCallLineFailed('sui', 'network');
    expect(takeCallVoiceProps('sui')).toEqual({
      voice_route: 'none',
      voice_lines: 0,
      voice_lines_failed: 3,
      voice_fail_class: 'not_configured',
    });
  });

  it('the device voice landing mid-call: route = what voiced most lines, failures still counted', () => {
    noteCallLineFailed('sui', 'not_configured');
    noteCallLineVoiced('sui', 'local');
    noteCallLineVoiced('sui', 'local');
    expect(takeCallVoiceProps('sui')).toEqual({
      voice_route: 'device',
      voice_lines: 2,
      voice_lines_failed: 1,
      voice_fail_class: 'not_configured',
    });
  });

  it('take clears, and a new call starts from zero; companions are tallied apart', () => {
    noteCallLineVoiced('sui', 'elevenlabs_key');
    noteCallLineVoiced('rin', 'local');
    expect(takeCallVoiceProps('sui')).toEqual({ voice_route: 'elevenlabs', voice_lines: 1, voice_lines_failed: 0 });
    expect(takeCallVoiceProps('sui')).toEqual({ voice_route: 'none', voice_lines: 0, voice_lines_failed: 0 });
    resetCallVoice('rin');
    expect(takeCallVoiceProps('rin')).toEqual({ voice_route: 'none', voice_lines: 0, voice_lines_failed: 0 });
  });
});
