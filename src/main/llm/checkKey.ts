/**
 * Can this key answer? (T823) Asked before a player leaves Sei for it, and
 * before a saved key is replaced. A typed key is checked without being saved.
 *
 * Two requests at once: the free model list, and the one-token chat every
 * surface would send (the only one that shows an empty account). The chat's
 * answer decides; the list only helps when the chat gave none.
 *
 * Only a definite answer about the key, or no connection at all, holds the
 * player back. Everything else (a provider error, a rate limit, a list this
 * key may not read, a model it does not have) lets them switch: a working key
 * must never be stopped by its check.
 */
import { DEFAULT_MODELS, type ProviderKind } from '../../shared/llmCatalog';
import type { OwnKeyVerdict } from '../../shared/ipc';
import { BYOK_QUOTA_TOKEN } from '../../shared/byokQuota';
import { PROVIDER_REGION_TOKEN } from '../../shared/providerRegion';
import { loadConfig } from '../configStore';
import { resolveLocalModel } from './index';
import { listProviderModels, testProvider } from './listModels';

/** Verdict from the two requests' error tokens (listModels.ts typedError; null = it worked). */
export function ownKeyVerdict(provider: ProviderKind, chat: string | null, list: string | null): OwnKeyVerdict {
  if (chat === null) return 'ok';
  if (chat === BYOK_QUOTA_TOKEN) return 'no_credit';
  if (chat === PROVIDER_REGION_TOKEN) return 'region';
  if (chat === 'unauthorized' || chat === 'no_api_key') return 'rejected';
  if (chat !== 'timeout' && chat !== 'network') return 'ok';
  // The chat got no answer. OpenRouter lists for anyone, so its list is no
  // proof; elsewhere a list means the key works and the model is slow.
  if (list === null) return provider === 'openrouter' ? 'unreachable' : 'ok';
  return list === 'timeout' || list === 'network' || list === 'unauthorized' ? 'unreachable' : 'ok';
}

export async function checkOwnKey(provider: ProviderKind, typedKey?: string): Promise<OwnKeyVerdict> {
  const cfg = await loadConfig().catch(() => null);
  const model = cfg ? resolveLocalModel(cfg, provider) : (DEFAULT_MODELS[provider] ?? '');
  const chat = testProvider(provider, model, typedKey).then((r) => (r.ok ? null : r.soft ? 'rate_limited' : r.error));
  const list = listProviderModels(provider, typedKey).then((r) => r.error ?? null);
  const first = await chat;
  // The list is only read when the chat gave no answer.
  return ownKeyVerdict(provider, first, first === 'timeout' || first === 'network' ? await list : null);
}
