/**
 * llm:list-models + llm:test backing (china-compat W1).
 *
 * listProviderModels: live model listing with the user's own key — Anthropic
 * GET /v1/models, the OpenAI-compat set GET {base}/models, Gemini ListModels,
 * Ollama GET /api/tags — merged with the catalog's modelVision verdicts
 * (Ollama: each model's own /api/show capabilities, heuristic as fallback).
 * 10s timeout; typed error strings, never a raw throw.
 *
 * testProvider: a 1-token "hi" completion through the layer itself, so what
 * the test exercises is exactly what every surface will run.
 */
import type Anthropic from '@anthropic-ai/sdk';
import {
  DEFAULT_MODELS,
  OPENAI_COMPAT_BASE_URLS,
  modelVision,
  type ProviderKind,
  type VisionVerdict,
} from '../../shared/llmCatalog';
import { hasApiKey, loadApiKey } from '../apiKeyStore';
import { loadConfig } from '../configStore';
import { buildLocalProviderFor, resolveLocalModel } from './index';
import { isProviderRegionRefusal } from '../../bot/brain/llm/regionRefusal.js';
import { PROVIDER_REGION_TOKEN } from '../../shared/providerRegion';
import { byokQuotaVerdict } from '../../bot/brain/llm/quotaRefusal.js';
import { BYOK_QUOTA_TOKEN } from '../../shared/byokQuota';
import { isRetiredModel } from '../../bot/brain/llm/modelRetirement.js';
import { MODEL_NOT_FOUND_CODE } from '../../bot/brain/llm/modelRefusal.js';
import { MODEL_NOT_FOUND_TOKEN, MODEL_REFUSED_TOKEN } from '../../shared/modelUnavailable';
import { refusesEveryRequest } from '../../bot/brain/llm/openaiRoute.js';
import { isKeyRefusedError } from '../../bot/brain/llm/keyRefusal.js';
import { surfaceErrorClass } from '../surfaceErrorClass';
import { isWebPageAnswer, webPageError } from './webPage';
import type { LlmCallParams } from './types';
import { ollamaModelVision } from './ollamaCapabilities';
import { applyPickedModelRules } from '../../bot/brain/llm/pickedAnthropicModel.js';

const LIST_TIMEOUT_MS = 10_000;

export interface ListedModel {
  id: string;
  vision: VisionVerdict;
  /** Display name, when the provider gives one (ChatGPT plan). */
  label?: string;
}
export interface ListModelsResult {
  models: ListedModel[];
  error?: string;
}
export type TestResult =
  | { ok: true; latencyMs: number }
  /** `page`: a web page answered, not the provider's API. */
  | { ok: false; error: string; page?: true };

export function typedError(err: unknown): string {
  const e = err as { name?: string; message?: string; code?: unknown };
  const msg = String(e?.message ?? err ?? '');
  // 261017 (issue #46): ChatGPT-plan codes ride through as their own tokens
  // ('chatgpt_usage_limit', 'chatgpt_signed_out', ...).
  // 261103 (T303): a provider that refuses the caller's region. Checked
  // before the status, because Anthropic's answer is a 403 that would
  // otherwise read as a rejected key.
  if (isProviderRegionRefusal(err)) return PROVIDER_REGION_TOKEN;
  if (typeof e?.code === 'string' && e.code.startsWith('CHATGPT_')) return e.code.toLowerCase();
  // 261220 (T727): the key works but is out of quota / credits / billing.
  // Only local keys are tested here, never the Sei cloud.
  // A `soft` answer (Gemini's per-minute limit) is a rate limit (T823).
  const quota = byokQuotaVerdict(err);
  if (quota) return quota === 'soft' ? 'http_429' : BYOK_QUOTA_TOKEN;
  // 261221 (T759): the key works, the picked model is missing or retired
  // (tagged by the BYOK wrapper in ./index.ts).
  if (e?.code === MODEL_NOT_FOUND_CODE) return MODEL_NOT_FOUND_TOKEN;
  if (e?.name === 'AbortError' || /abort/i.test(msg)) return 'timeout';
  // T823: a bad key can come back as a 400 (Gemini, xAI), and the SDK's
  // "Connection error." / "Request timed out." carry no status at all.
  if (isKeyRefusedError(err)) return 'unauthorized';
  if (isWebPageAnswer(err)) return 'network';
  const cls = surfaceErrorClass(err);
  if (cls === 'timeout') return 'timeout';
  if (cls === 'network' || cls === 'connection_refused' || cls === 'tls') return 'network';
  // A 403 that is not about the key (a model it may not use, a firewall)
  // stays 'http_403': the key can still work.
  const status = /\b(\d{3})\b/.exec(msg)?.[1];
  if (status) return `http_${status}`;
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(msg)) return 'network';
  return 'unknown';
}

