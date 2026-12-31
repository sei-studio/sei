/**
 * Can this key answer? (T823) Asked before a player leaves Sei for it, and
 * before a saved key is replaced. A typed key is checked without being saved.
 *
 * Two requests at once: the free model list, and the one-token chat every
 * surface would send (the only one that shows an empty account). The chat's
 * answer decides, but it asks the picked model, and a key can work without
 * that one: a list this key can read clears a refusal.
 *
 * Only a definite answer about the key, or none from the provider, holds the
 * player back. Everything else (a provider error, a rate limit, a list this
 * key may not read, a model it does not have) lets them switch: a working key
 * must never be stopped by its check. One more stops them: OpenAI refusing
 * every way we can ask the picked model (an organisation it has not verified),
 * where the key works but no message would be answered. Where it could still be wrong the
 * renderer offers "Switch anyway" (ownKeySwitch.ts mayGoAnyway).
 */
import { DEFAULT_MODELS, type ProviderKind } from '../../shared/llmCatalog';
import type { OwnKeyVerdict } from '../../shared/ipc';
import { BYOK_QUOTA_TOKEN } from '../../shared/byokQuota';
import { MODEL_REFUSED_TOKEN } from '../../shared/modelUnavailable';
import { PROVIDER_REGION_TOKEN } from '../../shared/providerRegion';
import { loadConfig } from '../configStore';
import { resolveLocalModel } from './index';
import { listProviderModels, testProvider } from './listModels';

/** Verdict from the two requests' error tokens (listModels.ts typedError; null = it worked). */
export function ownKeyVerdict(provider: ProviderKind, chat: string | null, list: string | null): OwnKeyVerdict {
  if (chat === null) return 'ok';
  if (chat === BYOK_QUOTA_TOKEN) return 'no_credit';
  if (chat === PROVIDER_REGION_TOKEN) return 'region';
  if (chat === 'no_api_key') return 'rejected';
  if (chat === MODEL_REFUSED_TOKEN) return 'model_refused';
  if (!needsList(chat)) return 'ok';
  // OpenRouter lists for anyone, so its list is no proof; elsewhere a list
  // means the key works, and the model is slow or not theirs.
  if (list === null && provider !== 'openrouter') return 'ok';
  if (chat === 'unauthorized') return 'rejected';
  if (chat === UNAUTHORIZED_PAGE) return 'maybe_rejected';
  if (chat === 'http_403') return list === null || !NO_ANSWER.has(list) ? 'ok' : 'unreachable';
  return list === null || NO_ANSWER.has(list) || list === 'unauthorized' ? 'unreachable' : 'ok';
}

/** A 401 that came as a web page: Perplexity's own refusal, or a firewall. */
const UNAUTHORIZED_PAGE = 'unauthorized_page';
/** List tokens that leave the provider silent (both requests 403: blocked before the key counts). */
const NO_ANSWER = new Set(['timeout', 'network', 'http_403']);
const needsList = (chat: string | null): boolean =>
  chat === 'timeout' || chat === 'network' || chat === 'unauthorized' || chat === UNAUTHORIZED_PAGE || chat === 'http_403';

export async function checkOwnKey(provider: ProviderKind, typedKey?: string): Promise<OwnKeyVerdict> {
  const cfg = await loadConfig().catch(() => null);
  const model = cfg ? resolveLocalModel(cfg, provider) : (DEFAULT_MODELS[provider] ?? '');
  const chat = testProvider(provider, model, typedKey).then((r) =>
    r.ok ? null : r.page && r.error === 'unauthorized' ? UNAUTHORIZED_PAGE : r.error,
  );
  const list = listProviderModels(provider, typedKey).then((r) => r.error ?? null);
  const first = await chat;
  return ownKeyVerdict(provider, first, needsList(first) ? await list : null);
}
