/**
 * Renderer side of the own-key quota refusal (261220, T727). Main and the bot
 * recognise the refusal (src/bot/brain/llm/quotaRefusal.js) and rethrow it
 * tagged `BYOK_QUOTA[<kind>]: ...`; the renderer reads the provider kind back
 * and shows one translated line naming the provider. A Sei cloud 402 is never
 * tagged (only BYOK providers are wrapped), so it keeps the out-of-credits
 * popup.
 */

/** Error code / ErrorClass / surface_error token family for the refusal. */
export const BYOK_QUOTA_CODE = 'BYOK_QUOTA';

/** llm:test / llm:list-models token for the refusal. */
export const BYOK_QUOTA_TOKEN = 'byok_quota';

/** i18n key of the line. `{provider}` is a company or product name, never translated. */
export const BYOK_QUOTA_COPY =
  'Your {provider} key is out of quota or credits. Check your {provider} plan and billing, or switch to Sei in Playtime.';

/** i18n key of the line when the provider is not known. */
export const BYOK_QUOTA_FALLBACK_COPY =
  'Your API key is out of quota or credits. Check your plan and billing with your AI provider, or switch to Sei in Playtime.';

/** Short names for the line ("Your Gemini key ..."). */
const BYOK_QUOTA_NAMES: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  gemini: 'Gemini',
  grok: 'xAI',
  openrouter: 'OpenRouter',
  mistral: 'Mistral',
  together: 'Together',
  groq: 'Groq',
  fireworks: 'Fireworks',
  cerebras: 'Cerebras',
  perplexity: 'Perplexity',
};

/** Display name for a provider kind, or null when unknown. */
export function byokQuotaProviderName(kind: string | null | undefined): string | null {
  return (kind && BYOK_QUOTA_NAMES[kind]) || null;
}

/**
 * The provider kind inside a tagged message ('gemini', ...), '' for a tag
 * with no known kind, or null when the message is not an own-key quota
 * refusal.
 */
export function byokQuotaKindFromMessage(message: unknown): string | null {
  const msg =
    typeof message === 'string' ? message : String((message as { message?: unknown })?.message ?? message ?? '');
  const tagged = /BYOK_QUOTA(?:\[([a-z0-9-]{1,24})\])?/.exec(msg);
  if (!tagged) return null;
  return tagged[1] && tagged[1] !== 'unknown' ? tagged[1] : '';
}

/** True when the error (or its IPC-wrapped message) is a tagged own-key quota refusal. */
export function isByokQuotaMessage(message: unknown): boolean {
  return byokQuotaKindFromMessage(message) !== null;
}

/** The translated line for a provider kind. */
export function byokQuotaLine(
  tr: (en: string, params?: Record<string, string | number>) => string,
  kind: string | null | undefined,
): string {
  const name = byokQuotaProviderName(kind);
  return name ? tr(BYOK_QUOTA_COPY, { provider: name }) : tr(BYOK_QUOTA_FALLBACK_COPY);
}
