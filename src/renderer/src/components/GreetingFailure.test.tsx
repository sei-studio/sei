/**
 * T862: which button stands under a failed first greeting, and what it does.
 * The failures themselves run in src/main/chat/firstGreetingFailure.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../lib/ipcClient', () => ({ sei: fakeSei }));

import { greetingFailReason, greetingRowReason, tagGreetingFailure, type GreetingFailReason } from '@shared/greetingFailure';
import { flatRender } from '../lib/flatRender.testutil';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useChatStore } from '../lib/stores/useChatStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { BackToSeiOffer } from './BackToSeiOffer';
import { Button } from './Button';
import { GreetingFailure } from './GreetingFailure';

const retryGreeting = vi.fn(async () => {});
const navigate = vi.fn();

function seed(signedIn: boolean, backend: 'local' | 'cloud-proxy' = 'local'): void {
  useAuthStore.setState({ state: signedIn ? { kind: 'signed_in', user: { id: 'u1' } } : { kind: 'local' } } as never);
  useCreditsStore.setState({ ai_backend_kind: backend } as never);
}
const render = (reason: GreetingFailReason, over: { offer?: boolean; busy?: boolean } = {}) =>
  flatRender(() => GreetingFailure({ characterId: 'c1', reason, text: 'why', offer: true, busy: false, ...over }));

beforeEach(() => {
  retryGreeting.mockClear();
  navigate.mockClear();
  useChatStore.setState({ retryGreeting } as never);
  useUiStore.setState({ navigate } as never);
});

describe('GreetingFailure', () => {
  it.each(['ollama', 'ollama_model', 'timeout', 'web_page', 'rate_limited', 'server_error', 'provider_offline', 'offline', 'other'] as const)(
    '%s: Try again, signed in or not',
    (reason) => {
      for (const signedIn of [true, false]) {
        seed(signedIn);
        const r = render(reason);
        expect(r.findAll(Button)).toHaveLength(1);
        expect(r.find(Button)!.children).toBe('Try again');
        r.find(Button)!.onClick!(undefined as never);
        expect(retryGreeting).toHaveBeenLastCalledWith('c1');
      }
    },
  );

  it.each(['no_key', 'no_credit', 'refused', 'model', 'not_found', 'bad_request', 'region', 'empty'] as const)(
    '%s: back to Sei when signed in, Playtime when not',
    (reason) => {
      seed(true);
      let r = render(reason);
      const offer = r.find(BackToSeiOffer)!;
      expect(offer).toMatchObject({ surface: 'chat', reason });
      offer.onSwitched!();
      expect(retryGreeting).toHaveBeenCalledExactlyOnceWith('c1');

      seed(false);
      r = render(reason);
      expect(r.find(BackToSeiOffer)).toBeNull();
      expect(r.find(Button)!.children).toBe('Open Playtime');
      r.find(Button)!.onClick!(undefined as never);
      expect(navigate).toHaveBeenCalledExactlyOnceWith({ kind: 'credits', tab: 'mykeys' });
    },
  );

  it('already back on Sei: Try again, never "send your message again"', () => {
    seed(true, 'cloud-proxy');
    const r = render('no_key');
    expect(r.find(BackToSeiOffer)).toBeNull();
    expect(r.find(Button)!.children).toBe('Try again');
  });

  it('ChatGPT plan and spent playtime lead to Playtime', () => {
    seed(true);
    render('chatgpt').find(Button)!.onClick!(undefined as never);
    expect(navigate).toHaveBeenLastCalledWith({ kind: 'credits', tab: 'chatgpt' });
    seed(true, 'cloud-proxy');
    render('allowance').find(Button)!.onClick!(undefined as never);
    expect(navigate).toHaveBeenLastCalledWith({ kind: 'credits' });
  });

  it('waits while she is trying, and has no button once the player wrote', () => {
    seed(true);
    expect(render('ollama', { busy: true }).find(Button)).toMatchObject({ disabled: true });
    expect(render('ollama', { offer: false }).find(Button)).toBeNull();
  });
});

describe('greetingFailReason', () => {
  it('reads the source and class behind the IPC wrapper', () => {
    const over = (e: Error): Error => new Error(`Error invoking remote method 'chat:opened': Error: ${e.message}`);
    expect(greetingFailReason(over(tagGreetingFailure(new Error('x'), 'cloud', 'network')))).toBe('offline');
    expect(greetingFailReason(over(tagGreetingFailure(new Error('x'), 'byok', 'network')))).toBe('provider_offline');
    expect(greetingFailReason(over(tagGreetingFailure(new Error('x'), 'cloud', 'empty_reply')))).toBe('other');
    expect(greetingFailReason(over(tagGreetingFailure(new Error('x'), 'ollama', 'empty_reply')))).toBe('empty');
  });

  it('an untagged error is not a failed greeting', () => {
    expect(greetingFailReason(new Error('ACCOUNT_SWITCHING'))).toBeNull();
    expect(greetingRowReason('local-err-1700000000000')).toBeNull();
    expect(greetingRowReason('local-err-greeting-ollama_model-1700000000000')).toBe('ollama_model');
  });
});
