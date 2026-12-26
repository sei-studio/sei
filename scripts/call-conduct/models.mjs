#!/usr/bin/env node
/**
 * The models worth running, with list prices in dollars per million tokens
 * (OpenRouter, read 2026-12-26) and the
 * PROBE_MODEL that sends what the app would send.
 *
 *   node scripts/call-conduct/models.mjs <requests> <input tokens> <output tokens>
 *
 * prints what that many requests cost on each model. PROBE_STUB=1 runs print
 * the three numbers.
 */
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** By bare model name. `think`: a guess at thinking tokens per request, billed
 *  as output. */
export const MODELS = {
  'grok-4.3': { in: 1.25, out: 2.5, cr: 0.2, think: 150, run: 'grok:grok-4.3', what: "closest to the app's Grok default (grok-4): xAI serves the retired grok-4-0709 as grok-4.3 at low effort" },
  'grok-4.7': { in: 2, out: 6, cr: 0.5, think: 200, run: 'grok:grok-4.7', what: 'the newest Grok, for a player who picks it; thinks at high effort unless told otherwise' },
  'grok-4.20': { in: 1.25, out: 2.5, cr: 0.2, think: 0, run: 'grok:grok-4.20', what: 'a Grok that does not think unless asked' },
  'gpt-6-luna': { in: 0.1, out: 0.5, cr: 0.01, think: 150, run: 'openai:gpt-6-luna', what: "the ChatGPT plan's default, at the effort the app asks for (low)" },
  'gpt-6.1-terra': { in: 1, out: 5, cr: 0.05, think: 150, run: 'openai:gpt-6.1-terra', what: 'a larger GPT, for a player who picks it' },
  'gpt-6.2-sol': { in: 2, out: 10, cr: 0.1, think: 200, run: 'openai:gpt-6.2-sol', what: 'the largest GPT here, for a player who picks it' },
  'gpt-5-mini': { in: 0.25, out: 2, cr: 0.03, think: 50, run: 'openai:gpt-5-mini', what: "the OpenAI key's default (effort minimal)" },
  'gemini-3.5-flash-lite': { in: 0.3, out: 2.5, cr: 0.03, think: 0, run: 'openrouter:google/gemini-3.5-flash-lite', what: "the Gemini key's default" },
  'deepseek-v4-flash': { in: 0.09, out: 0.18, think: 0, run: 'openrouter:deepseek/deepseek-v4-flash', what: "the DeepSeek key's default" },
  'claude-haiku-5.5': { in: 0.1, out: 0.5, cr: 0.01, think: 0, run: 'openrouter:anthropic/claude-haiku-5.5', what: "Sei cloud's model" },
}

/** Price of a model id, from here or from the app's own table; null = unknown. */
export function priceOf(model, table = {}) {
  if (process.env.PROBE_PRICE) {
    const [i, o] = process.env.PROBE_PRICE.split(',').map(Number)
    return { in: i, out: o }
  }
  const name = String(model).replace(/^.*\//, '')
  return MODELS[name] ?? table[name] ?? null
}

/** Dollars this run may spend: PROBE_MAX_USD, or what is left of PROBE_BUDGET
 *  after everything already in PROBE_LEDGER, whichever is less. It is checked
 *  between requests, so the ones in flight can go over it. */
export function spendLimit(fallback) {
  const { PROBE_MAX_USD, PROBE_BUDGET, PROBE_LEDGER } = process.env
  const run = Number(PROBE_MAX_USD ?? (PROBE_BUDGET ? Infinity : fallback))
  if (!PROBE_BUDGET) return run
  if (!PROBE_LEDGER) throw new Error('PROBE_BUDGET needs PROBE_LEDGER')
  const spent = existsSync(PROBE_LEDGER) ? [...readFileSync(PROBE_LEDGER, 'utf8').matchAll(/ usd=(-?[\d.]+)/g)].reduce((s, m) => s + Number(m[1]), 0) : 0
  return Math.min(run, Number(PROBE_BUDGET) - spent)
}

/** Token counts from either usage shape (Anthropic's or chat completions'). A
 *  provider that reports none is estimated from the text, so a spend limit
 *  always works. `cachedInInput`: the app's chat adapters for other makers
 *  leave cached tokens inside input_tokens too, which Anthropic does not. */
export function tokensOf(usage, sent, got, cachedInInput = false) {
  const u = usage ?? {}
  const cached = u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0
  const written = u.cache_creation_input_tokens ?? 0
  let fresh = 'input_tokens' in u ? u.input_tokens - (cachedInInput ? cached : 0) : (u.prompt_tokens ?? 0) - (u.prompt_tokens_details?.cached_tokens ?? 0)
  if (!fresh && !cached && !written) fresh = Math.round(JSON.stringify(sent ?? '').length / 4)
  // xAI leaves thinking out of completion_tokens but not out of the total.
  const rest = (u.total_tokens ?? 0) - (u.prompt_tokens ?? u.total_tokens ?? 0)
  return { fresh, cached, written, out: Math.max(rest, u.output_tokens ?? u.completion_tokens ?? Math.round(String(got ?? '').length / 4)) }
}

/** Dollars for those tokens. */
export const costOf = (price, t) => (t.fresh * price.in + t.cached * (price.cr ?? price.in) + t.written * (price.cw ?? price.in) + t.out * price.out) / 1e6

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [requests, input, output] = process.argv.slice(2).map(Number)
  if (!requests || !input) { console.error('usage: models.mjs <requests> <input tokens> <output tokens>'); process.exit(1) }
  console.log(`${'PROBE_MODEL'.padEnd(42)} no cache   70% of input cached`)
  for (const m of Object.values(MODELS)) {
    const out = (output + requests * m.think) * m.out
    const usd = (cached) => ((input * (1 - cached) * m.in + input * cached * (m.cr ?? m.in) + out) / 1e6).toFixed(2)
    console.log(`${m.run.padEnd(42)} $${usd(0).padStart(7)}   $${usd(0.7).padStart(7)}   ${m.what}`)
  }
}
