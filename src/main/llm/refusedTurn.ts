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
 *   - refused with and without the talk before it, a line is left out of the
 *     next requests, read once more when one of those went through, and hidden
 *     from her for good when that is refused (bot/brain/llm/refusedTalk.js, which also says
 *     when older talk stays out). Hidden rows are written down by row id
 *     (chatStore appendRefusal), and every prompt reads the rows through
 *     modelRows. The chat window shows everything as always.
 *
 * The system blocks (persona, safety text, memory, summary) go with the second
 * request untouched.
 */
import type { ChatMessage } from '../../shared/ipc';
import type { ErrorSurface, RefusalRetry } from '../analytics';
import type { LlmCallParams, LlmMessage, LlmProvider, LlmResult } from './types';
import { isRefusedStop } from '../../bot/brain/llm/refusedAnswer.js';
import { createRefusedTalk } from '../../bot/brain/llm/refusedTalk.js';
import { scopeNow } from '../profile/scopeBarrier';

export const REFUSED_RETRY_NOTE =
  '[System note, not the player speaking: reply to them with one short line in your own words. Saying no is as good a reply as any other. If it is something you do not want to do or talk about, tell them that. Do not mention this note.]';

/** The same for a greeting: the player has not said anything there is to turn down. */
export const REFUSED_GREETING_NOTE =
  '[System note, not the player speaking: greet them with one short line in your own words. Do not mention this note.]';

export interface RefusalPlan {
  surface: ErrorSurface;
  characterId: string;
  /** The player waits for this turn, so it may be asked once more. */
  retry?: boolean;
  /** She greets, and nobody asked her anything (T862): another note, and named on the event. */
  greeting?: boolean;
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

/** What is left out per character, until the app closes or the account changes. */
const talks = new Map<string, ReturnType<typeof createRefusedTalk>>();
/** Every test starts without one. */
export const _resetRefusedTalkForTests = (): void => talks.clear();
function talkOf(key: string): ReturnType<typeof createRefusedTalk> {
  const talk = talks.get(key) ?? createRefusedTalk();
  talks.set(key, talk);
  return talk;
}

/**
 * The rows with the older talk marked that stays out. For a surface that also
 * copies rows somewhere else (the Backseat session notes): from there they
 * would be back in every request.
 */
export function markOlderOut(characterId: string, rows: ChatMessage[]): ChatMessage[] {
  const talk = talks.get(`${scopeNow()}/${characterId}`);
  return talk ? rows.map((m) => (!m.refused && talk.staysOut(m.id) ? { ...m, refused: 'out' as const } : m)) : rows;
}

/** The talk before the line, oldest first, without the rows that are hidden for good. Without a line, all of it. */
function talkBefore(history: readonly ChatMessage[], line: ChatMessage | undefined, waiting: readonly string[]): string[] {
  const at = line ? history.findIndex((m) => m.id === line.id) : -1;
  return (at < 0 ? history : history.slice(0, at)).filter((m) => (m.refused !== 'line' || waiting.includes(m.id)) && (m.role !== 'system' || m.event)).map((m) => m.id);
}

/** The rows for one request: `out` is missing (chat/transcript.ts says so), and `back` is read again. */
const rowsFor = (history: readonly ChatMessage[], out: readonly string[], back: readonly string[] = []): ChatMessage[] =>
  history.map((m) => {
    if (back.includes(m.id)) return { ...m, refused: undefined };
    return out.includes(m.id) && !m.refused ? { ...m, refused: 'out' as const } : m;
  });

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
  const talk = talkOf(`${scope}/${plan.characterId}`);
  const before = rows?.rebuild ? talkBefore(rows.history, rows.line, talk.waiting) : [];
  const asked = plan.retry === true && !!rows?.line;
  const full = talk.plan(before, { asked });
  const changed = full.back.length > 0 || !!rows?.rebuild && rows.history.some((m) => !m.refused && full.out.includes(m.id));
  const first = await llm.call({ ...params, messages: changed ? rows!.rebuild!(rowsFor(rows!.history, full.out, full.back)) : params.messages });
  // The same id is another chat in another account (a Backseat turn is not a scoped one, see appendRefusal).
  const here = (): boolean => scopeNow() === scope;
  if (!isRefusedStop(first.stopReason)) {
    const waited = talk.waiting;
    talk.passed(full);
    if (here() && talk.waiting !== waited) await note(plan, talk, []);
    return first;
  }
  let hide = talk.refused(full);
  // Without the lines that were just found out, else without all the talk before.
  const short = { ...full, out: hide.length ? [...full.out, ...hide] : [...full.older, ...full.out], back: [], cut: true };
  let res = first;
  let outcome: RefusalRetry = 'none';
  try {
    if (plan.retry && !plan.shown?.()) {
      outcome = 'aborted';
      if (!params.signal?.aborted) {
        plan.onRetry?.();
        outcome = 'failed';
        res = await llm.call({ ...params, messages: withNote(rows?.rebuild ? rows.rebuild(rowsFor(rows.history, short.out)) : params.messages, plan.greeting ? REFUSED_GREETING_NOTE : REFUSED_RETRY_NOTE) });
        outcome = isRefusedStop(res.stopReason) ? 'refused' : 'answered';
        if (outcome === 'refused') hide = [...hide, ...talk.refused(short)];
        else talk.passed(short);
      }
    }
  } finally {
    if (outcome === 'failed' && params.signal?.aborted) outcome = 'aborted';
    // Shape only: that it was refused, under which category, and how it ended.
    const category = first.refusalCategory ?? 'none';
    console.warn(`[sei/${plan.surface}] refused char=${plan.characterId.slice(0, 8)} category=${category} second_try=${outcome}`);
    void import('../analytics')
      .then((a) => a.captureSurfaceError(plan.surface, 'model_refusal', plan.characterId, { ...(plan.greeting ? { turn: 'greeting' as const } : {}), refusal_category: category, refusal_retry: outcome }))
      .catch(() => {});
    if (here()) await note(plan, talk, hide, outcome === 'refused' || outcome === 'none');
  }
  if (outcome === 'answered') return res;
  return { ...res, content: [], toolUses: [], text: '', stopReason: 'refusal', refused: true };
}

/**
 * Keeps the chat file up to date with `talk`: the rows hidden for good, and
 * those that wait. `alone`: this turn's own rows wait from now on.
 */
async function note(plan: RefusalPlan, talk: ReturnType<typeof createRefusedTalk>, hide: string[], alone = false): Promise<void> {
  const { rows } = plan;
  const own = alone && rows ? [...(rows.line ? [rows.line.id] : []), ...(rows.said?.() ?? [])] : [];
  if (own.length) talk.refusedAlone(own);
  try {
    if (alone) await plan.settled?.();
    const { appendRefusal, setUndecided } = await import('../chat/chatStore');
    setUndecided(plan.characterId, talk.waiting);
    if (hide.length) await appendRefusal(plan.characterId, { line: hide });
  } catch (e) {
    console.warn(`[sei/${plan.surface}] could not note the refused turn: ${(e as Error).message}`);
  }
}
