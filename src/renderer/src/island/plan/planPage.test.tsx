/** The plan page of the island (T904): what is left in twelve cells, and every state of an account with its one yellow button. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type Page } from '../../lib/miniDom.testutil';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let page: Page;
const portal = vi.fn(async () => ({ ok: true, url: 'https://example.com' }));

const ACCOUNT = { plan: 'free', usage_pct: 40, over_limit: false, resets_at: '', period_days: 3, extra_credits_used: 0, extra_credits_total: 0, renews_at: null, ends_at: null, ai_backend_kind: 'cloud-proxy', subscription_status_raw: null, feedback_reward_available: false };
async function open(account: Partial<Record<keyof typeof ACCOUNT, unknown>>, cfg: Record<string, unknown> = {}, tab?: 'sei' | 'chatgpt' | 'mykeys'): Promise<void> {
  const status = { ...ACCOUNT, ...account };
  vi.resetModules();
  page = await openPage(vi.stubGlobal, {
    track: vi.fn(),
    getConfig: async () => ({ ai_backend_kind: status.ai_backend_kind, ...cfg }),
    saveConfig: async () => {},
    creditsGet: async () => status,
    creditsManage: portal,
  });
  const { useCreditsStore } = await import('../../lib/stores/useCreditsStore');
  const { useUiStore } = await import('../../lib/stores/useUiStore');
  const { useAuthStore } = await import('../../lib/stores/useAuthStore');
  const { PlanPage } = await import('./PlanPage');
  useAuthStore.setState({ state: { kind: 'signed_in', user: { id: 'me', email: 'me@example.com' } } } as never);
  useCreditsStore.setState({ ...status, initialized: true, snapshotFailed: false } as never);
  useUiStore.setState({ view: { kind: 'credits', ...(tab ? { tab } : null) } } as never);
  await page.mount(<PlanPage />);
  await page.act();
}
const star = async (): Promise<void> => {
  const { UsageButton } = await import('../UsageButton');
  await page.mount(<UsageButton onClick={() => {}} />);
  await page.act();
};
const text = (): string => page.find('[data-plan-page]')?.textContent ?? '';
const card = (tier: string): string => page.find(`[data-plan="${tier}"]`)?.textContent ?? '';
/** The words on the yellow buttons. */
const yellow = (): (string | null)[] => page.document.querySelectorAll('button').filter((b) => /(^|[\s_-])go([\s_-]|$)/.test(b.getAttribute('class') ?? '')).map((b) => b.textContent);
const later = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

beforeEach(() => portal.mockClear());
afterEach(async () => { await page.unmount(); vi.unstubAllGlobals(); });

