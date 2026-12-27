/**
 * How a bomb turn is sent to each provider (261227).
 *
 * The expert has to work something out (a keypad column, a maze route) before
 * she speaks. A model that cannot think first either guesses or does the
 * working out loud, and a model that thinks inside the normal 200-token reply
 * comes back empty. So: thinking is turned on where the app already has a way
 * to do it (Anthropic, OpenAI's reasoning models; the ChatGPT plan already
 * runs at low effort), a model that reasons by itself gets room for it, and
 * for the rest the panel tells the player once.
 *
 * The room is not raised everywhere: some providers count max_tokens against
 * the per-minute limit before the reply (Groq) or refuse a request the
 * balance could not cover (OpenRouter).
 */
import { isHaiku5Model } from '../../bot/brain/llm/anthropicModelDefaults.js';
import { isOpenAIReasoningModel } from '../../bot/brain/llm/openaiReasoning.js';
import { pickedModelTraits } from '../../bot/brain/llm/pickedAnthropicModel.js';
import { KTANE_MAX_TOKENS, KTANE_THINKING } from './ktanePrompts';

/** Visible room for a full answer (a keypad order, a maze route). */
const ANSWER_TOKENS = 800;
/** Local models: every reply token also grows the context window Ollama has to load. */
const OLLAMA_ANSWER_TOKENS = 400;

export interface KtaneCallShape {
  maxTokens: number;
  /** Anthropic request fields that turn thinking on. */
  anthropicExtra?: Record<string, unknown>;
  /** LlmCallParams.reason. */
  reason?: boolean;
  /** False = this model answers without working it out first (panel notice). */
  thinks: boolean;
  /** Reply room for the second try after a turn that thought and said nothing. */
  retryMaxTokens: number;
}

/** Ids of open models that reason before every answer. */
const REASONS_BY_NAME = /thinking|reasoner|reasoning|magistral|qwq|deepseek-r\d|gpt-oss/i;

export function ktaneCallShape({ kind, model }: { kind: string; model: string }): KtaneCallShape {
  // Room for the reasoning (which counts as output) and the answer.
  const roomy = { maxTokens: KTANE_MAX_TOKENS, retryMaxTokens: KTANE_MAX_TOKENS * 2 };
  switch (kind) {
    case 'anthropic': {
      // A Claude model picked for an own key (T844) is asked by its own rules
      // (applyPickedModelRules), which keep thinking only where it cannot be
      // turned off.
      const traits = isHaiku5Model(model) ? null : pickedModelTraits(model);
      if (traits && traits.thinking !== 'always') return { maxTokens: ANSWER_TOKENS, thinks: false, retryMaxTokens: ANSWER_TOKENS };
      return { maxTokens: KTANE_MAX_TOKENS, anthropicExtra: { ...KTANE_THINKING }, thinks: true, retryMaxTokens: ANSWER_TOKENS };
    }
    case 'openai':
      // The reasoning gets its own headroom on top (openaiTokenFields).
      return isOpenAIReasoningModel(model)
        ? { maxTokens: ANSWER_TOKENS, reason: true, thinks: true, retryMaxTokens: ANSWER_TOKENS }
        : { maxTokens: ANSWER_TOKENS, thinks: false, retryMaxTokens: ANSWER_TOKENS };
    case 'chatgpt':
      // Low effort already (pickReasoningEffort); only the text is capped.
      return { maxTokens: ANSWER_TOKENS, thinks: true, retryMaxTokens: ANSWER_TOKENS };
    case 'gemini':
      // Flash-Lite answers without thinking unless a thinking level is sent,
      // which the Gemini adapter does not do.
      return { ...roomy, thinks: !/lite/i.test(model) };
    case 'grok':
      return { ...roomy, thinks: !/non-reasoning|grok-[23]/i.test(model) };
    case 'ollama':
      // think:false on purpose (ollama.ts): reasoning emptied the replies.
      return { maxTokens: OLLAMA_ANSWER_TOKENS, thinks: false, retryMaxTokens: OLLAMA_ANSWER_TOKENS };
    case 'deepseek':
      // The adapter turns thinking off (tool calls would need its reasoning sent back).
      return { maxTokens: ANSWER_TOKENS, thinks: false, retryMaxTokens: ANSWER_TOKENS };
    default:
      if (isOpenAIReasoningModel(model) || (REASONS_BY_NAME.test(model) && !/non-reasoning/i.test(model))) return { ...roomy, thinks: true };
      // Unknown: if it does reason and comes back empty, the second try has room.
      return { maxTokens: ANSWER_TOKENS, thinks: false, retryMaxTokens: KTANE_MAX_TOKENS };
  }
}
