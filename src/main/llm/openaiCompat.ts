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
 *   - OpenAI's models from gpt-5.4 on go to /v1/responses
 *     (bot/brain/llm/openaiRoute.js), read by runResponses in
 *     chatgptResponses.ts. The one request that is sent again is one OpenAI
 *     refused for its reasoning effort, changed.
 *   - Room for hidden thinking, and one more try for an answer that was empty
 *     at the token limit (bot/brain/llm/thinkingRoom.js).
 *
 * Timeout semantics: the timer is armed at max(caller timeout, per-provider
 * floor) and RE-ARMED on every received chunk while streaming, so it acts as
 * a first-token/idle timeout rather than cutting off a healthy long stream.
 */
import type { ProviderKind } from '../../shared/llmCatalog';
import { DEEPSEEK_EXTRA_BODY, FIRST_TOKEN_TIMEOUT_FLOOR_MS, modelVision } from '../../shared/llmCatalog';
import type { LlmCallParams, LlmProvider, LlmResult, LlmToolUse } from './types';
import { webPageError } from './webPage';
import { requestDeadline, timeoutOr } from './timeout';
import { openaiTokenFields } from '../../bot/brain/llm/openaiReasoning.js';
import { alongOpenAIRoute, ownKeyHttpError, type OpenAIRoute } from '../../bot/brain/llm/openaiRoute.js';
import { buildOwnKeyResponsesBody, ownKeyResponsesUsage, streamOwnKeyResponses } from '../../bot/brain/llm/openaiResponses.js';
import { callWithRoom, type RoomPlan } from '../../bot/brain/llm/thinkingRoom.js';
import { applyStopSequences, charCapFor, createStreamGate, runResponses } from './chatgptResponses';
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
/** How long an answer with thinking room is read after its text reached the caller's limit. */
const PAST_LIMIT_MS = 3_000;

/** Effective wall/idle timeout for one request. Exported for tests. */
export function effectiveTimeoutMs(kind: ProviderKind, requested: number | undefined): number {
  return Math.max(requested ?? DEFAULT_TIMEOUT_MS, FIRST_TOKEN_TIMEOUT_FLOOR_MS[kind] ?? 0);
}

/** Request body for one call. Exported for tests (deepseek extra body, stop mapping). */
export function buildRequestBody(
  kind: ProviderKind,
  model: string,
  p: LlmCallParams,
  stream: boolean,
  effort?: string | null,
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
  const tok = openaiTokenFields(kind, model, p.maxTokens, effort);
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
  refused?: boolean;
  /** A delta carried hidden thinking. */
  thought?: boolean;
}

/**
 * Fold one parsed SSE chunk (already JSON) into the accumulator, returning the
 * text delta (if any) so the caller can forward it. Exported for tests.
 */
