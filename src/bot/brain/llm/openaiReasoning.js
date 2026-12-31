// OpenAI reasoning models on /chat/completions (261221, T759).
//
// The gpt-5 family, the later gpt-5.x / gpt-6 lines and the o-series are
// reasoning models. On OpenAI's /chat/completions they answer HTTP 400 to
// `max_tokens` (they take `max_completion_tokens`) and to `stop`. Sei's
// OpenAI default was gpt-5-mini then and both request builders sent `max_tokens`,
// so the default got zero successful replies in Minecraft (and chat sent
// `stop` too).
//
// `max_completion_tokens` also counts the hidden reasoning tokens, and these
// models reason at `medium` effort unless told otherwise, so a 200-token voice
// turn would come back empty (the same silence qwen3 thinking caused on
// Ollama). So a reasoning request also sets `reasoning_effort` low and adds
// reasoning headroom on top of the caller's visible budget.
//
// Effort per family, from OpenAI's model docs: the original gpt-5 /
// gpt-5-mini / gpt-5-nano accept `minimal` (near-zero reasoning), gpt-5.1,
// gpt-5.2 and the o-series get `low`. gpt-5.4 and later do not go here on
// OpenAI's own address: with tools they refuse every effort but `none`, or
// refuse tools outright, so they use the Responses API (openaiRoute.js).
//
// OpenRouter translates `max_tokens` for these models itself. The other
// OpenAI-compatible providers get reasoning fields only for the models in
// hostedReasoningEffort (261231, T898: Sei's defaults there). Non-reasoning OpenAI models (gpt-4o, gpt-4.1, gpt-5-chat-latest)
// keep the old request shape.
//
// Pure and dependency-free: the bot adapter and main's adapter
// (src/main/llm/openaiCompat.ts) share it.

/** Reasoning tokens allowed on top of the visible budget, per effort. */
export const REASONING_HEADROOM_TOKENS = { none: 1024, minimal: 1024, low: 4096 }

/**
 * Headroom for an effort. Without one the model reasons at its own default,
 * for which OpenAI advises 25,000 tokens (reasoning guide). It is a limit, not
 * a cost: only tokens that are used are billed.
 * @param {string | null | undefined} effort
 */
export function reasoningHeadroom(effort) {
  return REASONING_HEADROOM_TOKENS[/** @type {'low'} */ (effort)] ?? 25_000
}

export function bareModel(model) {
  const m = typeof model === 'string' ? model.trim().toLowerCase() : ''
  // A vendor prefix ("openai/gpt-5-mini") when a gateway URL is configured.
  return m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m
}

/**
 * True for an OpenAI reasoning model id: gpt-5 and later (gpt-5.1, gpt-6-...)
 * and the o-series (o1, o3-mini, o4-mini, ...). The `-chat` variants
 * (gpt-5-chat-latest) are not reasoning models.
 * @param {string | null | undefined} model
 */
export function isOpenAIReasoningModel(model) {
  const m = bareModel(model)
  if (!m) return false
  if (/(^|-)chat(-|$)/.test(m)) return false
  return /^gpt-([5-9]|\d{2,})([.-]|$)/.test(m) || /^o\d+(-|$)/.test(m)
}

/**
 * The reasoning_effort to send, or null for a non-reasoning model or any
 * provider other than OpenAI itself.
 * @param {string | null | undefined} kind
 * @param {string | null | undefined} model
 * @returns {'minimal' | 'low' | null}
 */
export function openaiReasoningEffort(kind, model) {
  if (kind !== 'openai' || !isOpenAIReasoningModel(model)) return null
  // gpt-5, gpt-5-mini, gpt-5-nano and their dated snapshots.
  if (/^gpt-5(-mini|-nano)?(-\d{4}-\d{2}-\d{2})?$/.test(bareModel(model))) return 'minimal'
  return 'low'
}

/** Thinking tokens on top of the visible budget at `low` on the hosts below, where a trace is short. */
const HOSTED_HEADROOM_TOKENS = 2048

/**
 * The effort for a model that cannot stop thinking, on a host of open models:
 * gpt-oss (Groq, Cerebras, Together, Fireworks; it takes low, medium and high)
 * and GLM-5.3 (Together, Fireworks). `low` is the least all of them take, from
 * their docs, read 2026-12-31. Without it they think at medium or at the most,
 * and max_tokens counts that too, so a short line would come back empty.
 * null for every other model: those keep the request they had.
 * @param {string | null | undefined} kind
 * @param {string | null | undefined} model
 * @returns {'low' | null}
 */
export function hostedReasoningEffort(kind, model) {
  const m = bareModel(model)
  const glm = kind === 'together' || kind === 'fireworks'
  if (glm && /^glm-5[.p]3(-|$)/.test(m)) return 'low'
  return (glm || kind === 'groq' || kind === 'cerebras') && /^gpt-oss-/.test(m) ? 'low' : null
}

/**
 * True when a /chat/completions request to this provider must not carry
 * `stop`. 261222 (T776): xAI answers HTTP 400 to `stop` on every reasoning
 * model ("Not supported by reasoning models" in its chat-completions
 * reference), and Grok's default and most of its current ids are reasoning
 * models: grok-4 (Sei's default), grok-4.3 to grok-4.7, grok-4.20-*-reasoning.
 * Every Grok chat, voice, desktop and chess turn sent `stop`, so those models
 * never replied there (112 bad_request from one 0.7.4 player in a day, four
 * per spoken line through the call retry). Telling xAI's reasoning ids from
 * the rest by name would break on the next release, so `stop` is never sent
 * to xAI; main's adapter applies the stop sequences on our side instead
 * (createStreamGate / applyStopSequences), the same as for OpenAI reasoning
 * models.
 * @param {string | null | undefined} kind
 */
export function providerRejectsStop(kind) {
  return kind === 'grok'
}

/**
 * The token / sampling fields of a /chat/completions body for this model:
 * `{max_tokens}` for everything but an OpenAI reasoning model, which gets
 * `{max_completion_tokens, reasoning_effort}` (visible budget + headroom), and
 * hostedReasoningEffort's models, which get both under `max_tokens`.
 * `allowsStop` is false when the request must not carry `stop` (an OpenAI
 * reasoning model, or any xAI model: providerRejectsStop).
 * @param {string | null | undefined} kind
 * @param {string} model
 * @param {number | undefined} maxTokens
 * @param {string | null} [effort] what openaiRoute.js learned for this model; null = send none
 * @returns {{ fields: Record<string, unknown>, allowsStop: boolean, reasoning: boolean }}
 */
export function openaiTokenFields(kind, model, maxTokens, effort = openaiReasoningEffort(kind, model)) {
  const visible = typeof maxTokens === 'number' && maxTokens > 0 ? maxTokens : 1024
  const hosted = hostedReasoningEffort(kind, model)
  if (hosted) return { fields: { max_tokens: visible + HOSTED_HEADROOM_TOKENS, reasoning_effort: hosted }, allowsStop: true, reasoning: true }
  if (kind !== 'openai' || !isOpenAIReasoningModel(model)) return { fields: { max_tokens: maxTokens }, allowsStop: !providerRejectsStop(kind), reasoning: false }
  return {
    fields: {
      max_completion_tokens: visible + reasoningHeadroom(effort),
      ...(effort ? { reasoning_effort: effort } : {}),
    },
    allowsStop: false,
    reasoning: true,
  }
}
