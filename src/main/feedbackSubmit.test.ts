import { describe, it, expect, vi } from 'vitest';
import { FeedbackSubmitArgsSchema } from '../shared/ipc';
import { submitFeedbackTracked } from './feedbackSubmit';

// 260926: feedback_submitted used to fire on every call. 12 events against 5
// stored rows in 30 days: 7 lost sends were counted as received.
describe('submitFeedbackTracked', () => {
  it('fires feedback_submitted only on success', async () => {
    const track = vi.fn();
    const res = await submitFeedbackTracked(
      { body: 'x', claimReward: true },
      { submit: async () => ({ ok: true, usage_reset: true, already_claimed: false }), track },
    );
    expect(res.ok).toBe(true);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('feedback_submitted', { reward_claim: true });
  });

  it('fires feedback_failed with code, status and reason on a failed send', async () => {
    const track = vi.fn();
    const res = await submitFeedbackTracked(
      { body: 'x' },
      { submit: async () => ({ ok: false, code: 'PROXY_NETWORK', status: 525, reason: 'http_error' }), track },
    );
    expect(res).toEqual({ ok: false, code: 'PROXY_NETWORK', status: 525, reason: 'http_error' });
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('feedback_failed', {
      code: 'PROXY_NETWORK',
      status: 525,
      reason: 'http_error',
      reward_claim: false,
    });
    expect(track).not.toHaveBeenCalledWith('feedback_submitted', expect.anything());
  });

  it('fills null for a failure without a status (signed out)', async () => {
    const track = vi.fn();
    await submitFeedbackTracked({ body: 'x' }, { submit: async () => ({ ok: false, code: 'PROXY_NO_SESSION' }), track });
    expect(track).toHaveBeenCalledWith('feedback_failed', { code: 'PROXY_NO_SESSION', status: null, reason: null, reward_claim: false });
  });

  it('fires feedback_failed and rethrows when the submit throws', async () => {
    const track = vi.fn();
    await expect(
      submitFeedbackTracked({ body: 'x' }, { submit: async () => { throw new Error('boom'); }, track }),
    ).rejects.toThrow('boom');
    expect(track).toHaveBeenCalledWith('feedback_failed', expect.objectContaining({ code: 'EXCEPTION' }));
    expect(track).not.toHaveBeenCalledWith('feedback_submitted', expect.anything());
  });

  // 261109: the Suggest-a-game form says so, and whether its hint showed.
  it('the suggest form adds form and game_hint_shown to both events', async () => {
    const track = vi.fn();
    const submit = vi.fn(async () => ({ ok: true as const, usage_reset: false, already_claimed: false }));
    await submitFeedbackTracked({ body: 'roblox', form: 'suggest_game', gameHintShown: true }, { submit, track });
    expect(track).toHaveBeenCalledWith('feedback_submitted', {
      reward_claim: false,
      form: 'suggest_game',
      game_hint_shown: true,
      backseat_hint_shown: false,
    });
    const track2 = vi.fn();
    await submitFeedbackTracked(
      { body: 'valheim', form: 'suggest_game' },
      { submit: async () => ({ ok: false, code: 'PROXY_NETWORK' }), track: track2 },
    );
    expect(track2).toHaveBeenCalledWith('feedback_failed', {
      code: 'PROXY_NETWORK',
      status: null,
      reason: null,
      reward_claim: false,
      form: 'suggest_game',
      game_hint_shown: false,
      backseat_hint_shown: false,
    });
  });

  // 261226: the Backseat row is its own flag; game_hint_shown stays known games.
  it('reports the Backseat hint apart from the known-game hint', async () => {
    const track = vi.fn();
    const args = FeedbackSubmitArgsSchema.parse({
      body: 'valheim',
      form: 'suggest_game',
      gameHintShown: false,
      backseatHintShown: true,
    });
    await submitFeedbackTracked(args, {
      submit: async () => ({ ok: true, usage_reset: false, already_claimed: false }),
      track,
    });
    expect(track).toHaveBeenCalledWith('feedback_submitted', {
      reward_claim: false,
      form: 'suggest_game',
      game_hint_shown: false,
      backseat_hint_shown: true,
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain('valheim');
  });
});
