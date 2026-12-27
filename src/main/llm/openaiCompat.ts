/**
 * OpenAI-compatible adapter for the main-process LLM layer: openai, grok,
 * openrouter, deepseek, qwen (DashScope compatible mode) + the grandfathered
 * set (mistral, together, groq, fireworks, cerebras, perplexity). All speak
 * `/chat/completions` with bearer auth.
 *
 * Beyond the bot's adapter this one adds:
 *   - SSE streaming when onTextDelta is given: text deltas surface as they
 *     arrive; tool_call deltas are BUFFERED per index and parsed once complete.
 *   - stopSequences → `stop`.
 *   - forced tool_choice → {type:'function', function:{name}}, with a
 *     JSON-parse fallback when the model answers in text anyway.
 *   - DeepSeek: DEEPSEEK_EXTRA_BODY (thinking disabled — V4 thinking mode
 *     requires reasoning_content round-trips that plain OpenAI-compat clients
 *     strip) and the FIRST_TOKEN_TIMEOUT_FLOOR_MS floor (DeepSeek QUEUES under
 *     load instead of 429ing; a stalled request must never be fast-retried,
 *     and this adapter never retries anything).
 *
 * Timeout semantics: the timer is armed at max(caller timeout, per-provider
 * floor) and RE-ARMED on every received chunk, except while the model is
 * only thinking, so it acts as a first-token/idle timeout rather than cutting off a healthy long stream.
 */
import type { ProviderKind } from '../../shared/llmCatalog';
import { DEEPSEEK_EXTRA_BODY, FIRST_TOKEN_TIMEOUT_FLOOR_MS, modelVision } from '../../shared/llmCatalog';
import type { LlmCallParams, LlmProvider, LlmResult, LlmToolUse } from './types';
import { webPageError } from './webPage';
import { requestDeadline, timeoutOr } from './timeout';
import {
  callWithEmptyRetry,
  compatVariants,
  estimateTokens,
  hasReasoningText,
  loadThinkingFacts,
  noteAnswer,
  sendVariants,
  thinkingKey,
  thinkingUsage,
  visibleText,
  type TokenVariant,
} from '../../bot/brain/llm/thinkingBudget.js';
import { reportEmptyAtLimit } from './emptyReply';
import { applyStopSequences, createStreamGate } from './chatgptResponses';
import {
  anthropicToOpenAIMessages,
  anthropicToolsToOpenAITools,
  flattenSystem,
  forcedToolPromptNote,
  normalizeOpenAIStopReason,
  normalizeOpenAIUsage,
  openAIToolCallsToUses,
  parseToolJsonFallback,
  synthesizeContent,
  toolChoiceToOpenAI,
} from './messageMappers';

const DEFAULT_TIMEOUT_MS = 30_000;
/** How long a stream is read on past the visible budget (a tool call, the usage block). */
const PAST_BUDGET_MS = 8_000;

/** Effective wall/idle timeout for one request. Exported for tests. */
export function effectiveTimeoutMs(kind: ProviderKind, requested: number | undefined): number {
  return Math.max(requested ?? DEFAULT_TIMEOUT_MS, FIRST_TOKEN_TIMEOUT_FLOOR_MS[kind] ?? 0);
}

/**
 * Request body for one call. `tok` is the token / thinking part, one of
 * compatVariants() (default: its first choice with nothing known about the
 * model). Exported for tests (deepseek extra body, stop mapping).
 */
export function buildRequestBody(
  kind: ProviderKind,
  model: string,
  p: LlmCallParams,
  stream: boolean,
  tok: TokenVariant = compatVariants({ kind, baseUrl: '', model, maxTokens: p.maxTokens })[0],
): Record<string, unknown> {
  let systemText = flattenSystem(p.system);
  // Forced tool_choice rides the request AND the prompt: the note costs
  // little and covers compat providers that accept the field but ignore it.
  if (p.toolChoice) systemText += forcedToolPromptNote(p.toolChoice.name);
  // 261221 (T759): OpenAI reasoning models (gpt-5*, o-series) 400 on
  // `max_tokens` and `stop`; they get max_completion_tokens with reasoning
  // headroom and a low reasoning_effort (bot/brain/llm/openaiReasoning.js).
  // Their stop sequences are applied on our side instead (call()).
  // 261222 (T776): so are xAI's: Grok's reasoning models 400 on `stop`
  // (providerRejectsStop in openaiReasoning.js).
  // 261226 (T815): `tok` also carries the least-thinking setting and the room
  // for hidden thinking on the other providers (bot/brain/llm/thinkingBudget.js).
  const body: Record<string, unknown> = {
    model,
    ...tok.fields,
    messages: anthropicToOpenAIMessages(p.messages, systemText),
  };
  const tools = anthropicToolsToOpenAITools(p.tools);
  if (tools) body.tools = tools;
  if (p.toolChoice) body.tool_choice = toolChoiceToOpenAI(p.toolChoice);
  if (p.stopSequences?.length && tok.allowsStop) body.stop = p.stopSequences;
  if (stream) body.stream = true;
  if (kind === 'deepseek') Object.assign(body, DEEPSEEK_EXTRA_BODY);
  return body;
}

