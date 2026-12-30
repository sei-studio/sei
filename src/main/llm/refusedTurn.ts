/**
 * 261230 (T857): a refused answer is a failed call.
 *
 * A refusal comes back as a normal 200 (bot/brain/llm/refusedAnswer.js), so it
 * used to be handled like an answer: half a line was shown and saved, its tool
 * calls ran, and the history kept it. With a refused turn in the history the
 * turns after it are refused as well, and she says nothing from then on.
 *
 * Every chat, call and Backseat turn asks the model through here:
 *   - the refused answer is dropped whole, its text and its tool calls;
 *   - a turn the player waits for is asked once more, with a short note that
 *     lets her turn the thing down herself. Never a third time;
 *   - refused again (or something of it was already shown or spoken, so it
 *     cannot be asked twice): the player's line and what she got out leave what
 *     the model reads (chatStore appendRefusal), so the next turn is not
 *     refused for them. The chat window still shows them;
 *   - when the turn before went the same way, the cause sits further back, and
 *     the second try goes without the talk before this line.
 */
import type { ChatMessage } from '../../shared/ipc';
import type { ErrorSurface } from '../analytics';
import type { LlmCallParams, LlmMessage, LlmProvider, LlmResult } from './types';
import { isRefusedStop } from '../../bot/brain/llm/refusedAnswer.js';

export const REFUSED_RETRY_NOTE =
  '[System note, not the player speaking: answer them now in one short line. If it is something you do not want to do or talk about, say so in your own words. Do not mention this note.]';

export interface RefusalPlan {
  surface: ErrorSurface;
  characterId: string;
  /** The player waits for this turn, so it may be asked once more. */
  retry?: boolean;
  /** Was anything of the answer shown or spoken already? */
  shown?: () => boolean;
  /** Before the second call: forget what the first one streamed. */
  onRetry?: () => void;
  /** The player's line this turn answers: when it was sent, the rows read for it, and where its messages begin. */
  line?: { sentAt: number; history: readonly ChatMessage[]; from: number };
  /** Rows of this turn still being written. */
  settled?: () => Promise<unknown>;
}

/** Was the exchange before this line refused too? `history` may end on the line itself. */
export function refusedBefore(history: readonly ChatMessage[], sentAt: number): boolean {
  const prev = history.filter((m) => m.role !== 'system' && m.ts < sentAt).at(-1);
  return prev?.refused === 'line';
}

/** The note goes under the last thing the player said, never into tool results. */
function withNote(messages: readonly LlmMessage[]): LlmMessage[] {
  const last = messages[messages.length - 1] as { role: string; content: unknown } | undefined;
  if (!last || last.role !== 'user') return [...messages];
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : (last.content as Array<{ type?: string }>);
  if (blocks.some((b) => b?.type === 'tool_result')) return [...messages];
  return [...messages.slice(0, -1), { role: 'user', content: [...blocks, { type: 'text', text: `\n${REFUSED_RETRY_NOTE}` }] } as LlmMessage];
}

export async function callUnlessRefused(llm: Pick<LlmProvider, 'call'>, params: LlmCallParams, plan: RefusalPlan): Promise<LlmResult> {
  const first = await llm.call(params);
  if (!isRefusedStop(first.stopReason)) return first;
  const { line } = plan;
  let res = first;
  let outcome: 'answered' | 'refused' | 'none' = 'none';
  let alone = false;
  try {
    if (plan.retry && !plan.shown?.() && !params.signal?.aborted) {
      alone = !!line && refusedBefore(line.history, line.sentAt);
      plan.onRetry?.();
      outcome = 'refused';
      res = await llm.call({ ...params, messages: withNote(alone ? params.messages.slice(line!.from) : params.messages) });
      if (!isRefusedStop(res.stopReason)) outcome = 'answered';
    }
  } finally {
    // Shape only: that it was refused, under which category, and how it ended.
    const category = first.refusalCategory ?? 'none';
    console.warn(`[sei/${plan.surface}] refused char=${plan.characterId.slice(0, 8)} category=${category} second_try=${outcome}`);
    void import('../analytics')
      .then((a) => a.captureSurfaceError(plan.surface, 'model_refusal', plan.characterId, { refusal_category: category, refusal_retry: outcome }))
      .catch(() => {});
  }
  // Asked alone and refused all the same: it was the line, not the talk before it.
  const mark = outcome !== 'answered' ? { since: line?.sentAt } : alone ? { before: line?.sentAt } : null;
  if (line && mark && !params.signal?.aborted) {
    try {
      await plan.settled?.();
      const { appendRefusal } = await import('../chat/chatStore');
      await appendRefusal(plan.characterId, mark);
    } catch (e) {
      console.warn(`[sei/${plan.surface}] could not note the refused turn: ${(e as Error).message}`);
    }
  }
  if (outcome === 'answered') return res;
  return { ...res, content: [], toolUses: [], text: '', stopReason: 'refusal', refused: true };
}