describe('the Sei tab', () => {
  it('free: Quest is the next step', async () => {
    await open({});
    expect(card('free')).toContain('Your plan');
    expect(yellow()).toEqual(['Get Quest']);
    expect(page.find('[data-cells]')?.getAttribute('data-cells')).toBe('7');
    expect(text()).toContain('About half left');
  });
  it('Quest: down to Free is quiet, Party is next, and it says when it renews', async () => {
    await open({ plan: 'quest', subscription_status_raw: 'active', renews_at: '2027-01-14T12:00:00Z' });
    expect(card('quest')).toContain('Your plan');
    expect(card('free')).toContain('Downgrade');
    expect(yellow()).toEqual(['Upgrade to Party']);
    expect(text()).toContain('Renews on January 14');
  });
  it('Party has no next step', async () => {
    await open({ plan: 'party', subscription_status_raw: 'active', usage_pct: 90 });
    expect(yellow()).toEqual([]);
    expect(text()).toContain('Almost out');
  });
  it('ends on a date: the yellow button keeps the plan', async () => {
    await open({ plan: 'quest', subscription_status_raw: 'cancelled', ends_at: later(9) });
    expect(yellow()).toEqual(['Resume Quest']);
    expect(text()).toContain('Ends on ');
    expect(text()).toContain('Then you are on Free');
  });
  it('payment failed: the yellow button updates the card', async () => {
    await open({ plan: 'quest', subscription_status_raw: 'past_due' });
    expect(yellow()).toEqual(['Update card']);
    expect(text()).toContain('Payment did not go through');
  });
  it('empty, with extra credits that are still there', async () => {
    await open({ usage_pct: 100, extra_credits_total: 700, extra_credits_used: 80 });
    expect(page.find('[data-cells]')?.getAttribute('data-cells')).toBe('0');
    // They go on with what they bought, so nothing looks empty.
    expect(text()).toContain('Using extra credits');
    expect(text()).not.toContain('Empty');
    expect(text()).toContain('620 extra credits');
    expect(page.find('[data-plan-wall]')).toBeNull();
    await star();
    expect(page.find('[data-star]')).toBeNull();
    expect(page.find('[data-key="star"]')?.getAttribute('aria-label')).toBe('Playtime, Using extra credits');
  });
  it('nothing left at all: it says so, when it comes back, and what can be done before', async () => {
    await open({ usage_pct: 100, over_limit: true, resets_at: later(2) });
    expect(page.find('[data-plan-wall]')?.getAttribute('role')).toBe('status');
    expect(page.find('[data-plan-wall] b')?.textContent).toMatch(/\w/);
    expect(page.find('[data-plan-wall] span')?.textContent).toBe('To keep playing before then, top up or pick a plan below.');
    expect(text()).toContain('Empty');
    await star();
    expect(page.find('[data-star]')?.getAttribute('data-star')).toBe('empty');
  });
});

describe('the other tabs', () => {
  it('an account with Sei is offered the ChatGPT plan and an own key, one step each', async () => {
    await open({}, {}, 'chatgpt');
    expect(text()).toContain('No API key needed');
    await page.click(page.find('[data-testid="playtime-tab-mykeys"]'));
    expect(yellow()).toEqual(['Switch to API key']);
  });
  it('with an own key the page says so, and Sei can be taken again', async () => {
    await open({ ai_backend_kind: 'local' }, { provider: 'anthropic' }, 'mykeys');
    expect(text()).toContain('In use');
    await page.click(page.find('[data-testid="playtime-tab-sei"]'));
    expect(yellow()).toEqual(['Switch to Sei']);
  });
});

describe('sizes and numbers', () => {
  it('cells: 0 and 12 only for all and nothing', async () => {
    await open({});
    const { cellsLeft } = await import('./left');
    expect([0, 1, 50, 84, 99, 100, 140, -5].map(cellsLeft)).toEqual([12, 11, 6, 2, 1, 0, 0, 12]);
  });
  it('the figure goes when there is no room for it, and dots stay whole', async () => {
    await open({});
    const { fit } = await import('./PlanPage');
    expect(fit(1440, 802)).toEqual({ star: 3, dot: 3, you: 480, tight: false });
    expect(fit(1000, 496)).toMatchObject({ star: 3, you: 0, tight: true });
    for (const [w, h] of [[1920, 1016], [2560, 1376], [1280, 700]]) { const f = fit(w, h); expect([Number.isInteger(f.star), Number.isInteger(f.dot), w - f.you >= 960]).toEqual([true, true, true]); }
  });
  it('what stands over the plans makes them smaller, and what is left stays in sight', async () => {
    await open({});
    const { fit } = await import('./PlanPage');
    // A plan is 66 dots of a star high, 242 is what is left and the line over it.
    for (const [w, h] of [[1440, 836], [1920, 1016], [2400, 1258], [2560, 1376]]) for (const above of [0, 52, 250]) { const f = fit(w, h, above); expect(f.tight || above + 198 * f.star + 242 <= h, `${w} ${above}`).toBe(true); }
    expect(fit(2400, 1258, 250)).toMatchObject({ star: 3, tight: false });
  });
  it('credits with a bonus are one number', async () => {
    await open({});
    const { creditCount } = await import('./SeiPlans');
    expect([creditCount('700 credits', 'en-US'), creditCount('3,200 credits + 400 bonus', 'en-US')]).toEqual(['700', '3,600']);
  });
});
