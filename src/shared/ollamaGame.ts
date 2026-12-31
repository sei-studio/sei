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
