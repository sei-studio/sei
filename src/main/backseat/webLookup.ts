/**
 * The bounded web lookup behind one Backseat turn (261220, game help).
 *
 * Backseat turns are single-shot, so a client search()/visit() the model asks
 * for is run here and the model is called again with the results. Before
 * 261220 that was exactly one more call. Measured on player questions over six
 * games, about half the answers that searched asked for a second lookup in
 * that call (a search() result is a list of snippets, so it wants to visit()
 * the wiki page), which was not honored, and the turn ended on a line like
 * "let me read the wiki page" with no answer behind it.
 *
 * Now a turn gets up to LOOKUP_ROUNDS follow-ups, and the results of the last
 * one say so (LAST_LOOKUP_NOTE), so the final call answers from what it has
 * or says it could not find it instead of promising another look. The text
 * the model writes before each lookup ("let me check") goes to `onLead` before
 * that lookup runs, so the player hears it during the wait; it is left out of
 * the returned content so it is not spoken twice.
 *
 * A server-side search that stopped with pause_turn is resumed once (no tool
 * results to add). Any other tool_use (remember, save_clip, control) gets a
 * plain "ok" result so the request is well-formed, and stays in the returned
 * content so the caller still honors it.
 *
 * Pure (no electron, no session): webLookup.test.ts.
 */
import { isWebTool, mergeFollowUpContent, replyTextOf } from '../../bot/web/webTools.js';

/** Follow-up calls one turn may make after its first response. */
export const LOOKUP_ROUNDS = 2;

/** Added to the results of the last lookup a turn may make. Model-facing. */
export const LAST_LOOKUP_NOTE =
  'That was the last lookup for this answer. Answer them now from what you found. If it does not answer ' +
  'their question, tell them you could not find it, without promising to look again.';

type Block = { type: string; [k: string]: unknown };
interface ToolUse extends Block {
  type: 'tool_use';
  id: string;
  name: string;
  input?: unknown;
}

export interface LookupResponse {
  content: ReadonlyArray<object>;
  stopReason?: string | null;
}

const blocksOf = (r: LookupResponse): Block[] => r.content as unknown as Block[];

export interface LookupToolOutput {
  content: string;
  is_error?: boolean;
}

export async function runWebLookup<R extends LookupResponse>(p: {
  /** The turn's first response. */
  res: R;
  /** The messages that produced it. */
  messages: unknown[];
  /** One more model call with these messages (same system, tools, cap). */
  call: (messages: unknown[]) => Promise<R>;
  /** Run one client web tool. Throws only on abort. */
  runTool: (name: string, input: Record<string, unknown>) => Promise<LookupToolOutput>;
  /** Speak the text written before a lookup, now, before it runs. */
  onLead: (text: string) => void;
  log?: (msg: string, warn?: boolean) => void;
  isAborted?: () => boolean;
  maxRounds?: number;
}): Promise<{ res: R; rounds: number; content: Block[]; unhonored: number }> {
  const maxRounds = p.maxRounds ?? LOOKUP_ROUNDS;
  let res = p.res;
  let messages = p.messages;
  let rounds = 0;
  // Tool calls of the responses before the last one; their text was spoken.
  const earlier: Block[] = [];
  while (rounds < maxRounds) {
    const webUses = blocksOf(res).filter((b): b is ToolUse => b.type === 'tool_use' && isWebTool(String(b.name)));
    const paused = res.stopReason === 'pause_turn';
    if (!webUses.length && !paused) break;
    rounds++;
    messages = [...messages, { role: 'assistant', content: res.content }];
    if (webUses.length) {
      const leadText = replyTextOf(blocksOf(res), '\n');
      if (leadText) p.onLead(leadText);
      const results: Block[] = [];
      for (const b of blocksOf(res)) {
        if (b.type !== 'tool_use') continue;
        const u = b as ToolUse;
        if (!isWebTool(u.name)) {
          results.push({ type: 'tool_result', tool_use_id: u.id, content: 'ok' });
          continue;
        }
        try {
          const r = await p.runTool(u.name, (u.input ?? {}) as Record<string, unknown>);
          results.push({ type: 'tool_result', tool_use_id: u.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) });
          p.log?.(`${u.name}: ${r.is_error ? 'error' : `${r.content.length} chars`}`);
        } catch (err) {
          if (p.isAborted?.()) throw err;
          p.log?.(`${u.name} failed: ${(err as Error).message}`, true);
          results.push({
            type: 'tool_result',
            tool_use_id: u.id,
            content: `${u.name} failed. Tell the player you could not look it up right now.`,
            is_error: true,
          });
        }
      }
      if (rounds === maxRounds) {
        // The note rides inside the last result, which every backend's
        // message mapper carries as is.
        for (let i = results.length - 1; i >= 0; i--) {
          const r = results[i];
          if (typeof r.content === 'string' && r.content !== 'ok') {
            results[i] = { ...r, content: `${r.content}\n\n${LAST_LOOKUP_NOTE}` };
            break;
          }
        }
      }
      messages.push({ role: 'user', content: results });
      earlier.push(...blocksOf(res).filter((b) => b.type === 'tool_use'));
    } else {
      p.log?.('web search paused the turn; resuming once');
      // A resumed server search keeps the whole response: its text before the
      // search was spoken while streaming, and the caller skips that part.
      earlier.push(...blocksOf(res));
      res = await p.call(messages);
      break;
    }
    res = await p.call(messages);
  }
  if (rounds === 0) return { res, rounds, content: blocksOf(res), unhonored: 0 };
  const unhonored = blocksOf(res).filter((b) => b.type === 'tool_use' && isWebTool(String(b.name))).length;
  if (unhonored) p.log?.(`lookup: ${unhonored} more lookup(s) asked for after the last round, not run`);
  return { res, rounds, content: mergeFollowUpContent(earlier, blocksOf(res)) as Block[], unhonored };
}
