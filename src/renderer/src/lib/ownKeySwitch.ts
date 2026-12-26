/**
 * Moving to My keys (T822): the switch waits until something can answer.
 *
 * "Switch to my keys" used to put the app on the local backend at once, key
 * or no key. A player who then left without adding one had companions that
 * could not answer anywhere, and their free Sei playtime never came back to
 * them, because they were no longer on Sei. Now a player with a working setup
 * to lose (signed in to Sei, or on the ChatGPT plan) keeps it until the
 * chosen provider has a key it does not refuse, or needs none.
 *
 * And the way back for people already there: backToSei(), one tap where the
 * no-key failure is shown.
 */
import { DEFAULT_MODELS, type ProviderKind } from '@shared/llmCatalog';
import { keyProbeTransport, keyProbeVerdict, type KeyProbeVerdict } from '../onboard/localSetup';
import { sei } from './ipcClient';
import { useCreditsStore } from './stores/useCreditsStore';

/** Ollama runs on the player's computer: the one My keys provider with no key. */
export function isKeylessProvider(provider: string): boolean {
  return provider === 'ollama';
}

/**
 * Whether My keys could answer right now. The single key slot does not say
 * whose key it holds, so with the ChatGPT plan as the stored provider a saved
 * key belongs to some earlier vendor and does not count.
 */
export function ownKeyReady(provider: string | null | undefined, hasKey: boolean): boolean {
  const p = provider ?? 'anthropic';
  if (p === 'chatgpt') return false;
  return isKeylessProvider(p) || hasKey;
}

/**
 * Whether the key has to come before the switch: only when there is a brain
 * to lose. Signed out and not on the ChatGPT plan, nothing else can answer,
 * so the switch stays immediate.
 */
export function keyComesFirst(signedIn: boolean, provider: string | null | undefined): boolean {
  return signedIn || provider === 'chatgpt';
}

/**
 * Ask the provider about the saved key: the onboarding key step's check (a
 * free model list, or one token on OpenRouter, whose list is public).
 * 'unreachable' is not a refusal: it says nothing about the key.
 */
export async function probeOwnKey(provider: ProviderKind): Promise<KeyProbeVerdict> {
  try {
    if (keyProbeTransport(provider) === 'test') {
      const r = await sei.llmTest(provider, DEFAULT_MODELS[provider] ?? '');
      return keyProbeVerdict(provider, r.ok ? null : r.error);
    }
    const r = await sei.llmListModels(provider);
    return keyProbeVerdict(provider, r.error ?? null);
  } catch {
    return 'unreachable';
  }
}

/** Where a no-key failure offered the way back. */
export type BackToSeiSurface = 'chat' | 'game';

/** One tap back to Sei from a no-key failure. False when the switch failed. */
export async function backToSei(surface: BackToSeiSurface): Promise<boolean> {
  let ok = false;
  try {
    ok = (await sei.proxyConfigure('cloud-proxy')).ok;
    if (ok) await useCreditsStore.getState().refresh();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[backToSei] switch failed', err);
  }
  sei.track('no_key_back_to_sei', { surface, result: ok ? 'ok' : 'failed' });
  return ok;
}