async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
  try {
    const resp = await fetch(url, { headers, signal: controller.signal });
    if (!resp.ok) {
      // The body rides along (bounded) so typedError can tell a region
      // refusal from a rejected key (261103).
      const body = await resp.text().then((t) => t.slice(0, 300), () => '');
      throw Object.assign(new Error(`list ${resp.status}${body ? `: ${body}` : ''}`), { status: resp.status });
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function providerBaseUrl(provider: ProviderKind): Promise<string | undefined> {
  try {
    const cfg = await loadConfig();
    const entry = (cfg.provider_config as Record<string, unknown> | undefined)?.[provider];
    const override =
      entry && typeof entry === 'object' && typeof (entry as { base_url?: unknown }).base_url === 'string'
        ? ((entry as { base_url: string }).base_url.trim() || undefined)
        : undefined;
    return override ?? OPENAI_COMPAT_BASE_URLS[provider];
  } catch {
    return OPENAI_COMPAT_BASE_URLS[provider];
  }
}

/** The key to ask with: one the player just typed, else the saved one. */
async function keyFor(provider: ProviderKind, typedKey?: string): Promise<string | null> {
  if (typedKey) return typedKey;
  return (await hasApiKey(provider)) ? await loadApiKey(provider) : null;
}

export async function listProviderModels(provider: ProviderKind, typedKey?: string): Promise<ListModelsResult> {
  try {
    let ids: string[] = [];
    if (provider === 'chatgpt') {
      // 261017 (issue #46): the signed-in account's own catalog
      // (GET /v1/models with the plan token), server order, labelled.
      const { chatgptSession } = await import('../chatgptPlan');
      const catalog = await chatgptSession().listModels({ force: true });
      return {
        models: catalog.map((m) => ({ id: m.slug, label: m.display_name, vision: m.accepts_images === null ? 'unknown' : m.accepts_images ? 'yes' : 'no' })),
      };
    }
    if (provider === 'ollama') {
      const base = (await providerBaseUrl(provider)) ?? 'http://localhost:11434';
      const data = (await fetchJson(`${base}/api/tags`, {})) as { models?: Array<{ name?: string }> };
      ids = (data?.models ?? []).map((m) => m?.name ?? '').filter(Boolean);
      // Per-model verdicts from Ollama itself (/api/show capabilities), name
      // heuristic only where it cannot answer. All local, in parallel.
      const models = await Promise.all(ids.map(async (id) => ({ id, vision: await ollamaModelVision(base, id) })));
      return { models };
    } else if (provider === 'gemini') {
      const key = await keyFor(provider, typedKey);
      if (!key) return { models: [], error: 'no_api_key' };
      const data = (await fetchJson(
        `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`,
        {},
      )) as { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> };
      ids = (data?.models ?? [])
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => (m?.name ?? '').replace(/^models\//, ''))
        // 261221 (T759): Google still LISTS ids it no longer serves to new
        // users (gemini-2.5-flash, -flash-lite, -pro answer 404); hide them.
        // -flash-lite still runs for a player who has it saved (T898).
        .filter((id) => Boolean(id) && id !== 'gemini-2.5-flash-lite' && !isRetiredModel('gemini', id));
    } else if (provider === 'anthropic') {
      const key = await keyFor(provider, typedKey);
      if (!key) return { models: [], error: 'no_api_key' };
      const data = (await fetchJson('https://api.anthropic.com/v1/models?limit=100', {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      })) as { data?: Array<{ id?: string }> };
      ids = (data?.data ?? []).map((m) => m?.id ?? '').filter(Boolean);
    } else {
      // The OpenAI-compatible family.
      const key = await keyFor(provider, typedKey);
      if (!key) return { models: [], error: 'no_api_key' };
      const base = await providerBaseUrl(provider);
      if (!base) return { models: [], error: 'unknown' };
      const data = (await fetchJson(`${base}/models`, { authorization: `Bearer ${key}` })) as {
        data?: Array<{ id?: string }>;
      };
      // 261231 (T898): a retired id would only run as its replacement.
      ids = (data?.data ?? []).map((m) => m?.id ?? '').filter((id) => Boolean(id) && !isRetiredModel(provider, id, { baseURL: base }));
    }
    return { models: ids.map((id) => ({ id, vision: modelVision(provider, id) })) };
  } catch (err) {
    return { models: [], error: typedError(err) };
  }
}

/**
 * The Settings "Test" request. The ChatGPT plan route has no
 * max_output_tokens, so its probe asks for one word and is capped on our
 * side (chatgptResponses.ts cuts the stream at about maxTokens * 4 chars):
 * a test never spends real plan usage on a long greeting.
 */
export function testCallParams(provider: ProviderKind): LlmCallParams {
  if (provider === 'chatgpt') {
    return {
      system: 'Reply with the single word OK.',
      maxTokens: 4,
      messages: [{ role: 'user', content: 'ping' }],
      timeoutMs: LIST_TIMEOUT_MS,
    };
  }
  return { maxTokens: 1, messages: [{ role: 'user', content: 'hi' }], timeoutMs: LIST_TIMEOUT_MS };
}

export async function testProvider(provider: ProviderKind, model: string, typedKey?: string): Promise<TestResult> {
  try {
    if (provider === 'anthropic') {
      // Direct 1-token probe with the BYOK key (maxRetries 0 so a bad key
      // answers fast). The chat path proper still rides buildChatSdk.
      const apiKey = await keyFor(provider, typedKey);
      if (!apiKey) return { ok: false, error: 'no_api_key' };
      const { default: AnthropicSdk } = await import('@anthropic-ai/sdk');
      const client = new AnthropicSdk({ apiKey, maxRetries: 0 });
      const t0 = Date.now();
      // Same request rules as the chat, so the 1-token probe tests what the
      // app will actually send (room: false keeps it at one token).
      const body = applyPickedModelRules(
        {
          model: model || DEFAULT_MODELS.anthropic,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        },
        { room: false },
      ) as unknown as Anthropic.MessageCreateParamsNonStreaming;
      const res: unknown = await client.messages.create(body, { timeout: LIST_TIMEOUT_MS });
      // The SDK hands a non-JSON 200 back as its text.
      if (typeof res === 'string') throw webPageError();
      return { ok: true, latencyMs: Date.now() - t0 };
    }
    const cfg = await loadConfig();
    const p = await buildLocalProviderFor(provider, model || resolveLocalModel(cfg, provider), typedKey);
    const t0 = Date.now();
    await p.call(testCallParams(provider));
    return { ok: true, latencyMs: Date.now() - t0 };
  } catch (err) {
    const msg = String((err as Error)?.message ?? err ?? '');
    if (msg.includes('LOCAL_NO_API_KEY')) return { ok: false, error: 'no_api_key' };
    if (provider === 'openai' && refusesEveryRequest(err)) return { ok: false, error: MODEL_REFUSED_TOKEN };
    return { ok: false, error: typedError(err), ...(isWebPageAnswer(err) ? { page: true as const } : {}) };
  }
}
