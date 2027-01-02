/**
 * Anthropic adapter (covers BOTH cloud-proxy and local BYOK Anthropic).
 *
 * HARD CONSTRAINT (china-compat W1): this path must be byte-for-byte
 * behaviorally identical to the pre-layer code. It therefore:
 *   - builds its client through buildChatSdk() (the exact same SDK wiring,
 *     including apiKey:null header suppression on cloud-proxy and
 *     maxRetries:1) — which is also the seam every existing test mocks;
 *   - passes system / tools / tool_choice / stop_sequences / messages through
 *     UNTOUCHED, cache_control breakpoints included;
 *   - uses client.messages.stream() when a streaming callback is given
 *     (text deltas awaited in order; contentBlock events delivered exactly
 *     once with the emitted-count dedupe drawService used), and
 *     client.messages.create() otherwise.
 * 261013 exception: applyPromptBudget (bot/brain/llm/promptBudget.js) logs a
 * prompt over Haiku 5.5's 100k long-prompt price tier without touching it,
 * and only past 90% of the model's hard context limit (900k of 1M) drops the
 * oldest whole turns, where the API would otherwise reject the call.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { buildChatSdk } from '../chat/sdk';
import type { LlmBackend, LlmCallParams, LlmProvider, LlmResult, LlmToolUse } from './types';
import { textOfContent } from './messageMappers';
import { webPageError } from './webPage';
import { requestDeadline } from './timeout';
import { applyAnthropicModelDefaults } from '../../bot/brain/llm/anthropicModelDefaults.js';
import { isRefusedStop, refusalCategory } from '../../bot/brain/llm/refusedAnswer.js';
import { applyPickedModelRules } from '../../bot/brain/llm/pickedAnthropicModel.js';
import { applyPromptBudget, describeBudgetReport } from '../../bot/brain/llm/promptBudget.js';
import { createTextJoiner } from '../../bot/brain/llm/textJoin.js';

type ClientLike = {
  messages: {
    create: (req: unknown, opts?: unknown) => Promise<unknown>;
    stream?: (req: unknown, opts?: unknown) => unknown;
  };
};

interface StreamLike extends AsyncIterable<unknown> {
  on?: (event: string, cb: (arg: unknown) => void) => unknown;
  finalMessage: () => Promise<{ content: unknown[]; usage?: unknown; stop_reason?: string | null; stop_details?: unknown }>;
}

function toResult(res: { content: unknown[]; usage?: unknown; stop_reason?: string | null; stop_details?: unknown }): LlmResult {
  // The SDK hands a non-JSON 200 (a login page) back as its text.
  if (typeof res === 'string') throw webPageError();
  const content = (res.content ?? []) as Anthropic.Messages.ContentBlock[];
  const toolUses: LlmToolUse[] = [];
  for (const b of content) {
    if ((b as { type?: string })?.type === 'tool_use') {
      const tu = b as unknown as { id: string; name: string; input: Record<string, unknown> };
      toolUses.push({ id: tu.id, name: tu.name, input: tu.input ?? {} });
    }
  }
  const u = (res.usage ?? {}) as LlmResult['usage'];
  return {
    content,
    toolUses,
    text: textOfContent(content as Array<{ type?: string; text?: string }>),
    usage: u,
    stopReason: res.stop_reason ?? null,
    ...(isRefusedStop(res.stop_reason) ? { refusalCategory: refusalCategory(res.stop_reason, res.stop_details as { category?: string } | null) } : {}),
  };
}

const offersSearch = (tools: LlmCallParams['tools']): boolean =>
  !!tools?.some((t) => String((t as { type?: unknown }).type ?? '').startsWith('web_search'));

/** Hand a streamed answer's text on as it is written, and say when a search starts after some of it. */
async function readText(
  stream: AsyncIterable<unknown>,
  p: Pick<LlmCallParams, 'onTextDelta' | 'onBeforeSearch' | 'onFirstToken'> & { onEvent?: () => void },
): Promise<void> {
  let sawText = false;
  // 261231 (T875): the text on either side of a web search reaches a call as one stream.
  const join = createTextJoiner();
  let sinceSearch = '';
  let blocks = 0;
  for await (const ev of stream) {
    p.onEvent?.();
    const e = ev as { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string } };
    if (e.type === 'content_block_start') {
      if (e.content_block?.type !== 'text') join.cut();
      if (e.content_block?.type === 'server_tool_use' && sinceSearch.trim()) {
        await p.onBeforeSearch?.(sinceSearch.trim(), blocks);
        sinceSearch = '';
      }
      blocks += 1;
    }
    if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && typeof e.delta.text === 'string') {
      if (!sawText && e.delta.text) {
        sawText = true;
        p.onFirstToken?.();
      }
      const text = join.push(e.delta.text);
      sinceSearch += text;
      await p.onTextDelta?.(text);
    }
  }
}

