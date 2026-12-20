import { describe, expect, it, vi } from 'vitest';
import {
  createPrivacyGate,
  glanceApplies,
  PRIVACY_GLANCE_MAX_TOKENS,
  PRIVACY_GLANCE_NO_THINKING,
  PRIVACY_GLANCE_SYSTEM,
  planGlance,
  privacyQuestion,
  privacyVerdictOf,
  runPrivacyGlance,
  type PopupVerdicts,
  type GlanceResult,
} from './privacyGlance';
import type { LlmCallParams, LlmResult } from '../llm/types';

const result = (text: string): LlmResult => ({ content: [], toolUses: [], text, usage: { input_tokens: 600 }, stopReason: 'end_turn' });

describe('privacyVerdictOf', () => {
  it('reads the one word, in any case and with punctuation', () => {
    expect(privacyVerdictOf('PRIVATE')).toBe('private');
    expect(privacyVerdictOf('private.')).toBe('private');
    expect(privacyVerdictOf(' Clear')).toBe('clear');
    expect(privacyVerdictOf('PRIVAT')).toBe('private');
  });
  it('takes the last verdict word: the words before it say who wrote it', () => {
    expect(privacyVerdictOf('a friend on Discord, a private message: PRIVATE')).toBe('private');
    expect(privacyVerdictOf('a character in the game writing a private letter: CLEAR')).toBe('clear');
    expect(privacyVerdictOf('a quest giver: CLEA')).toBe('unsure');
  });
  it('anything else is unsure', () => {
    expect(privacyVerdictOf('')).toBe('unsure');
    expect(privacyVerdictOf('I see a game')).toBe('unsure');
  });
});

describe('glanceApplies', () => {
  it('glances looks she takes on her own, with a picture', () => {
    expect(glanceApplies({ kind: 'idle', grid: 'x' })).toBe(true);
    expect(glanceApplies({ kind: 'jolt', grid: 'x' })).toBe(true);
    expect(glanceApplies({ kind: 'start', grid: 'x' })).toBe(true);
  });
  it('never the player\'s own turn, and never a look with no picture', () => {
    expect(glanceApplies({ kind: 'user', grid: 'x' })).toBe(false);
    expect(glanceApplies({ kind: 'idle', grid: '' })).toBe(false);
  });
});

