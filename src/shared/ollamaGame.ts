/**
 * 261231 (T891): what the player is told about a model on their own computer
 * (Ollama) that cannot keep up with a game. The bot measures it
 * (src/bot/brain/llm/ollamaSession.js, unfinishedLine.js), main checks it and
 * shows it once (main/ollamaGameNotice.ts), the renderer puts the line where
 * other failures of the player's own AI stand (useChatStore noticeRow).
 *
 *   slow        measured twice: an answer takes SLOW_TURN_MS or longer
 *   unfinished  a line in the game has had no answer yet, the model is still at it
 *   too_small   the model cannot hold the game's prompt at all
 *   loading     a line waits while the model is still being loaded: nothing is wrong
 */
export const OLLAMA_GAME_REASONS = ['slow', 'unfinished', 'too_small', 'loading'] as const;
export type OllamaGameReason = (typeof OLLAMA_GAME_REASONS)[number];

/** i18n keys. */
export const OLLAMA_GAME_COPY = {
  slow: "Your Ollama model is slow in games: one answer takes about {seconds} seconds. Pick a smaller model in Playtime, or switch to Sei.",
  slow_no_number: "Your Ollama model is too slow for games. Pick a smaller model in Playtime, or switch to Sei.",
  unfinished: "Your Ollama model hasn't finished answering you in the game. Pick a smaller model in Playtime, or switch to Sei.",
  too_small: "This Ollama model can't read enough text at once for a game. Pick another one in Playtime, or switch to Sei.",
  loading: 'Your Ollama model is still loading. The first answer can take a minute.',
} as const;

/** She answered: the row that said her model is loading goes. Not told, only sent (main to renderer). */
export const OLLAMA_ANSWERED = 'answered';

/** Why a model picked during a game was not taken into it (main/ollamaLiveModel.ts). i18n keys. */
export const OLLAMA_PICK_COPY = {
  OLLAMA_MODEL_NO_TOOLS: "{model} can't use tools, and companions need them in games. Your game goes on with the model from before. Pick another one, like qwen3.",
  OLLAMA_MODEL_MISSING: "Ollama hasn't downloaded {model}. Your game goes on with the model from before.",
  OLLAMA_NOT_RUNNING: "Sei can't reach Ollama. Your game goes on with the model from before.",
} as const;
export type OllamaPickProblem = keyof typeof OLLAMA_PICK_COPY;

/** Above this the number says no more than "too slow". */
const SECONDS_SHOWN_MAX = 120;

export function ollamaGameLine(
  tr: (en: string, params?: Record<string, string | number>) => string,
  reason: OllamaGameReason,
  seconds?: number,
): string {
  if (reason !== 'slow') return tr(OLLAMA_GAME_COPY[reason]);
  if (!seconds || seconds > SECONDS_SHOWN_MAX) return tr(OLLAMA_GAME_COPY.slow_no_number);
  return tr(OLLAMA_GAME_COPY.slow, { seconds: Math.max(5, Math.round(seconds / 5) * 5) });
}
