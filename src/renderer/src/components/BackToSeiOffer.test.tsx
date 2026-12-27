/**
 * T822: the one-tap way back to Sei under a no-key failure, and the copy it
 * sits under. Drives the real component (flatRender) and store lines.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../lib/ipcClient', () => ({ sei: fakeSei }));

import { useAuthStore } from '../lib/stores/useAuthStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { chatFailureLine } from '../lib/stores/useChatStore';
import { ERROR_COPY } from '../lib/errors';
import { flatRender } from '../lib/flatRender.testutil';
import { BackToSeiOffer } from './BackToSeiOffer';
import { Button } from './Button';

const track = vi.fn();
const proxyConfigure = vi.fn();
const refresh = vi.fn();

function seed(signedIn: boolean, backend: 'local' | 'cloud-proxy' = 'local'): void {
  useAuthStore.setState({ state: signedIn ? { kind: 'signed_in', user: { id: 'u1' } } : { kind: 'local' } } as never);
  useCreditsStore.setState({ ai_backend_kind: backend, refresh } as never);
}

beforeEach(() => {
  track.mockReset();
  proxyConfigure.mockReset().mockResolvedValue({ ok: true });
  refresh.mockReset().mockImplementation(async () => useCreditsStore.setState({ ai_backend_kind: 'cloud-proxy' }));
  Object.assign(fakeSei, { track, proxyConfigure });
});

describe('BackToSeiOffer', () => {
  it('one tap puts a signed-in player back on Sei', async () => {
    seed(true);
    const onSwitched = vi.fn();
    const r = flatRender(() => BackToSeiOffer({ surface: 'game', reason: 'no_credit', onSwitched }));
    expect(proxyConfigure).not.toHaveBeenCalled(); // never on its own
    r.find(Button)!.onClick!(undefined as never);
    await r.settle();
    expect(proxyConfigure).toHaveBeenCalledExactlyOnceWith('cloud-proxy');
    expect(onSwitched).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledExactlyOnceWith('no_key_back_to_sei', { surface: 'game', reason: 'no_credit', result: 'ok' });
    expect(r.find(Button)).toBeNull();
  });

  it('a failed switch keeps the button and says so', async () => {
    seed(true);
    proxyConfigure.mockRejectedValue(new Error('ipc'));
    const onSwitched = vi.fn();
    const r = flatRender(() => BackToSeiOffer({ surface: 'chat', reason: 'refused', onSwitched }));
    r.find(Button)!.onClick!(undefined as never);
    await r.settle();
    expect(onSwitched).not.toHaveBeenCalled();
    expect(r.find(Button)).toMatchObject({ disabled: false });
    expect(track).toHaveBeenCalledExactlyOnceWith('no_key_back_to_sei', { surface: 'chat', reason: 'refused', result: 'failed' });
  });

  it('back on Sei with no playtime left: says that, with the reset, not "send it again"', () => {
    seed(true, 'cloud-proxy');
    const line = (): string => JSON.stringify(flatRender(() => {
      const el = BackToSeiOffer({ surface: 'chat', reason: 'no_key' }) as React.ReactElement<{ children: string }>;
      seen = el.props.children;
      return el;
    }).find(Button)) + seen;
    let seen = '';
    useCreditsStore.setState({ over_limit: true, plan: 'free', resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString() } as never);
    expect(line()).toMatch(/playtime is used up for now\..*resets/);
    useCreditsStore.setState({ over_limit: false } as never);
    expect(line()).toMatch(/Send your message again/);
  });

  it('signed out there is no Sei plan to go back to', () => {
    seed(false);
    expect(flatRender(() => BackToSeiOffer({ surface: 'chat', reason: 'no_key' })).find(Button)).toBeNull();
  });
});

describe('the no-key lines', () => {
  const err = new Error('LOCAL_NO_API_KEY: Local mode is on but no API key is saved.');

  it('chat names the page and the way out, with no app jargon', () => {
    seed(true);
    expect(chatFailureLine(err)).toMatch(/no key is saved yet.*switch back to Sei/);
    seed(false);
    expect(chatFailureLine(err)).toMatch(/no API key is saved yet.*sign in to use Sei/);
    for (const on of [true, false]) {
      seed(on);
      expect(chatFailureLine(err)).not.toMatch(/local mode|managed billing|\u2014/);
    }
  });

  it('a game launch says no key is saved, not that a key was rejected', () => {
    expect(ERROR_COPY.LOCAL_NO_API_KEY).toMatch(/no key is saved/);
    expect(ERROR_COPY.LOCAL_NO_API_KEY).not.toMatch(/rejected/);
  });
});