interface SseState {
  text: string;
  toolBuf: Map<number, { id?: string; name?: string; args: string }>;
  finishReason: string | null;
  usage: unknown;
  /** A delta carried hidden thinking (never shown, never spoken). */
  thought?: boolean;
}

/**
 * Fold one parsed SSE chunk (already JSON) into the accumulator, returning the
 * text delta (if any) so the caller can forward it. Exported for tests.
 */
export function foldSseChunk(state: SseState, chunk: unknown): string | null {
  const c = chunk as {
    choices?: Array<{ delta?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string | null }>;
    usage?: unknown;
  };
  if (c?.usage) state.usage = c.usage;
  const choice = c?.choices?.[0];
  if (!choice) return null;
  if (choice.finish_reason) state.finishReason = choice.finish_reason;
  const delta = choice.delta;
  if (!delta) return null;
  if (hasReasoningText(delta)) state.thought = true;
  for (const tc of (delta.tool_calls as Array<Record<string, unknown>> | undefined) ?? []) {
    const index = typeof tc.index === 'number' ? tc.index : 0;
    const buf = state.toolBuf.get(index) ?? { args: '' };
    if (typeof tc.id === 'string' && tc.id) buf.id = tc.id;
    const fn = tc.function as { name?: string; arguments?: string } | undefined;
    // Names arrive whole in the first delta (arguments are the streamed part).
    if (fn?.name && !buf.name) buf.name = fn.name;
    if (typeof fn?.arguments === 'string') buf.args += fn.arguments;
    state.toolBuf.set(index, buf);
  }
  if (typeof delta.content === 'string' && delta.content) {
    state.text += delta.content;
    return delta.content;
  }
  return null;
}

const isJson = (s: string): boolean => {
  try { JSON.parse(s); return true; } catch { return false; }
};

/** Drain the buffered tool_call deltas into LlmToolUse[]. Exported for tests. */
export function drainSseToolCalls(state: SseState): LlmToolUse[] {
  const calls = [...state.toolBuf.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({
    id: v.id,
    type: 'function',
    function: { name: v.name ?? '', arguments: v.args },
  }));
  return openAIToolCallsToUses(calls);
}

