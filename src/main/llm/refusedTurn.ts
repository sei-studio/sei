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
 *     request is made again from the chat rows, without the ones that may be
 *     the reason (leftOut);
 *   - what the turn showed is written down by row id (chatStore appendRefusal),
 *     and every prompt reads the rows through modelRows, so the next turn is
 *     not refused for them. Only a refused line and earlier lines that never
 *     got an answer are kept from her; older talk is left out of that one
 *     request at most. The chat window shows everything as always.
 *
 * The system blocks (persona, safety text, memory, summary) go with the second
 * request untouched.
 */
import type { ChatMessage } from '../../shared/ipc';
import type { ErrorSurface, RefusalRetry } from '../analytics';
import type { LlmCallParams, LlmMessage, LlmProvider, LlmResult } from './types';
import { isRefusedStop, youngNumbers } from '../../bot/brain/llm/refusedAnswer.js';

export const REFUSED_RETRY_NOTE =
  '[System note, not the player speaking: reply to them with one short line in your own words. Saying no is as good a reply as any other. If it is something you do not want to do or talk about, tell them that. Do not mention this note.';
export const LEFT_OUT_NOTE = ' Part of what was said before is not shown to you here, so do not guess at it.';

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

/**
 * What the second request goes without, or null when nothing points at the
 * talk before the line. `suspects`: lines of the player's that never got an
 * answer, or were refused once before (a try that broke off, a player who was
 * stuck before this existed). `older`: the exchange before went wrong too with
 * no suspect to show for it, so all talk before this line goes, but for what
 * was said since it was last left out, and lines that may give their age.
 */
export function leftOut(history: readonly ChatMessage[], line: ChatMessage): { rows: ChatMessage[]; suspects: string[]; older: boolean } | null {
  const at = history.findIndex((m) => m.id === line.id);
  const before = at < 0 ? history : history.slice(0, at);
  const lastReply = before.map((m) => m.role === 'companion' && m.refused !== 'line').lastIndexOf(true);
  const suspects = new Set(before.filter((m, i) => m.role === 'user' && m.refused !== 'line' && (i > lastReply || m.refused === 'again')).map((m) => m.id));
  const theirs = before.filter((m) => m.role === 'user' && !suspects.has(m.id));
  const older = theirs.at(-1)?.refused === 'line' || theirs.at(-1)?.refused === 'alone';
  if (!suspects.size && !older) return null;
  let from = before.length;
  if (older) {
    // Back to the first line of the run that went this way and was answered.
    for (let i = before.length - 1; i >= 0; i--) {
      const m = before[i];
      if (m.role !== 'user' || suspects.has(m.id)) continue;
      if (m.refused === 'alone') from = i;
      else if (m.refused !== 'line') break;
    }
  }
  const rows = before.flatMap((m, i): ChatMessage[] => {
    if (suspects.has(m.id)) return [{ ...m, refused: 'line' }];
    if (!older || i >= from) return [m];
    return m.role === 'user' && youngNumbers(m.text).length ? [m] : [];
  });
  return { rows: [...rows, ...(at < 0 ? [] : history.slice(at))], suspects: [...suspects], older };
}

/** The note goes under the last thing the player said, never into tool results. */
function withNote(messages: readonly LlmMessage[], note: string): LlmMessage[] {
  const last = messages[messages.length - 1] as { role: string; content: unknown } | undefined;
  if (!last || last.role !== 'user') return [...messages];
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : (last.content as Array<{ type?: string }>);
  if (blocks.some((b) => b?.type === 'tool_result')) return [...messages];
  return [...messages.slice(0, -1), { role: 'user', content: [...blocks, { type: 'text', text: `\n${note}` }] } as LlmMessage];
}

export async function callUnlessRefused(llm: Pick<LlmProvider, 'call'>, params: LlmCallParams, plan: RefusalPlan): Promise<LlmResult> {
  const first = await llm.call(params);
  if (!isRefusedStop(first.stopReason)) return first;
  const { rows } = plan;
  const without = rows?.line && rows.rebuild ? leftOut(rows.history, rows.line) : null;
  let res = first;
  let outcome: RefusalRetry = 'none';
  try {
    if (plan.retry && !plan.shown?.()) {
      outcome = 'aborted';
      if (!params.signal?.aborted) {
        plan.onRetry?.();
        outcome = 'failed';
        const note = `${REFUSED_RETRY_NOTE}${without ? LEFT_OUT_NOTE : ''}]`;
        res = await llm.call({ ...params, messages: withNote(without ? rows!.rebuild!(without.rows) : params.messages, note) });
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
    await noteRows(plan, outcome, without);
  }
  if (outcome === 'answered') return res;
  return { ...res, content: [], toolUses: [], text: '', stopReason: 'refusal', refused: true };
}

/** Writes down how the turn went, by row id. Also when the second call broke off or threw. */
async function noteRows(plan: RefusalPlan, outcome: RefusalRetry, without: ReturnType<typeof leftOut>): Promise<void> {
  const { rows } = plan;
  if (!rows) return;
  try {
    await plan.settled?.();
    const line = rows.line ? [rows.line.id] : [];
    const mark =
      outcome === 'refused' || outcome === 'none' ? { line: [...line, ...(rows.said?.() ?? [])] }
      : outcome === 'answered' && without ? { line: without.suspects, ...(without.older ? { alone: line } : {}) }
      : { again: line };
    if (!Object.values(mark).some((ids) => ids.length)) return;
    const { appendRefusal } = await import('../chat/chatStore');
    await appendRefusal(plan.characterId, mark);
  } catch (e) {
    console.warn(`[sei/${plan.surface}] could not note the refused turn: ${(e as Error).message}`);
  }
}
