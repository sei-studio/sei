/**
 * 261231 (T891): another Ollama model picked in Playtime, for companions that
 * are in a game right now. The notices about a slow model ask for exactly that,
 * and a save of the settings reached only the next game.
 *
 * Only for sessions that run on Ollama, and only while Ollama is still what is
 * picked: any other change of the player's own AI waits for the next game, as
 * before. The bot takes it like a switch between Sei and the own key.
 */
import type { UserConfig } from '../shared/characterSchema';
import { buildLlmInitSection, type LlmInitSection } from './llmInitSection';

export interface OllamaLiveSession {
  backendKind: string;
  llmProvider?: string;
  /** The model it runs, `ollamaRunKey`. */
  ollamaRuns?: string;
  port1: { postMessage(message: unknown): void };
}

/** Which model on which Ollama; undefined for another provider. */
export const ollamaRunKey = (llm: Pick<LlmInitSection, 'provider' | 'model' | 'base_url'> | undefined): string | undefined =>
  llm?.provider === 'ollama' ? `${llm.base_url ?? ''}|${llm.model ?? ''}` : undefined;

/** Hands the picked model to every live session that runs another one. Returns how many. */
export function handOverOllamaModel(sessions: Iterable<OllamaLiveSession>, cfg: UserConfig): number {
  if (cfg.provider !== 'ollama') return 0;
  const llm = buildLlmInitSection(cfg, '');
  const key = ollamaRunKey(llm);
  let handed = 0;
  for (const s of sessions) {
    if (s.backendKind !== 'local' || s.llmProvider !== 'ollama' || s.ollamaRuns === key) continue;
    try {
      s.port1.postMessage({ type: 'backend-switch', apiKey: '', llm });
      s.ollamaRuns = key;
      handed += 1;
    } catch {
      /* port closed during teardown */
    }
  }
  return handed;
}