export function createOpenAICompatProvider(opts: {
  kind: ProviderKind;
  apiKey: string;
  baseUrl: string;
  model: string;
  fetchImpl?: typeof fetch;
}): LlmProvider {
  const { kind, apiKey, baseUrl, model } = opts;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const key = thinkingKey(kind, baseUrl, model, apiKey);

  async function call(p: LlmCallParams): Promise<LlmResult> {
    await loadThinkingFacts({ kind, baseUrl, model, apiKey, fetchImpl, signal: p.signal });
    // 261226 (T815): an answer that came back empty at the token limit (all
    // of it hidden thinking) is asked for once more with more room.
    return callWithEmptyRetry(
      (prevRoom) => compatVariants({ kind, baseUrl, model, maxTokens: p.maxTokens, prevRoom, apiKey }),
      (variants) => attempt(p, variants),
      {
        signal: p.signal,
        retryEmpty: p.retryEmpty,
        onEmpty: (e) => reportEmptyAtLimit(kind, model, p.maxTokens, e),
      },
    );
  }

  async function attempt(p: LlmCallParams, variants: TokenVariant[]): Promise<{ res: LlmResult; room: number }> {
    const wantStream = typeof p.onTextDelta === 'function';
    const timeoutMs = effectiveTimeoutMs(kind, p.timeoutMs);

    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort();
    if (p.signal) {
      if (p.signal.aborted) controller.abort();
      else p.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const deadline = requestDeadline(controller, timeoutMs);
    const rearm = (): void => deadline.rearm();

    try {
      const sent = await sendVariants({
        key,
        kind,
        variants,
        send: (v) =>
          fetchImpl(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
            },
            body: JSON.stringify(buildRequestBody(kind, model, p, wantStream, v)),
            signal: controller.signal,
          }),
      });
      const resp = sent.resp as Response;
      const { room, allowsStop } = sent.variant;
      // A reasoning model (or any Grok model) got no `stop`: cut at the stop
      // sequence on our side, the same gate the ChatGPT-plan path uses, so a
      // fabricated "\nPlayer:" line is never shown or spoken.
      const clientStops = !allowsStop && !!p.stopSequences?.length;
      if (!resp.ok) {
        const text = sent.errText ?? (await resp.text().catch(() => ''));
        throw new Error(`${kind} API ${resp.status}: ${text.slice(0, 500)}`);
      }
      // A streamed read would skip every line of a login page and end empty.
      if (/^text\/html\b/i.test(resp.headers?.get?.('content-type') ?? '')) throw webPageError();

      let text: string;
      let toolUses: LlmToolUse[];
      let usage: LlmResult['usage'];
      let stopReason: string | null;
      let rawUsage: unknown;
      let thought = false;

      if (wantStream && resp.body) {
        const state: SseState = { text: '', toolBuf: new Map(), finishReason: null, usage: null };
        const reader = (resp.body as ReadableStream<Uint8Array>).getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let sawText = false;
        // The limit may carry room for thinking on top of the caller's
        // budget. Text past the budget is held back until the answer ends:
        // one that finished on its own is passed on whole, one that did not
        // is cut (visibleText). Tool calls and usage still follow, so keep
        // reading, but not for long.
        let passed = 0;
        let passedTokens = 0;
        let readOn: ReturnType<typeof setTimeout> | undefined;
        let overtime = false;
        const forward = async (d: string): Promise<void> => {
          passedTokens += estimateTokens(d);
          if (room > 0 && passedTokens > p.maxTokens) {
            if (!p.longThinking) readOn ??= setTimeout(() => {
              overtime = true;
              controller.abort();
            }, PAST_BUDGET_MS);
            return;
          }
          passed += d.length;
          await p.onTextDelta!(d);
        };
        const gate = clientStops
          ? createStreamGate({
              stops: p.stopSequences,
              maxChars: Infinity,
              forward,
              // Keep reading: tool_call deltas may still follow the text.
              onCut: () => {},
            })
          : null;
        for (;;) {
          let value: Uint8Array | undefined;
          try {
            const chunk = await reader.read();
            if (chunk.done) break;
            value = chunk.value;
          } catch (err) {
            clearTimeout(readOn);
            // A second try that drops while it is speaking ends there too:
            // what was said is the answer.
            overtime ||= variants[0].prevRoom !== undefined && passed > 0;
            if (overtime && !p.signal?.aborted) break;
            throw err;
          }
          buf += decoder.decode(value, { stream: true });
          // SSE events are newline-delimited `data: {...}` lines.
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let chunk: unknown;
            try { chunk = JSON.parse(payload); } catch { continue; }
            const delta = foldSseChunk(state, chunk);
            if (delta && !sawText) {
              sawText = true;
              p.onFirstToken?.();
            }
            if (delta) {
              if (gate) await gate.push(delta);
              else await forward(delta);
            }
          }
          // Any chunk extends the deadline (the keep-alives of a queued
          // request too), except while the model is only thinking: that has a
          // total time limit.
          if (!state.thought || sawText || state.toolBuf.size > 0 || p.longThinking) rearm();
        }
        if (gate) await gate.flush();
        clearTimeout(readOn);
        if (gate?.cut === 'stop') state.finishReason = 'stop';
        else if (overtime) state.finishReason = 'length';
        text = visibleText(gate ? gate.text : state.text, { stopReason: state.finishReason, maxTokens: p.maxTokens, room });
        if (text.length > passed) await p.onTextDelta!(text.slice(passed));
        // Cut off by us: a tool call that was still arriving is not one.
        if (overtime) for (const [i, t] of state.toolBuf) if (!isJson(t.args)) state.toolBuf.delete(i);
        toolUses = drainSseToolCalls(state);
        rawUsage = state.usage;
        thought = state.thought === true;
        usage = normalizeOpenAIUsage(state.usage);
        stopReason = normalizeOpenAIStopReason(state.finishReason);
      } else {
        const data = (await resp.json()) as {
          choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string | null }>;
          usage?: unknown;
        };
        const choice = data?.choices?.[0];
        const msg = choice?.message ?? {};
        text = typeof msg.content === 'string' ? msg.content : '';
        if (clientStops) text = applyStopSequences(text, p.stopSequences).text;
        toolUses = openAIToolCallsToUses(msg.tool_calls);
        rawUsage = data?.usage;
        thought = hasReasoningText(msg);
        usage = normalizeOpenAIUsage(data?.usage);
        stopReason = normalizeOpenAIStopReason(choice?.finish_reason);
        text = visibleText(text, { stopReason, maxTokens: p.maxTokens, room });
        // Non-streaming with a delta sink (should not happen here, but keep
        // the contract: the sink always sees the text).
        if (p.onTextDelta && text) await p.onTextDelta(text);
      }

      // Forced-tool fallback: the provider accepted tool_choice but answered
      // in prose anyway (or ignored the field). Parse the tool-shaped JSON
      // out of the text so the caller still gets its tool call.
      if (p.toolChoice && toolUses.length === 0 && text) {
        const input = parseToolJsonFallback(text);
        if (input) {
          toolUses = [{ id: `toolu_fallback_${Date.now()}`, name: p.toolChoice.name, input }];
          text = '';
        }
      }

      const trimmed = text.trim();
      const res: LlmResult = {
        content: synthesizeContent(trimmed, toolUses),
        toolUses,
        text: trimmed,
        usage,
        stopReason: toolUses.length > 0 && stopReason === null ? 'tool_use' : stopReason,
      };
      const spent = thinkingUsage(rawUsage);
      noteAnswer(key, { res, thought: thought || spent.reasoning > 0, total: spent.total, limit: p.maxTokens + room });
      return { res, room };
    } catch (err) {
      throw timeoutOr(err, deadline, p.signal, kind, timeoutMs);
    } finally {
      deadline.clear();
      if (p.signal) p.signal.removeEventListener('abort', onParentAbort);
    }
  }

  return {
    call,
    backend: 'local',
    kind,
    model,
    vision: modelVision(kind, model),
    streaming: true,
  };
}
