/**
 * 261227: an answer with nothing in it leaves a trace. A refusal, or thinking
 * that used up max_tokens on a model that always thinks, comes back as a normal
 * 200, so no error path sees it: on a call, a screen look or in a minigame she
 * just says nothing. Counted in `surface_error` (which carries provider and
 * model); what the player sees does not change.
 */
import type { ErrorSurface } from '../analytics';
import type { LlmResult } from './types';
import { isRefusedStop } from '../../bot/brain/llm/refusedAnswer.js';

/** @param replyOwed the player spoke and has had no line yet, so choosing silence counts too */
export function emptyAnswerClass(res: Pick<LlmResult, 'content' | 'stopReason'>, replyOwed = false): string | null {
  if (isRefusedStop(res.stopReason)) return 'model_refusal';
  if (res.stopReason === 'pause_turn') return null;
  const blocks = res.content as Array<{ type?: string; text?: string }>;
  if (blocks.some((b) => b?.type === 'tool_use' || (b?.type === 'text' && b.text?.trim()))) return null;
  if (res.stopReason === 'max_tokens') return 'empty_at_limit';
  return replyOwed ? 'empty_reply' : null;
}

/** Fire and forget; never throws. */
export function noteEmptyAnswer(surface: ErrorSurface, res: Pick<LlmResult, 'content' | 'stopReason' | 'refusalCategory' | 'refused' | 'secondTry'>, characterId: string, replyOwed = false): void {
  if (res.refused) return; // counted where it was dropped (refusedTurn.ts)
  const cls = emptyAnswerClass(res, replyOwed);
  if (!cls) return;
  console.warn(`[sei/${surface}] empty answer char=${characterId.slice(0, 8)} ${cls} stop=${res.stopReason ?? '?'}`);
  void import('../analytics').then((a) => a.captureSurfaceError(surface, cls, characterId, ...(cls === 'model_refusal' ? [{ refusal_category: res.refusalCategory ?? 'none' }] : res.secondTry ? [{ second_try: res.secondTry }] : []))).catch(() => {});
}