export function foldSseChunk(state: SseState, chunk: unknown): string | null {
  const c = chunk as {
    choices?: Array<{ delta?: { content?: unknown; tool_calls?: unknown; refusal?: unknown }; finish_reason?: string | null }>;
    usage?: unknown;
  };
  if (c?.usage) state.usage = c.usage;
  const choice = c?.choices?.[0];
  if (!choice) return null;
  if (choice.finish_reason) state.finishReason = choice.finish_reason;
  const delta = choice.delta;
  if (!delta) return null;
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
  const d = delta as { reasoning?: unknown; reasoning_content?: unknown };
  if (d.reasoning || d.reasoning_content) state.thought = true;
  if (delta.refusal) state.refused = true; // its own field; finish_reason still says 'stop'
  if (typeof delta.content === 'string' && delta.content) {
    state.text += delta.content;
    return delta.content;
  }
  return null;
}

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

  function call(p: LlmCallParams): Promise<LlmResult> {
    let shown = false;
    const sink = p.onTextDelta;
    const q: LlmCallParams = sink ? { ...p, onTextDelta: (d) => { shown ||= !!d.trim(); return sink(d); } } : p;
    return callWithRoom(
      { kind, baseUrl, model, maxTokens: p.maxTokens, timeoutMs: effectiveTimeoutMs(kind, p.timeoutMs), fetchImpl, signal: p.signal, shown: () => shown },
      (plan, timeoutMs) =>
        alongOpenAIRoute(kind, baseUrl, model, (route) =>
          route.api === 'responses' ? callResponses(q, route, plan, timeoutMs) : callChat(q, route, plan, timeoutMs),
        ),
    );
  }

  async function callResponses(p: LlmCallParams, { effort, noStream }: OpenAIRoute, { room }: RoomPlan, timeoutMs: number): Promise<LlmResult> {
    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort();
    if (p.signal?.aborted) controller.abort();
    else p.signal?.addEventListener('abort', onParentAbort, { once: true });
    const deadline = requestDeadline(controller, timeoutMs);
    try {
      return await runResponses(p, controller.signal, {
        stream: (sinks) =>
          streamOwnKeyResponses(baseUrl, apiKey, {
            ...sinks,
            fetchImpl,
            body: buildOwnKeyResponsesBody({ ...p, maxTokens: p.maxTokens + room, model, effort, noStream }),
            onChunk: () => deadline.rearm(),
            onResponse: (resp: Response) => {
              if (/^text\/html\b/i.test(resp.headers?.get?.('content-type') ?? '')) throw webPageError();
            },
          }),
        usage: ownKeyResponsesUsage,
        // Keep reading after a cut: tool calls and the usage come last.
        readOn: true,
      });
    } catch (err) {
      throw timeoutOr(err, deadline, p.signal, kind, timeoutMs);
    } finally {
      deadline.clear();
      p.signal?.removeEventListener('abort', onParentAbort);
    }
  }

  async function callChat(p: LlmCallParams, { effort, noStream }: OpenAIRoute, { room, fields }: RoomPlan, timeoutMs: number): Promise<LlmResult> {
    const wantStream = typeof p.onTextDelta === 'function' && !noStream;
    const body = { ...buildRequestBody(kind, model, { ...p, maxTokens: p.maxTokens + room }, wantStream, effort), ...fields };
    // A reasoning model (or any Grok model) got no `stop`, and a model we send
    // an effort to a budget above maxTokens (its reasoning headroom): cut
    // the visible text on our side, the same gate
    // the ChatGPT-plan path uses, so a fabricated "\nPlayer:" line is never
    // shown or spoken and a voice line stays near its budget.
    const clientStops = !('stop' in body) && !!p.stopSequences?.length;
    const clientCap = 'max_completion_tokens' in body || 'reasoning_effort' in body || room > 0 ? charCapFor(p.maxTokens) : Infinity;

    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort();
    if (p.signal) {
      if (p.signal.aborted) controller.abort();
      else p.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const deadline = requestDeadline(controller, timeoutMs);
    const rearm = (): void => deadline.rearm();

    try {
      const resp = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw ownKeyHttpError(kind, resp.status, text);
      }
      // A streamed read would skip every line of a login page and end empty.
      if (/^text\/html\b/i.test(resp.headers?.get?.('content-type') ?? '')) throw webPageError();

      let text: string;
      let toolUses: LlmToolUse[];
      let usage: LlmResult['usage'];
      let stopReason: string | null;

      if (wantStream && resp.body) {
        const state: SseState = { text: '', toolBuf: new Map(), finishReason: null, usage: null };
        const reader = (resp.body as ReadableStream<Uint8Array>).getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let sawText = false;
        const gate =
          clientStops || clientCap !== Infinity
            ? createStreamGate({
                stops: clientStops ? p.stopSequences : undefined,
                maxChars: clientCap,
                forward: (d) => p.onTextDelta!(d),
                // Keep reading: tool_call deltas may still follow the text.
                onCut: () => {},
              })
            : null;
        let pastLimitAt = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // With room, thinking alone does not extend the time limit.
          if (!room || !state.thought || sawText || state.toolBuf.size > 0) rearm();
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
              else await p.onTextDelta!(delta);
            }
          }
          // The usage comes last, but a run-away answer is not waited for. A
          // tool call past the limit would not have arrived without the room.
          if (room && gate?.cut === 'length' && Date.now() - (pastLimitAt ||= Date.now()) > PAST_LIMIT_MS) {
            state.toolBuf.clear();
            await reader.cancel().catch(() => {});
            break;
          }
        }
        if (gate) await gate.flush();
        text = gate ? gate.text : state.text;
        if (gate?.cut === 'stop') state.finishReason = 'stop';
        else if (gate?.cut === 'length') state.finishReason = 'length';
        toolUses = drainSseToolCalls(state);
        usage = normalizeOpenAIUsage(state.usage);
        stopReason = state.refused ? 'refusal' : normalizeOpenAIStopReason(state.finishReason);
      } else {
        const data = (await resp.json()) as {
          choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown; refusal?: unknown }; finish_reason?: string | null }>;
          usage?: unknown;
        };
        const choice = data?.choices?.[0];
        const msg = choice?.message ?? {};
        text = typeof msg.content === 'string' ? msg.content : '';
        if (clientStops) text = applyStopSequences(text, p.stopSequences).text;
        toolUses = openAIToolCallsToUses(msg.tool_calls);
        usage = normalizeOpenAIUsage(data?.usage);
        // A refusal has its own field and finish_reason 'stop'.
        stopReason = msg.refusal ? 'refusal' : normalizeOpenAIStopReason(choice?.finish_reason);
        if (room && text.length > clientCap) {
          text = text.slice(0, clientCap);
          stopReason = 'max_tokens';
        }
        // A delta sink still sees the text when the route may not stream.
        if (p.onTextDelta && text) {
          p.onFirstToken?.();
          await p.onTextDelta(text);
        }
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
      return {
        content: synthesizeContent(trimmed, toolUses),
        toolUses,
        text: trimmed,
        usage,
        stopReason: toolUses.length > 0 && stopReason === null ? 'tool_use' : stopReason,
      };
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
