/**
 * 261231 (T891): another Ollama model picked in Playtime, for companions that
 * are in a game right now. The notices about a slow model ask for exactly that,
 * and a save of the settings reached only the next game.
 *
 * Only for sessions that run on Ollama, and only while Ollama is still what is
 * picked: any other change of the player's own AI waits for the next game, as
 * before. The bot takes it like a switch between Sei and the own key.
 *
 * The model is checked first, as before a launch: one that cannot play (no
 * tools, not downloaded) would end the running game at her next turn. The game
 * then goes on with the model it has, and Playtime says why (OLLAMA_PICK_COPY).
 */
import type { UserConfig } from '../shared/characterSchema';
import type { OllamaPickProblem } from '../shared/ollamaGame';
import { buildLlmInitSection, type LlmInitSection } from './llmInitSection';

export interface OllamaLiveSession {
  backendKind: string;
  llmProvider?: string;
  /** The model it runs, `ollamaRunKey`. */
  ollamaRuns?: string;
  port1: { postMessage(message: unknown): void };
}

export interface OllamaHandOverDeps {
  /** The live sessions, asked again after the check. */
  sessions: () => Iterable<OllamaLiveSession>;
  loadConfig: () => Promise<UserConfig>;
  /** checkOllamaForGame; null = it can play, or the answer is unclear. */
  check: (llm: LlmInitSection) => Promise<{ error: OllamaPickProblem } | null>;
}

/** Which model on which Ollama; undefined for another provider. */
export const ollamaRunKey = (llm: Pick<LlmInitSection, 'provider' | 'model' | 'base_url'> | undefined): string | undefined =>
  llm?.provider === 'ollama' ? `${llm.base_url ?? ''}|${llm.model ?? ''}` : undefined;

/** Hands the picked model to every live session that runs another one. Returns why it did not, if it cannot play. */
export async function handOverOllamaModel(deps: OllamaHandOverDeps): Promise<OllamaPickProblem | null> {
  const others = (key: string | undefined): OllamaLiveSession[] =>
    [...deps.sessions()].filter((s) => s.backendKind === 'local' && s.llmProvider === 'ollama' && s.ollamaRuns !== key);
  if (!others(undefined).length) return null;
  const llm = buildLlmInitSection(await deps.loadConfig(), '');
  const key = ollamaRunKey(llm);
  if (!key || !others(key).length) return null;
  const problem = await deps.check(llm);
  // Another pick during the check: that one's own call decides.
  if (ollamaRunKey(buildLlmInitSection(await deps.loadConfig(), '')) !== key) return null;
  if (problem) return problem.error;
  for (const s of others(key)) {
    try {
      s.port1.postMessage({ type: 'backend-switch', apiKey: '', llm });
      s.ollamaRuns = key;
    } catch {
      /* port closed during teardown */
    }
  }
  return null;
}
