/**
 * Main side of a failed first greeting (T862): name the source and class for
 * the renderer (shared/greetingFailure.ts) and count it.
 */
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { getAiBackendKind } from '../apiKeyStore';
import { loadConfig } from '../configStore';
import { paths } from '../paths';
import { surfaceErrorClass } from '../surfaceErrorClass';
import { greetingFailReason, tagGreetingFailure, type GreetingSource } from '../../shared/greetingFailure';
import type { ChatMessage } from '../../shared/ipc';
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

/**
 * She still owes her first greeting: it failed, and the chat is empty. Kept
 * with her memory (a reset removes it), because a call only dialled in between
 * stamps last_chatted, and that would read as "met before", also after a restart.
 */
const owedFile = (characterId: string): string => path.join(paths.memoryDir(characterId), '.first-greeting-owed');

export const greetingOwed = (characterId: string): Promise<boolean> =>
  access(owedFile(characterId)).then(() => true, () => false);

export async function setGreetingOwed(characterId: string, owed: boolean): Promise<void> {
  try {
    if (!owed) return await rm(owedFile(characterId), { force: true });
    await mkdir(paths.memoryDir(characterId), { recursive: true });
    await writeFile(owedFile(characterId), '');
  } catch (err) {
    console.warn(`[sei/chat] greeting mark not saved: ${(err as Error).message}`);
  }
}

/** The class of a failure nobody asked for: "aborted" is then a deadline, ours or the provider's. */
function greetingErrorClass(err: unknown): string {
  if (err instanceof EmptyGreetingError) return err.errorClass;
  const cls = surfaceErrorClass(err);
  return cls === 'aborted' ? 'timeout' : cls;
}

/**
 * The class the renderer words the line by. Sei answered with a status, so the
 * player's connection is fine: 401 is the sign-in, the rest is Sei's to fix.
 */
function shownClass(err: unknown, source: GreetingSource, cls: string): string {
  const status = (err as { status?: unknown } | null)?.status;
  if (source !== 'cloud' || typeof status !== 'number') return cls;
  return status === 401 ? 'sign_in' : 'server_error';
}

/** Counted once per surface, companion, source and class in an app run: opening the chat again asks again. */
const counted = new Set<string>();

/** The error for the renderer. Never for a superseded or aborted greeting. */
export async function greetingFailed(err: unknown, characterId: string, surface: 'chat' | 'voice' = 'chat'): Promise<Error> {
  const source = await currentSource();
  const cls = greetingErrorClass(err);
  const key = `${surface}:${characterId}:${source}:${cls}`;
  if (!counted.has(key)) {
    counted.add(key);
    // The source is on every event (ai_provider, llm_provider), like the model id.
    void import('../analytics').then((a) => a.captureSurfaceError(surface, cls, characterId, { turn: 'greeting' })).catch(() => {});
  }
  console.warn(`[sei/chat] greeting failed surface=${surface} char=${characterId.slice(0, 8)} source=${source} class=${cls}`);
  // Out of playtime: the line says it. No popup, the player only opened a chat.
  const spent = source === 'cloud' && classifyUsageLimit(err) === 'depleted';
  return tagGreetingFailure(spent ? new Error('CLOUD_CREDITS_DEPLETED', { cause: err }) : err, source, shownClass(err, source, cls));
}

/**
 * T864: the push that puts a failed call greeting on the call's status line
 * (useChatStore noticeRow words it). null when it was not a failed greeting.
 */
export function greetingNotice(err: unknown): ChatMessage | null {
  if (!greetingFailReason(err)) return null;
  return {
    id: `local-err-call-greeting-${randomUUID()}`,
    role: 'companion',
    text: 'The companion could not greet.',
    ts: Date.now(),
    notice: { code: 'GREETING_FAILED', error: (err as Error).message },
  };
}
