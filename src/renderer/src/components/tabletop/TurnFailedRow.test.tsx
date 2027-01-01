/**
 * The failed-turn line of the tabletop games: what it says and offers when the
 * player's own key or model is the cause (T823), and that a plain failure
 * stays "couldn't move" + Try again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../lib/ipcClient', () => ({ sei: {} }));
vi.mock('../BackToSeiOffer', () => ({
  BackToSeiOffer: (p: { reason: string }) => React.createElement('i', null, `offer:${p.reason}`),
}));

import type { MinigameTurnFailure } from '@shared/minigameTurn';
import { TurnFailedRow, turnFailureLine } from './TurnFailedRow';

const en = (s: string, p?: Record<string, string | number>): string =>
  s.replace(/\{(\w+)\}/g, (_m, k: string) => String(p?.[k] ?? k));
const html = (failure: MinigameTurnFailure): string =>
  renderToStaticMarkup(React.createElement(TurnFailedRow, { failure, companionName: 'Sui', onRetry: () => undefined }));

describe('TurnFailedRow', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a plain failure is the turn line and Try again, nothing else', () => {
    const out = html({ reason: 'timeout', attempts: 3 });
    expect(out).toContain('Try again');
    expect(out).not.toContain('offer:');
    expect(out).not.toContain('Add key');
  });

  it('a refused key is named and offers the way back to Sei', () => {
    const f: MinigameTurnFailure = { reason: 'auth', attempts: 1, ownKey: { kind: 'openai', reason: 'refused' } };
    expect(turnFailureLine(f, en)).toMatch(/^OpenAI refused your key/);
    const out = html(f);
    expect(out).toContain('offer:refused');
    expect(out).not.toContain('Add key');
  });

  it('no key saved offers Add key as well', () => {
    const out = html({ reason: 'auth', attempts: 1, ownKey: { kind: '', reason: 'no_key' } });
    expect(out).toContain('no key is saved yet');
    expect(out).toContain('Add key');
    expect(out).toContain('offer:no_key');
  });

  it('every other reason has a line or none, never a raw reason', () => {
    for (const reason of ['no_credit', 'model', 'not_found', 'bad_request', 'rate_limited', 'server_error', 'web_page'] as const) {
      expect(turnFailureLine({ reason: 'provider_error', attempts: 1, ownKey: { kind: 'gemini', reason } }, en)).toMatch(/\.$/);
    }
    for (const reason of ['timeout', 'ollama', 'region'] as const) {
      expect(turnFailureLine({ reason: 'provider_error', attempts: 3, ownKey: { kind: '', reason } }, en)).toBeNull();
    }
  });

  it('a model without tools: why, the way back to Sei, and no Try again', () => {
    const f: MinigameTurnFailure = { reason: 'no_tools', attempts: 1 };
    expect(turnFailureLine(f, en)).toBe("The model picked in Playtime can't play board games. Pick another model there.");
    const out = html(f);
    expect(out).toContain('offer:no_tools');
    expect(out).not.toContain('Try again');
  });
});
