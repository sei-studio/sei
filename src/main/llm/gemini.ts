/**
 * Google Gemini adapter — v1beta generateContent REST, key in the query
 * string, non-streaming v1 (an onTextDelta sink gets the whole text once the
 * response lands; voice sentences arriving at hop end is the accepted
 * degradation). Schema sanitize + tool_result idToName reconstruction live in
 * messageMappers. Forced tool_choice maps to function_calling_config mode ANY.
 */
import type { ProviderKind } from '../../shared/llmCatalog';
import { modelVision } from '../../shared/llmCatalog';
import type { LlmCallParams, LlmProvider, LlmResult } from './types';
import { requestDeadline, timeoutOr } from './timeout';
import {
  callWithEmptyRetry,
  geminiVariants,
  isEmptyAtLimit,
  loadThinkingFacts,
  noteAnswer,
  sendVariants,
  thinkingKey,
  thinkingUsage,
} from '../../bot/brain/llm/thinkingBudget.js';
import { charCapFor } from './chatgptResponses';
import { reportEmptyAtLimit } from './emptyReply';
import {
  anthropicToGeminiContents,
  anthropicToolsToGeminiTools,
  flattenSystem,
  geminiPartsToResult,
  normalizeGeminiStopReason,
  normalizeGeminiUsage,
  parseToolJsonFallback,
  synthesizeContent,
} from './messageMappers';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_TIMEOUT_MS = 30_000;
const KIND: ProviderKind = 'gemini';

export function createGeminiProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): LlmProvider {
  const { apiKey, model } = opts;
  const baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;

  const key = thinkingKey(KIND, baseUrl, model);

  async function call(p: LlmCallParams): Promise<LlmResult> {
    // 261226 (T815): Gemini charges hidden thinking against maxOutputTokens
    // (3.x models think by default), so ask for the least thinking the model
    // takes, leave room for it, and ask once more when nothing came back.
    await loadThinkingFacts({ kind: KIND, baseUrl, model, apiKey, fetchImpl, signal: p.signal });
    const res = await callWithEmptyRetry((prevRoom) => attempt(p, prevRoom), {
      signal: p.signal,
      retryEmpty: p.retryEmpty,
      onEmpty: (e) => reportEmptyAtLimit(KIND, model, p.maxTokens, e),
    });
    if (p.onTextDelta && res.text) await p.onTextDelta(res.text);
    return res;
  }

  async function attempt(p: LlmCallParams, prevRoom: number | null): Promise<{ res: LlmResult; room: number }> {
    const systemText = flattenSystem(p.system);
    const body: Record<string, unknown> = { contents: anthropicToGeminiContents(p.messages) };
    if (systemText) body.systemInstruction = { parts: [{ text: systemText }] };
    const tools = anthropicToolsToGeminiTools(p.tools);
    if (tools) body.tools = tools;
    if (p.toolChoice) {
      body.tool_config = {
        function_calling_config: { mode: 'ANY', allowed_function_names: [p.toolChoice.name] },
      };
    }

    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort();
    if (p.signal) {
      if (p.signal.aborted) controller.abort();
      else p.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timeoutMs = p.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const deadline = requestDeadline(controller, timeoutMs);
    let sent: Awaited<ReturnType<typeof sendVariants>>;
    try {
      sent = await sendVariants({
        key,
        kind: KIND,
        variants: geminiVariants({ baseUrl, model, maxTokens: p.maxTokens, prevRoom }),
        // Gemini also answers 400 to a bad key; only a refusal that is about
        // thinking moves on to the next setting.
        mayFallBack: (t) => /think|budget|maxOutputTokens|max_output_tokens/i.test(t),
        send: (v) =>
          fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              ...body,
              generationConfig: {
                ...v.fields,
                ...(p.stopSequences?.length ? { stopSequences: p.stopSequences } : {}),
              },
            }),
            signal: controller.signal,
          }),
      });
    } catch (err) {
      throw timeoutOr(err, deadline, p.signal, 'gemini', timeoutMs);
    } finally {
      deadline.clear();
      if (p.signal) p.signal.removeEventListener('abort', onParentAbort);
    }
    const resp = sent.resp as Response;
    const { room } = sent.variant;
    if (!resp.ok) {
      const text = sent.errText ?? (await resp.text().catch(() => ''));
      throw new Error(`gemini API ${resp.status}: ${text.slice(0, 500)}`);
    }
    const data = (await resp.json()) as {
      candidates?: Array<{ finishReason?: string | null }>;
      usageMetadata?: unknown;
    };
    let { text, toolUses } = geminiPartsToResult(data);
    if (p.toolChoice && toolUses.length === 0 && text) {
      const input = parseToolJsonFallback(text);
      if (input) {
        toolUses = [{ id: `toolu_fallback_${Date.now()}`, name: p.toolChoice.name, input }];
        text = '';
      }
    }
    // A limit above the caller's budget is room for thinking, not for a
    // longer reply: keep the visible text at the budget.
    const over = room > 0 && text.length > charCapFor(p.maxTokens);
    if (over) text = text.slice(0, charCapFor(p.maxTokens));
    const trimmed = text.trim();
    const res: LlmResult = {
      content: synthesizeContent(trimmed, toolUses),
      toolUses,
      text: trimmed,
      usage: normalizeGeminiUsage(data?.usageMetadata),
      stopReason:
        toolUses.length > 0
          ? 'tool_use'
          : over
            ? 'max_tokens'
            : normalizeGeminiStopReason(data?.candidates?.[0]?.finishReason),
    };
    const spent = thinkingUsage(data?.usageMetadata);
    noteAnswer(key, {
      thought: spent.reasoning > 0,
      total: spent.total,
      limit: p.maxTokens + room,
      empty: isEmptyAtLimit(res),
    });
    return { res, room };
  }

  return {
    call,
    backend: 'local',
    kind: KIND,
    model,
    vision: modelVision(KIND, model),
    streaming: false,
  };
}
