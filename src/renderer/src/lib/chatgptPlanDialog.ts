/**
 * Which ChatGPT-plan dialog is up, and `chatgpt_plan_dialog` analytics
 * (261221, T753). ChatgptPlanHost shows at most one of these at a time.
 *
 * chatgpt_plan_dialog {dialog, action, result?}: shape only.
 *   dialog: usage_limit | sign_in_again | request_rejected
 *   action: shown | try_again | manage_usage | sign_in | sign_in_result | cancel | closed
 *   result (sign_in_result): ok, or the sign-in failure reason token
 */
import type { ChatgptStatus } from '@shared/chatgptPlan';

export type ChatgptPlanDialog = 'usage_limit' | 'sign_in_again' | 'request_rejected';

export type ChatgptPlanDialogAction =
  | 'shown'
  | 'try_again'
  | 'manage_usage'
  | 'sign_in'
  | 'sign_in_result'
  | 'cancel'
  | 'closed';

/** The dialog ChatgptPlanHost renders for this state (same order as its checks). */
export function chatgptPlanDialogOf(
  status: Pick<ChatgptStatus, 'usageLimited' | 'blockedCode'> | null,
  limitDialog: boolean,
  blockDialog: string | null,
): ChatgptPlanDialog | null {
  if (!status) return null;
  if (limitDialog && status.usageLimited) return 'usage_limit';
  if (blockDialog && status.blockedCode === blockDialog) {
    if (blockDialog === 'CHATGPT_AUTH_REJECTED') return 'sign_in_again';
    if (blockDialog === 'CHATGPT_REQUEST_REJECTED') return 'request_rejected';
  }
  return null;
}

/** The props of one chatgpt_plan_dialog event. */
export function chatgptPlanDialogProps(
  dialog: ChatgptPlanDialog,
  action: ChatgptPlanDialogAction,
  result?: string,
): Record<string, string> {
  return {
    dialog,
    action,
    ...(result !== undefined ? { result: /^[a-z0-9_]{1,48}$/.test(result) ? result : 'other' } : {}),
  };
}
