/**
 * Moving to API key (T822): the switch waits until something can answer.
 *
 * "Switch to API key" used to put the app on the local backend at once, key
 * or no key. A player who then left without adding one had companions that
 * could not answer anywhere, and their free Sei playtime never came back to
 * them, because they were no longer on Sei. Now a player with a working setup
 * to lose (signed in to Sei, or on the ChatGPT plan) keeps it until the
 * chosen provider has a key that can answer (T823: not refused, not out of
 * credit, and the provider was reached), or needs none.
 *
 * And the way back for people already there: backToSei(), one tap where the
 * failure is shown.
 */
import type { OwnKeyVerdict } from '@shared/ipc';
import type { ProviderKind } from '@shared/llmCatalog';
import { sei } from './ipcClient';
import { useCreditsStore } from './stores/useCreditsStore';

/** Ollama runs on the player's computer: the one API key provider with no key. */
export function isKeylessProvider(provider: string): boolean {
  return provider === 'ollama';
}

/**
 * The provider the saved key belongs to, or null when none is saved. A key
 * saved by an older version has no owner on record: it is taken for the
 * stored provider's, except on the ChatGPT plan, where it is some earlier
 * vendor's.
 */
export async function savedKeyProvider(provider: string | null | undefined): Promise<ProviderKind | null> {
  try {
    const owner = await sei.apiKeyProvider();
    if (owner) return owner as ProviderKind;
    const p = provider ?? 'anthropic';
    return p !== 'chatgpt' && (await sei.hasApiKey()) ? (p as ProviderKind) : null;
  } catch {
    return null;
  }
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
 * Ask the provider whether a key can answer (main/llm/checkKey.ts): one just
 * typed, which is not saved for it, else the saved one. A check that cannot
 * run says nothing about the key.
 */
export async function checkOwnKey(provider: ProviderKind, typedKey?: string): Promise<OwnKeyVerdict> {
  return sei.llmCheckKey(provider, typedKey || undefined).catch(() => 'ok' as const);
}

/** The check can be wrong about these (a free model, a slow provider, a firewall), or another model answers, so the player may go on anyway. */
export function mayGoAnyway(verdict: OwnKeyVerdict): boolean {
  return verdict === 'no_credit' || verdict === 'unreachable' || verdict === 'maybe_rejected' || verdict === 'model_refused';
}

/** Where an own-key failure offered the way back. */
export type BackToSeiSurface = 'chat' | 'game';

/** One tap back to Sei from an own-key failure. False when the switch failed. */
export async function backToSei(surface: BackToSeiSurface, reason: string): Promise<boolean> {
  let ok = false;
  try {
    ok = (await sei.proxyConfigure('cloud-proxy')).ok;
    if (ok) await useCreditsStore.getState().refresh();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[backToSei] switch failed', err);
  }
  sei.track('no_key_back_to_sei', { surface, reason, result: ok ? 'ok' : 'failed' });
  return ok;
}
