/**
 * 260828 — surface_error events + the summon_failed dedupe throttle.
 *
 * The analytics module is a singleton, so like analytics.diagnostics.test.ts
 * these run in file order: init with a mocked PostHog client first.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// 261031: tests run unpackaged (channel 'dev'), which sends nothing unless
// SEI_ANALYTICS_DEV is set (analyticsContext.ts send gate).
vi.hoisted(() => {
  process.env.SEI_ANALYTICS_DEV = '1';
});

const { captureSpy } = vi.hoisted(() => ({ captureSpy: vi.fn() }));

vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9' },
}));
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

import { callWithRoom } from '../bot/brain/llm/thinkingRoom.js';
import {
  initAnalytics,
  captureSurfaceError,
  surfaceErrorClass,
  captureDiagnosticThrottled,
  resetDiagThrottleForTest,
  DIAG_THROTTLE_WINDOW_MS,
  capture,
  noteAnalyticsConfig,
  setProfileOnboarded,
} from './analytics';

function lastCall(): { event: string; properties: Record<string, unknown> } {
  const arg = captureSpy.mock.calls[captureSpy.mock.calls.length - 1][0] as {
    event: string;
    properties: Record<string, unknown>;
  };
  return arg;
}

describe('surfaceErrorClass (pure)', () => {
  it('maps error shapes to stable tokens', () => {
    expect(surfaceErrorClass(new Error('Request timed out'))).toBe('timeout');
    expect(surfaceErrorClass(new Error('429 rate_limit_error'))).toBe('rate_limited');
    expect(surfaceErrorClass(new Error('401 authentication_error: invalid x-api-key'))).toBe('auth');
    expect(surfaceErrorClass(new Error('402 payment required'))).toBe('payment_required');
    expect(surfaceErrorClass(new Error('fetch failed'))).toBe('network');
    expect(surfaceErrorClass(new Error('getaddrinfo ENOTFOUND api.sei.gg'))).toBe('network');
    expect(surfaceErrorClass(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))).toBe('aborted');
    expect(surfaceErrorClass(new Error('something else entirely'))).toBe('unknown');
    expect(surfaceErrorClass('plain string weirdness')).toBe('unknown');
  });
});

describe('captureSurfaceError', () => {
  beforeEach(async () => {
    await initAnalytics();
    captureSpy.mockClear();
  });

  it('a refused answer carries its category name and how it ended, never prose (261230)', () => {
    captureSurfaceError('chat', 'model_refusal', undefined, { refusal_category: 'cyber', refusal_retry: 'answered' });
    expect(lastCall().properties).toMatchObject({ error_class: 'model_refusal', refusal_category: 'cyber', refusal_retry: 'answered' });
    captureSurfaceError('chat', 'model_refusal', undefined, { refusal_category: 'They asked how to' });
    expect(lastCall().properties).toMatchObject({ refusal_category: 'other' });
    expect(lastCall().properties).not.toHaveProperty('refusal_retry');
  });

  it('ships surface + error_class + character_id with common props', () => {
    captureSurfaceError('chess', 'move_turn_timeout', 'char-1');
    expect(captureSpy).toHaveBeenCalledTimes(1);
    const { event, properties } = lastCall();
    expect(event).toBe('surface_error');
    expect(properties.surface).toBe('chess');
    expect(properties.error_class).toBe('move_turn_timeout');
    expect(properties.character_id).toBe('char-1');
    expect(properties.client).toBe('desktop-app');
  });

  it('omits character_id when not supplied', () => {
    captureSurfaceError('voice', 'tts_stream_stall');
    expect(lastCall().properties).not.toHaveProperty('character_id');
  });

  it('refuses a non-token error_class (raw message shapes) as invalid_class', () => {
    captureSurfaceError('chat', 'Error: ECONNRESET at Socket <raw message>', 'char-1');
    expect(lastCall().properties.error_class).toBe('invalid_class');
  });
});

describe('surface_error model_id (261221, T759)', () => {
  beforeEach(async () => {
    await initAnalytics();
    captureSpy.mockClear();
    setProfileOnboarded('Ada');
  });

  it('carries the effective model and flags a retired-id remap', () => {
    noteAnalyticsConfig({ provider: 'gemini', provider_config: { gemini: { model: 'gemini-2.5-flash' } } });
    captureSurfaceError('chat', 'model_not_found', 'c1');
    expect(lastCall().properties.model_id).toBe('gemini-3.5-flash-lite');
    expect(lastCall().properties.model_remapped).toBe(true);
    expect(lastCall().properties.llm_provider).toBe('gemini');
  });

  it('renderer-sent surface_error (voice, backseat) gets it too; user-made names stay custom', () => {
    noteAnalyticsConfig({ provider: 'openai', provider_config: { openai: { model: 'gpt-5.4-mini' } } });
    capture('surface_error', { surface: 'voice', error_class: 'bad_request' });
    expect(lastCall().properties.model_id).toBe('gpt-5.4-mini');
    expect(lastCall().properties.model_remapped).toBe(false);
    noteAnalyticsConfig({ provider: 'openai', provider_config: { openai: { model: 'ft:gpt-4o:acme:sarah:1' } } });
    capture('surface_error', { surface: 'backseat', error_class: 'turn_bad_request' });
    expect(lastCall().properties.model_id).toBe('custom');
    noteAnalyticsConfig({ provider: 'ollama', provider_config: { ollama: { model: 'my-girlfriend:latest' } } });
    capture('surface_error', { surface: 'chat', error_class: 'unknown' });
    expect(lastCall().properties.model_id).toBe('custom');
  });

  it.each([
    ['deepseek-v4.1-flash', 'deepseek-v4.1-flash'],
    ['gpt-5.4-mini', 'gpt-5.4-mini'],
    ['qwen3.8-32b-instruct', 'qwen3.8-32b-instruct'],
    ['my-girlfriend', 'custom'],
    ['deepseek-sarah', 'custom'],
    ['gpt-5-sarah', 'custom'],
  ])('at an address the player set, %s is sent as %s (T815)', (model, sent) => {
    noteAnalyticsConfig({ provider: 'openai', provider_config: { openai: { model, base_url: 'https://gateway.example/v1' } } });
    captureSurfaceError('backseat', 'empty_at_limit', 'c1', { second_try: 'empty' });
    expect(lastCall().properties).toMatchObject({ model_id: sent, llm_provider: 'openai', second_try: 'empty' });
  });

  it('an OpenRouter model is named once the public catalogue has it, never before (T815)', async () => {
    const model = 'minimax/minimax-m2.7';
    const sent = (m: string): unknown => {
      noteAnalyticsConfig({ provider: 'openrouter', provider_config: { openrouter: { model: m } } });
      captureSurfaceError('chat', 'empty_at_limit');
      return lastCall().properties.model_id;
    };
    expect(sent(model)).toBe('custom');
    const ask = (m: string) =>
      callWithRoom(
        { kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: m, maxTokens: 200, timeoutMs: 9000,
          fetchImpl: (async () => (m === model ? Response.json({ data: { id: m, reasoning: { mandatory: true } } }) : new Response('', { status: 404 }))) as typeof fetch },
        async () => ({ text: 'hi', toolUses: [], stopReason: 'stop', usage: {} }),
      );
    await ask(model);
    await ask('sarah/my-model');
    await vi.waitFor(() => expect(sent(model)).toBe(model));
    expect(sent('sarah/my-model')).toBe('custom');
  });

  it('the default model when none is stored; other events do not carry it', () => {
    noteAnalyticsConfig({ provider: 'openai', provider_config: {} });
    captureSurfaceError('chat', 'bad_request');
    expect(lastCall().properties.model_id).toBe('gpt-6-luna');
    capture('chat_sent', {});
    expect(lastCall().properties).not.toHaveProperty('model_id');
  });
});

describe('captureDiagnosticThrottled', () => {
  beforeEach(async () => {
    await initAnalytics();
    captureSpy.mockClear();
    resetDiagThrottleForTest();
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ships the first event with repeat_count 1', () => {
    captureDiagnosticThrottled('summon_failed', 'c1:PREFERRED_NAME_MISSING:pre_gate', {
      error_class: 'PREFERRED_NAME_MISSING',
    });
    expect(captureSpy).toHaveBeenCalledTimes(1);
    expect(lastCall().properties.repeat_count).toBe(1);
  });

  it('suppresses identical repeats inside the window, then ships with the count', () => {
    const key = 'c1:PREFERRED_NAME_MISSING:pre_gate';
    captureDiagnosticThrottled('summon_failed', key, { error_class: 'PREFERRED_NAME_MISSING' });
    // The 260828 incident shape: one retry every ~14s.
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(14_000);
      captureDiagnosticThrottled('summon_failed', key, { error_class: 'PREFERRED_NAME_MISSING' });
    }
    // 20 * 14s = 280s < 5min window → everything after the first is suppressed.
    expect(captureSpy).toHaveBeenCalledTimes(1);
    // Past the window the next event ships, carrying the suppressed count.
    vi.advanceTimersByTime(DIAG_THROTTLE_WINDOW_MS);
    captureDiagnosticThrottled('summon_failed', key, { error_class: 'PREFERRED_NAME_MISSING' });
    expect(captureSpy).toHaveBeenCalledTimes(2);
    expect(lastCall().properties.repeat_count).toBe(21); // 20 suppressed + this one
  });

  it('does not delay a different key', () => {
    captureDiagnosticThrottled('summon_failed', 'c1:PREFERRED_NAME_MISSING:pre_gate', {});
    captureDiagnosticThrottled('summon_failed', 'c1:LOCAL_NO_API_KEY:pre_gate', {});
    captureDiagnosticThrottled('summon_failed', 'c2:PREFERRED_NAME_MISSING:pre_gate', {});
    expect(captureSpy).toHaveBeenCalledTimes(3);
  });
});