describe('runPrivacyGlance', () => {
  it('sends the pictures (bare base64), the question and a tiny cap', async () => {
    const seen: LlmCallParams[] = [];
    const r = await runPrivacyGlance(
      async (p) => {
        seen.push(p);
        return result('PRIVATE');
      },
      { images: ['data:image/jpeg;base64,AAAA', 'BBBB'], model: 'claude-haiku-5-5', anthropicExtra: { ...PRIVACY_GLANCE_NO_THINKING } },
    );
    expect(r.verdict).toBe('private');
    expect(r.usage?.input_tokens).toBe(600);
    const p = seen[0];
    expect(p.model).toBe('claude-haiku-5-5');
    expect(p.system).toBe(PRIVACY_GLANCE_SYSTEM);
    expect(p.maxTokens).toBe(PRIVACY_GLANCE_MAX_TOKENS);
    expect(p.maxRetries).toBe(0);
    expect(p.anthropicExtra).toEqual({ thinking: { type: 'disabled' } });
    expect(p.tools).toBeUndefined();
    const content = p.messages[0].content as Array<{ type: string; source?: { data: string } }>;
    expect(content.filter((c) => c.type === 'image').map((c) => c.source?.data)).toEqual(['AAAA', 'BBBB']);
    expect(content[content.length - 1].type).toBe('text');
  });
  it('a failed call is the error verdict, never a throw', async () => {
    const r = await runPrivacyGlance(async () => {
      throw new Error('boom');
    }, { images: ['AAAA'] });
    expect(r.verdict).toBe('error');
  });
  it('a call past the timeout is aborted and is the error verdict', async () => {
    const r = await runPrivacyGlance(
      (p) =>
        new Promise((_, reject) => {
          p.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      { images: ['AAAA'], timeoutMs: 20 },
    );
    expect(r.verdict).toBe('error');
    expect(r.ms).toBeGreaterThanOrEqual(15);
  });
  it('the turn being aborted aborts the glance', async () => {
    const ctrl = new AbortController();
    const p = runPrivacyGlance(
      (q) =>
        new Promise((_, reject) => {
          q.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      { images: ['AAAA'], signal: ctrl.signal, timeoutMs: 10_000 },
    );
    ctrl.abort();
    expect((await p).verdict).toBe('error');
  });
});

describe('createPrivacyGate', () => {
  it('with no glance it is settled and open at once', async () => {
    const g = createPrivacyGate(null);
    expect(g.settled).toBe(true);
    expect(g.held).toBe(false);
    expect(await g.done).toBeNull();
  });
  it('holds while the glance runs, then opens on clear and calls back once', async () => {
    let resolve!: (r: GlanceResult) => void;
    const onSettle = vi.fn();
    const g = createPrivacyGate(new Promise((r) => (resolve = r)), onSettle);
    expect(g.settled).toBe(false);
    resolve({ verdict: 'clear', ms: 5 });
    await g.done;
    expect(g.settled).toBe(true);
    expect(g.held).toBe(false);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });
  it('stays held on private', async () => {
    const g = createPrivacyGate(Promise.resolve({ verdict: 'private', ms: 5 } as GlanceResult));
    await g.done;
    expect(g.held).toBe(true);
  });
  it('error and unsure open it (a broken glance never silences her)', async () => {
    for (const verdict of ['error', 'unsure'] as const) {
      const g = createPrivacyGate(Promise.resolve({ verdict, ms: 5 }));
      await g.done;
      expect(g.held).toBe(false);
    }
  });
});

describe('planGlance (round 2: only new boxes, each once)', () => {
  const look = { kind: 'idle', grid: 'G', gridNow: 'N' };
  it('the player\'s turn and a look with no picture are never glanced', () => {
    expect(planGlance({ ...look, kind: 'user' }, new Map())).toEqual({ kind: 'none', why: 'user' });
    expect(planGlance({ ...look, grid: '' }, new Map())).toEqual({ kind: 'none', why: 'no-picture' });
  });
  it('no new box: no call', () => {
    expect(planGlance({ ...look, popupWatch: 'ready' }, new Map())).toEqual({ kind: 'none', why: 'no-new-box' });
  });
  it('a new box: its crop alone is asked about', () => {
    const p = planGlance({ ...look, popupWatch: 'ready', popups: [{ id: 7, crop: 'C7' }] }, new Map());
    expect(p).toEqual({ kind: 'glance', images: ['C7'], ids: [7], crops: true });
  });
  it('a box already cleared is not asked about again; a new one beside it is', () => {
    const v: PopupVerdicts = new Map([[7, 'clear']]);
    expect(planGlance({ ...look, popupWatch: 'ready', popups: [{ id: 7, crop: 'C7' }] }, v)).toEqual({ kind: 'none', why: 'no-new-box' });
    const p = planGlance({ ...look, popupWatch: 'ready', popups: [{ id: 7, crop: 'C7' }, { id: 9, crop: 'C9' }] }, v);
    expect(p).toEqual({ kind: 'glance', images: ['C9'], ids: [9], crops: true });
  });
  it('a box judged private that is still there holds the look without a call', () => {
    const v: PopupVerdicts = new Map([[7, 'private']]);
    expect(planGlance({ ...look, popupWatch: 'ready', popups: [{ id: 7, crop: 'C7' }, { id: 9, crop: 'C9' }] }, v)).toEqual({ kind: 'held' });
  });
  it('while the watch warms up (or with no watch), the whole pictures are asked about', () => {
    expect(planGlance({ ...look, popupWatch: 'warming' }, new Map())).toEqual({ kind: 'glance', images: ['G', 'N'], ids: [], crops: false });
    expect(planGlance(look, new Map())).toEqual({ kind: 'glance', images: ['G', 'N'], ids: [], crops: false });
  });
  it('the question names what is shared', () => {
    expect(privacyQuestion('Valheim', true)).toContain('Valheim');
    expect(privacyQuestion(undefined, false)).toContain('PRIVATE or CLEAR');
  });
});
