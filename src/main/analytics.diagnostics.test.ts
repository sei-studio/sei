/**
 * 260720: captureDiagnostic has the same gating as capture(). What its values
 * may hold is in analytics.noWorldNames.test.ts.
 *
 * The analytics module is a singleton, so the tests run in file order:
 * pre-init gating first, then initAnalytics with a mocked PostHog client.
 */
import { describe, it, expect, vi } from 'vitest';
// 261031: tests run unpackaged (channel 'dev'), which sends nothing unless
// SEI_ANALYTICS_DEV is set (analyticsContext.ts send gate).
vi.hoisted(() => {
  process.env.SEI_ANALYTICS_DEV = '1';
});

const { captureSpy } = vi.hoisted(() => ({ captureSpy: vi.fn() }));

vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9' },
}));
// 261031: the device id; a profile that already has an install id (as here)
// keeps that install id as its anonymous distinct_id.
vi.mock('./auth/deviceId', () => ({ getDeviceId: async () => 'device-raw-0000' }));
vi.mock('posthog-node', () => ({
  PostHog: class {
    capture = captureSpy;
    alias = vi.fn();
    identify = vi.fn();
    shutdown = vi.fn(async () => {});
  },
}));
vi.mock('./configStore', () => ({
  loadConfig: vi.fn(async () => ({})),
  updateConfig: vi.fn(async (fn: (c: Record<string, unknown>) => Record<string, unknown>) =>
    fn({ analytics_install_id: 'install-0000', analytics_opt_out: false }),
  ),
}));
vi.mock('./apiKeyStore', () => ({
  getAiBackendKind: vi.fn(async () => 'local'),
  onAiBackendKindChanged: vi.fn(),
}));

import {
  captureDiagnostic,
  initAnalytics,
  setAnalyticsOptOut,
  isSignedInAnalytics,
  identifyUser,
  resetUser,
} from './analytics';

describe('captureDiagnostic gating + capture', () => {
  it('is a no-op before init (no client)', () => {
    captureDiagnostic('summon_failed', { error_class: 'BOT_CRASH' });
    expect(captureSpy).not.toHaveBeenCalled();
  });

  it('captures with common props after init, scalars only', async () => {
    await initAnalytics();
    captureDiagnostic('summon_failed', {
      character_id: 'char-1',
      error_class: 'BOT_CRASH',
      exit_code: null,
      signed_in: true,
      nested: { drop: 'me' },
      camelCase: 'dropped',
    });
    expect(captureSpy).toHaveBeenCalledTimes(1);
    const arg = captureSpy.mock.calls[0][0] as {
      distinctId: string;
      event: string;
      properties: Record<string, unknown>;
    };
    expect(arg.event).toBe('summon_failed');
    expect(arg.distinctId).toBe('install-0000');
    expect(arg.properties.client).toBe('desktop-app');
    expect(arg.properties.error_class).toBe('BOT_CRASH');
    expect(arg.properties.exit_code).toBeNull();
    expect(arg.properties.signed_in).toBe(true);
    expect(arg.properties).not.toHaveProperty('nested');
    expect(arg.properties).not.toHaveProperty('camelCase');
  });

  it('respects opt-out exactly like capture()', async () => {
    captureSpy.mockClear();
    await setAnalyticsOptOut(true);
    captureDiagnostic('summon_failed', { error_class: 'BOT_CRASH' });
    expect(captureSpy).not.toHaveBeenCalled();
    await setAnalyticsOptOut(false);
    captureDiagnostic('summon_failed', { error_class: 'BOT_CRASH' });
    expect(captureSpy).toHaveBeenCalledTimes(1);
  });
});

describe('isSignedInAnalytics', () => {
  it('tracks identify/reset', () => {
    expect(isSignedInAnalytics()).toBe(false);
    identifyUser('user-123');
    expect(isSignedInAnalytics()).toBe(true);
    resetUser();
    expect(isSignedInAnalytics()).toBe(false);
  });
});
