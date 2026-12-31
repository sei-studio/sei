/**
 * 261231 (T891): the bot's `ollama-notice` port message, checked and shown
 * (shared/ollamaGame.ts has the reasons and the words).
 *
 * A slow model is told once: not again for the same model on the same Ollama
 * until another one was told about, also after a restart and when two
 * companions find it at the same time. The other two say why she is not
 * answering right now, so they are told each time the bot reports them: once a
 * session (too_small), at most every ten minutes (unfinished).
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { atomicWrite } from '../bot/brain/storage/atomicWrite.js';
import { OLLAMA_ANSWERED, OLLAMA_GAME_REASONS, type OllamaGameReason } from '../shared/ollamaGame';

const NoticeSchema = z.object({
  type: z.literal('ollama-notice'),
  reason: z.enum(OLLAMA_GAME_REASONS),
  model: z.string().min(1).max(300),
  base_url: z.string().min(1).max(500),
  seconds: z.number().int().min(1).max(3600).optional().catch(undefined),
});

export interface OllamaGameNoticeDeps {
  /** Where the last told model is kept (paths.ollamaNoticePath). */
  file: () => string;
  /** Is there a window to show it in? If not, it is told next time. */
  canShow: () => boolean;
  show: (characterId: string, notice: { reason: OllamaGameReason | typeof OLLAMA_ANSWERED; seconds?: number }) => void;
  capture: (event: string, props: Record<string, unknown>) => void;
}

export function createOllamaGameNotice(deps: OllamaGameNoticeDeps) {
  /** The last one told; undefined = not read from disk yet. */
  let told: string | null | undefined;
  let queue: Promise<void> = Promise.resolve();

  async function lastTold(): Promise<string | null> {
    try {
      const v: unknown = JSON.parse(await readFile(deps.file(), 'utf8'));
      const last = (v as { last?: unknown } | null)?.last;
      return typeof last === 'string' ? last : null;
    } catch {
      return null;
    }
  }

  async function handle(characterId: string, raw: unknown): Promise<void> {
    if ((raw as { reason?: unknown } | null)?.reason === OLLAMA_ANSWERED) {
      if (deps.canShow()) deps.show(characterId, { reason: OLLAMA_ANSWERED });
      return;
    }
    const parsed = NoticeSchema.safeParse(raw);
    if (!parsed.success || !deps.canShow()) return;
    const { reason, seconds, model, base_url } = parsed.data;
    if (reason === 'slow') {
      const key = `${base_url}|${model}`;
      if (told === undefined) told = await lastTold();
      if (told === key) return;
      told = key;
      await atomicWrite(deps.file(), JSON.stringify({ last: key }) + '\n').catch(() => undefined);
    }
    deps.show(characterId, { reason, ...(seconds ? { seconds } : {}) });
    // Counts only: no model name, no address.
    deps.capture('ollama_game_notice', { character_id: characterId, reason, ...(seconds ? { seconds } : {}) });
  }

  return {
    /** One at a time, so two companions on one model tell it once. Never throws. */
    note(characterId: string, raw: unknown): Promise<void> {
      queue = queue.then(() => handle(characterId, raw)).catch(() => undefined);
      return queue;
    },
  };
}
