/**
 * Main side of a failed first greeting (T862): name the source and class for
 * the renderer (shared/greetingFailure.ts) and count it.
 */
import { getAiBackendKind } from '../apiKeyStore';
import { loadConfig } from '../configStore';
import { surfaceErrorClass } from '../surfaceErrorClass';
import { tagGreetingFailure, type GreetingSource } from '../../shared/greetingFailure';
import type { LlmResult } from '../llm/types';
import { emptyAnswerClass } from '../llm/emptyAnswer';
import { classifyUsageLimit } from './usageLimit';

/** An answer with nothing in it: no line of hers, so no greeting. */
export class EmptyGreetingError extends Error {
  readonly errorClass: string;
  constructor(res: Pick<LlmResult, 'content' | 'stopReason'>) {
    super('the greeting came back empty');
    this.errorClass = emptyAnswerClass(res, true) ?? 'empty_reply';
  }
}

async function currentSource(): Promise<GreetingSource> {
  try {
    if ((await getAiBackendKind()) === 'cloud-proxy') return 'cloud';
    const { provider } = await loadConfig();
    return provider === 'chatgpt' || provider === 'ollama' ? provider : 'byok';
  } catch {
    return 'byok';
  }
}

/** Counted once per companion, source and class in an app run: opening the chat again asks again. */
const counted = new Set<string>();

/** The error for the renderer. Never for a superseded or aborted greeting. */
export async function greetingFailed(err: unknown, characterId: string): Promise<Error> {
  const source = await currentSource();
  const cls = err instanceof EmptyGreetingError ? err.errorClass : surfaceErrorClass(err);
  const key = `${characterId}:${source}:${cls}`;
  if (!counted.has(key)) {
    counted.add(key);
    // The source is on every event (ai_provider, llm_provider), like the model id.
    void import('../analytics').then((a) => a.captureSurfaceError('chat', cls, characterId, { turn: 'greeting' })).catch(() => {});
  }
  console.warn(`[sei/chat] first greeting failed char=${characterId.slice(0, 8)} source=${source} class=${cls}`);
  // Out of playtime: the line says it. No popup, the player only opened a chat.
  const spent = source === 'cloud' && classifyUsageLimit(err) === 'depleted';
  return tagGreetingFailure(spent ? new Error('CLOUD_CREDITS_DEPLETED', { cause: err }) : err, source, cls);
}