/**
 * 261008: Haiku 5.x turns adaptive thinking ON when the request says nothing
 * (Haiku 4.5 had no thinking unless asked). Every caller of this layer sizes
 * max_tokens for a spoken or chat reply (160-400), and with thinking on, 5.5
 * spent that budget thinking and stopped at max_tokens on 63-100% of chat and
 * voice turns in scripts/remember-eval.ts, often leaving an empty remember({}).
 * The rules (thinking disabled unless the caller asked for adaptive, no fixed
 * budget, no temperature/top_p/top_k, no assistant prefill) live in the bot's
 * anthropicModelDefaults.js so the bot process and main apply the same ones.
 * Other models are left untouched (Sonnet 5 callers keep their behavior).
 */
export function applyModelDefaults(params: Record<string, unknown>): Record<string, unknown> {
  return applyAnthropicModelDefaults(params) as Record<string, unknown>;
}

export async function createAnthropicProvider(backend: LlmBackend, picked?: string): Promise<LlmProvider> {
  // Fresh per build (every call site already rebuilds per turn), so a
  // cloud<->local switch or JWT rotation is picked up exactly as before.
  const sdk = await buildChatSdk();
  const { client } = sdk;
  // 261220 (T727): the backend of the client actually built wins over the
  // caller's guess (buildChatSdk reads the config again; a switch in between
  // used to leave a cloud client behind a provider labelled 'local').
  const actualBackend: LlmBackend = sdk.backend ?? backend;
  // Product call 261227: an own key answers with the model picked in Playtime.
  const model = (actualBackend === 'local' && picked) || sdk.model;
  const c = client as unknown as ClientLike;

  async function call(p: LlmCallParams): Promise<LlmResult> {
    // Build the request with only the fields the caller provided, so the SDK
    // (and every test spy asserting on params) sees the same object shape the
    // pre-layer call sites produced.
    const params: Record<string, unknown> = {
      model: p.model ?? model,
      max_tokens: p.maxTokens,
      messages: p.messages,
    };
    if (p.system !== undefined) params.system = p.system;
    if (p.tools !== undefined) params.tools = p.tools;
    if (p.toolChoice !== undefined) params.tool_choice = p.toolChoice;
    if (p.stopSequences !== undefined) params.stop_sequences = p.stopSequences;
    if (p.anthropicExtra) Object.assign(params, p.anthropicExtra);
    // An own key's picked model gets the rules of that model. A call that
    // names its own model (helpers) and Sei cloud keep the companion rules.
    if (actualBackend === 'local' && p.model === undefined) applyPickedModelRules(params);
    else applyModelDefaults(params);
    const budget = applyPromptBudget(params);
    if (budget) console.warn(describeBudgetReport(budget, 'main'));
    const opts: Record<string, unknown> = {};
    if (p.timeoutMs !== undefined) opts.timeout = p.timeoutMs;
    if (p.maxRetries !== undefined) opts.maxRetries = p.maxRetries;
    if (p.signal !== undefined) opts.signal = p.signal;

    // 261231: a caller that only wants to know when a search starts. Without a
    // search on offer there is nothing to listen for: the plain request below.
    if (p.onBeforeSearch && !p.onTextDelta && !p.onContentBlock && offersSearch(p.tools)) {
      return await listenForSearch(p, params, opts);
    }

    if (p.onTextDelta || p.onContentBlock) {
      const stream = c.messages.stream!(params, opts) as StreamLike;
      // contentBlock dedupe is by COUNT (drawService's original logic): the
      // event blocks and finalMessage().content are not guaranteed to be the
      // same references, and events arrive in content order, so the count of
      // events handled is exactly the prefix of final.content to skip.
      let emitted = 0;
      if (p.onContentBlock && typeof stream.on === 'function') {
        stream.on('contentBlock', (b) => {
          emitted += 1;
          p.onContentBlock!(b as Anthropic.Messages.ContentBlock);
        });
      }
      if (p.onTextDelta) await readText(stream, p);
      const final = await stream.finalMessage();
      if (p.onContentBlock) {
        for (let i = emitted; i < final.content.length; i++) {
          p.onContentBlock(final.content[i] as Anthropic.Messages.ContentBlock);
        }
      }
      return toResult(final);
    }

    const res = (await c.messages.create(params, Object.keys(opts).length ? opts : undefined)) as {
      content: unknown[];
      usage?: unknown;
      stop_reason?: string | null;
    };
    return toResult(res);
  }

  /**
   * The plain request, sent as a stream so the caller hears of a search when
   * it starts. Everything else stays as with create(): the whole answer comes
   * back at once, a request that goes quiet is a timeout, and one that breaks
   * off is asked once more (the SDK retries, and times, only what happens
   * before the response headers), unless a line of it is already out and the
   * caller cannot take that line a second time (onAskAgain).
   */
  async function listenForSearch(p: LlmCallParams, params: Record<string, unknown>, opts: Record<string, unknown>): Promise<LlmResult> {
    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort();
    if (p.signal?.aborted) controller.abort();
    else p.signal?.addEventListener('abort', onParentAbort, { once: true });
    /** Runs from the response headers on; before them the SDK's own timeout does. */
    const quiet: { deadline?: ReturnType<typeof requestDeadline> } = {};
    let began = false;
    let told = false;
    const heard = (): void => {
      began = true;
      if (quiet.deadline) quiet.deadline.rearm();
      else if (p.timeoutMs !== undefined) quiet.deadline = requestDeadline(controller, p.timeoutMs);
    };
    try {
      const stream = c.messages.stream!(params, { ...opts, signal: controller.signal }) as StreamLike;
      // The headers are in. What fails from here on, before the first event
      // too ("overloaded", a dropped connection), nobody else asks again.
      stream.on?.('connect', heard);
      await readText(stream, {
        onEvent: heard,
        onBeforeSearch: async (text, at) => {
          told = true;
          await p.onBeforeSearch!(text, at);
        },
      });
      return toResult(await stream.finalMessage());
    } catch (err) {
      if (p.signal?.aborted || !began) throw err;
      if ((told && !p.onAskAgain) || p.maxRetries === 0) {
        // As the SDK says it. The abort was ours, not the caller's.
        throw quiet.deadline?.fired ? Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }) : err;
      }
      console.warn(`[sei/llm] answer broke off (${(err as Error)?.name ?? 'error'}), asking once more`);
      if (told) p.onAskAgain!();
    } finally {
      quiet.deadline?.clear();
      p.signal?.removeEventListener('abort', onParentAbort);
    }
    return toResult((await c.messages.create(params, Object.keys(opts).length ? opts : undefined)) as Parameters<typeof toResult>[0]);
  }

  return {
    call,
    backend: actualBackend,
    kind: 'anthropic',
    model,
    vision: 'yes',
    streaming: true,
  };
}
