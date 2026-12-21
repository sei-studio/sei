import { describe, expect, it } from 'vitest';
import { chatgptPlanDialogOf, chatgptPlanDialogProps } from './chatgptPlanDialog';

describe('chatgptPlanDialogOf', () => {
  const st = (usageLimited: boolean, blockedCode: string | null) => ({ usageLimited, blockedCode });

  it('matches ChatgptPlanHost: the usage limit first, then the latched block it was opened for', () => {
    expect(chatgptPlanDialogOf(st(true, null), true, null)).toBe('usage_limit');
    expect(chatgptPlanDialogOf(st(true, 'CHATGPT_AUTH_REJECTED'), true, 'CHATGPT_AUTH_REJECTED')).toBe('usage_limit');
    expect(chatgptPlanDialogOf(st(false, 'CHATGPT_AUTH_REJECTED'), false, 'CHATGPT_AUTH_REJECTED')).toBe('sign_in_again');
    expect(chatgptPlanDialogOf(st(false, 'CHATGPT_REQUEST_REJECTED'), false, 'CHATGPT_REQUEST_REJECTED')).toBe(
      'request_rejected',
    );
  });

  it('nothing when the dialog is closed, the latch lifted, or the block has no dialog', () => {
    expect(chatgptPlanDialogOf(null, true, null)).toBeNull();
    expect(chatgptPlanDialogOf(st(true, null), false, null)).toBeNull();
    expect(chatgptPlanDialogOf(st(false, null), true, null)).toBeNull();
    expect(chatgptPlanDialogOf(st(false, null), false, 'CHATGPT_AUTH_REJECTED')).toBeNull();
    expect(chatgptPlanDialogOf(st(false, 'CHATGPT_NOT_ELIGIBLE'), false, 'CHATGPT_NOT_ELIGIBLE')).toBeNull();
  });
});

describe('chatgptPlanDialogProps', () => {
  it('shape only: a result token passes, anything else is other', () => {
    expect(chatgptPlanDialogProps('usage_limit', 'shown')).toEqual({ dialog: 'usage_limit', action: 'shown' });
    expect(chatgptPlanDialogProps('sign_in_again', 'sign_in_result', 'ok')).toEqual({
      dialog: 'sign_in_again',
      action: 'sign_in_result',
      result: 'ok',
    });
    expect(chatgptPlanDialogProps('sign_in_again', 'sign_in_result', 'account_mismatch').result).toBe('account_mismatch');
    expect(chatgptPlanDialogProps('sign_in_again', 'sign_in_result', 'Error: user@x.com').result).toBe('other');
  });
});
