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
 *     lets her turn the thing down herself. Never a third time. That second
 *     request is made again from the chat rows, without any talk before the
 *     line, since the cause may be there;
 *   - what the turn showed is written down by row id (chatStore appendRefusal),
 *     and every prompt reads the rows through modelRows, so the next turn is
 *     not refused for them. A line is kept from her when it was refused with
 *     and without the talk before it, or when the search for a cause in that
 *     talk ends on it (bot/brain/llm/refusedHunt.js). The chat window shows
 *     everything as always.
 *
 * The system blocks (persona, safety text, memory, summary) go with the second
 * request untouched.
 */
import type { ChatMessage } from '../../shared/ipc';
import type { ErrorSurface, RefusalRetry } from '../analytics';
import type { LlmCallParams, LlmMessage, LlmProvider, LlmResult } from './types';
import { isRefusedStop } from '../../bot/brain/llm/refusedAnswer.js';
import { createHunt } from '../../bot/brain/llm/refusedHunt.js';
import { scopeNow } from '../profile/scopeBarrier';

export const REFUSED_RETRY_NOTE =
  '[System note, not the player speaking: reply to them with one short line in your own words. Saying no is as good a reply as any other. If it is something you do not want to do or talk about, tell them that. Do not mention this note.]';

export interface RefusalPlan {
  surface: ErrorSurface;
  characterId: string;
  /** The player waits for this turn, so it may be asked once more. */
  retry?: boolean;
  /** Was anything of the answer shown or spoken already? */
  shown?: () => boolean;
  /** Before the second call: forget what the first one streamed. */
  onRetry?: () => void;
  /** The chat rows behind this turn. */
  rows?: {
    /** The rows its messages were made from, and the line it answers (not always one of them). */
    history: readonly ChatMessage[];
    line?: ChatMessage;
    /** Rows of hers this turn has added. */
    said?: () => readonly string[];
    /** The same request made from other rows. */
    rebuild?: (rows: ChatMessage[]) => LlmMessage[];
  };
  /** Rows of this turn still being written. */
  settled?: () => Promise<unknown>;
}

/** One search per character, until the app closes or the account changes. */
const hunts = new Map<string, ReturnType<typeof createHunt>>();
function huntOf(key: string): ReturnType<typeof createHunt> {
  const hunt = hunts.get(key) ?? createHunt();
  hunts.set(key, hunt);
  return hunt;
}

/** The talk before the line that the model reads, oldest first. Without a line, all of it. */
function talkBefore(history: readonly ChatMessage[], line?: ChatMessage): ChatMessage[] {
  const at = line ? history.findIndex((m) => m.id === line.id) : -1;
  return (at < 0 ? history : history.slice(0, at)).filter((m) => m.refused !== 'line' && (m.role !== 'system' || m.event));
}

/** The rows without these, for one request (chat/transcript.ts says that some are missing). */
const without = (history: readonly ChatMessage[], ids: readonly string[]): ChatMessage[] =>
  history.map((m) => (ids.includes(m.id) ? { ...m, refused: 'out' as const } : m));

/** The note goes under the last thing the player said, never into tool results. */
function withNote(messages: readonly LlmMessage[], note: string): LlmMessage[] {
  const last = messages[messages.length - 1] as { role: string; content: unknown } | undefined;
  if (!last || last.role !== 'user') return [...messages];
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : (last.content as Array<{ type?: string }>);
  if (blocks.some((b) => b?.type === 'tool_result')) return [...messages];
  return [...messages.slice(0, -1), { role: 'user', content: [...blocks, { type: 'text', text: `\n${note}` }] } as LlmMessage];
}

export async function callUnlessRefused(llm: Pick<LlmProvider, 'call'>, params: LlmCallParams, plan: RefusalPlan): Promise<LlmResult> {
  const { rows } = plan;
  const scope = scopeNow();
  const hunt = huntOf(`${scope}/${plan.characterId}`);
  const talk = rows?.rebuild ? talkBefore(rows.history, rows.line) : [];
  const older = talk.map((m) => m.id);
  const unanswered = talk.filter((m, i) => m.role === 'user' && talk[i + 1]?.role !== 'companion').map((m) => m.id);
  const asked = plan.retry === true && !!rows?.line;
  const trial = hunt.plan(older, { test: asked, unanswered });
  const messages = (out: string[]): LlmCallParams['messages'] => (out.length ? rows!.rebuild!(without(rows!.history, out)) : params.messages);
  const first = await llm.call({ ...params, messages: messages(trial.out) });
  if (!isRefusedStop(first.stopReason)) {
    if (asked) hunt.accepted(trial);
    return first;
  }
  let res = first;
  let outcome: RefusalRetry = 'none';
  try {
    if (plan.retry && !plan.shown?.()) {
      outcome = 'aborted';
      if (!params.signal?.aborted) {
        plan.onRetry?.();
        outcome = 'failed';
        res = await llm.call({ ...params, messages: withNote(messages(older), REFUSED_RETRY_NOTE) });
        outcome = isRefusedStop(res.stopReason) ? 'refused' : 'answered';
      }
    }
  } finally {
    if (outcome === 'failed' && params.signal?.aborted) outcome = 'aborted';
    // Shape only: that it was refused, under which category, and how it ended.
    const category = first.refusalCategory ?? 'none';
    console.warn(`[sei/${plan.surface}] refused char=${plan.characterId.slice(0, 8)} category=${category} second_try=${outcome}`);
    void import('../analytics')
      .then((a) => a.captureSurfaceError(plan.surface, 'model_refusal', plan.characterId, { refusal_category: category, refusal_retry: outcome }))
      .catch(() => {});
    // The same id is another chat in another account (a Backseat turn is not a scoped one, see appendRefusal).
    if (scopeNow() === scope) await noteRows(plan, outcome, asked && outcome === 'answered' ? hunt.fineWithout(trial, older) : []);
  }
  if (outcome === 'answered') return res;
  return { ...res, content: [], toolUses: [], text: '', stopReason: 'refusal', refused: true };
}

/** Writes down which rows are kept from her, by row id. */
async function noteRows(plan: RefusalPlan, outcome: RefusalRetry, found: string[]): Promise<void> {
  const { rows } = plan;
  if (!rows) return;
  try {
    await plan.settled?.();
    const line = outcome === 'refused' || outcome === 'none' ? [...(rows.line ? [rows.line.id] : []), ...(rows.said?.() ?? [])] : found;
    if (!line.length) return;
    const { appendRefusal } = await import('../chat/chatStore');
    await appendRefusal(plan.characterId, { line });
  } catch (e) {
    console.warn(`[sei/${plan.surface}] could not note the refused turn: ${(e as Error).message}`);
  }
}
