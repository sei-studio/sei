#!/usr/bin/env node
/**
 * The models worth running through OpenRouter (one key for all of them), with
 * OpenRouter's list price in dollars per million tokens (read 2026-12-26) and
 * the effort the app asks for when it talks to that maker directly.
 *
 *   node scripts/call-conduct/models.mjs <requests> <input tokens> <output tokens>
 *
 * prints what that many requests cost on each model. PROBE_STUB=1 runs print
 * the three numbers.
 */
import { pathToFileURL } from 'node:url'

/** `think`: a guess at thinking tokens per request at that effort, billed as output. */
export const OPENROUTER_MODELS = {
  'x-ai/grok-4.7': { in: 2, out: 6, cr: 0.5, effort: 'low', think: 300, what: "Grok, current full model (grok-4, the app's Grok default, is no longer listed on OpenRouter)" },
  'x-ai/grok-4.3': { in: 1.25, out: 2.5, cr: 0.2, effort: 'none', think: 0, what: 'Grok, the fast one (grok-4-fast is no longer listed either)' },
  'openai/gpt-6-luna': { in: 0.1, out: 0.5, cr: 0.01, effort: 'low', think: 150, what: "the ChatGPT plan's default" },
  'openai/gpt-5-mini': { in: 0.25, out: 2, cr: 0.025, effort: 'minimal', think: 50, what: "the OpenAI key's default" },
  'google/gemini-3.5-flash-lite': { in: 0.3, out: 2.5, cr: 0.03, effort: 'minimal', think: 0, what: "the Gemini key's default" },
  'deepseek/deepseek-v4-flash': { in: 0.09, out: 0.18, cr: 0.09, effort: 'none', think: 0, what: "the DeepSeek key's default" },
  'anthropic/claude-haiku-5.5': { in: 0.1, out: 0.5, cr: 0.01, effort: 'none', think: 0, what: "Sei cloud's model" },
}

/** Price of a model id, from here or from the app's own table; null = unknown. */
export function priceOf(model, table = {}) {
  if (process.env.PROBE_PRICE) {
    const [i, o] = process.env.PROBE_PRICE.split(',').map(Number)
    return { in: i, out: o }
  }
  return OPENROUTER_MODELS[model] ?? table[String(model).replace(/^.*\//, '')] ?? null
}

/** Token counts from either usage shape (Anthropic's or chat completions'). A
 *  provider that reports none is estimated from the text, so a spend limit
 *  always works. */
export function tokensOf(usage, sent, got) {
  const u = usage ?? {}
  const cached = u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0
  const written = u.cache_creation_input_tokens ?? 0
  let fresh = u.input_tokens ?? (u.prompt_tokens ?? 0) - (u.prompt_tokens_details?.cached_tokens ?? 0)
  if (!fresh && !cached && !written) fresh = Math.round(JSON.stringify(sent ?? '').length / 4)
  return { fresh, cached, written, out: u.output_tokens ?? u.completion_tokens ?? Math.round(String(got ?? '').length / 4) }
}

/** Dollars for those tokens. */
export const costOf = (price, t) => (t.fresh * price.in + t.cached * (price.cr ?? price.in) + t.written * (price.cw ?? price.in) + t.out * price.out) / 1e6

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [requests, input, output] = process.argv.slice(2).map(Number)
  if (!requests || !input) { console.error('usage: models.mjs <requests> <input tokens> <output tokens>'); process.exit(1) }
  console.log('model                          effort    no cache   70% of input cached')
  for (const [id, m] of Object.entries(OPENROUTER_MODELS)) {
    const out = (output + requests * m.think) * m.out
    const usd = (cached) => ((input * (1 - cached) * m.in + input * cached * m.cr + out) / 1e6).toFixed(2)
    console.log(`${id.padEnd(30)} ${m.effort.padEnd(8)} $${usd(0).padStart(7)}   $${usd(0.7).padStart(7)}`)
  }
}
