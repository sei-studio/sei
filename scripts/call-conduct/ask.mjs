/**
 * One plain question to a model, the way the bot sends its two checks: the
 * real in-game provider clients, a spend count, and PROBE_LEDGER.
 */
import './net.mjs'
import { appendFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { ConfigSchema } from '../../src/bot/config.js'
import { createLlmProvider } from '../../src/bot/brain/llm/index.js'
import { costOf, priceOf, tokensOf } from './models.mjs'

const [kind, ...rest] = (process.env.PROBE_MODEL ?? 'cloud').split(':')
const cloud = kind === 'cloud'
const key = (process.env.PROBE_API_KEY ?? (cloud ? readFileSync(`${homedir()}/.sei-dev/anthropic-test-key`, 'utf8') : '')).trim()
// The app's own default model per provider (src/shared/llmCatalog.ts).
const model = rest.join(':') || { cloud: 'claude-haiku-5-5', gemini: 'gemini-3.5-flash-lite', grok: 'grok-4' }[kind]
const llm = createLlmProvider(ConfigSchema.parse({
  player_username: 'x', persona: { name: 'x', expanded: 'x' }, adapter: { kind: 'minecraft', minecraft: { host: '127.0.0.1', port: 1, auth: 'offline', username: 'x', version: 'auto' } },
  anthropic: { api_key: key, ...(cloud ? { model } : {}) }, ...(cloud ? {} : { llm: { provider: kind, providers: { [kind]: { api_key: key, ...(model ? { model } : {}) } } } }),
}))
let calls = 0; let input = 0; let output = 0; let failed = 0
const took = []
export const ask = async ({ system, question, maxTokens }) => {
  calls++
  const t0 = performance.now()
  try {
    const r = await llm.call({ systemBlocks: [{ type: 'text', text: system }], tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: question }] }], maxTokens, timeoutMs: 30_000 })
    const t = tokensOf(r.usage, system + question, r.text)
    input += t.fresh + t.cached; output += t.out
    took.push(Math.round(performance.now() - t0))
    if (!r.text?.trim()) failed++
    return r.text
  } catch (e) { failed++; console.error(String(e?.message ?? e).slice(0, 200)); throw e }
}
export const log = console.log
if (!process.env.PROBE_VERBOSE) console.log = () => {} // the clients log every call

/** `run` over the jobs, six at a time. */
export async function each(jobs, run) {
  for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map(run))
}

export function finish(name, limits) {
  took.sort((a, b) => a - b)
  log(`answer time ms: median ${took[took.length >> 1]}, p90 ${took[Math.floor(took.length * 0.9)]}, max ${took.at(-1)} (${limits})`)
  const price = priceOf(model, { 'claude-haiku-5-5': { in: 0.1, out: 0.5 }, 'gemini-3.5-flash-lite': { in: 0.3, out: 2.5 }, 'grok-4': { in: 3, out: 15 } })
  const usd = price ? costOf(price, { fresh: input, cached: 0, written: 0, out: output }) : 0
  log(`calls=${calls} empty or failed=${failed} in=${input} out=${output}${price ? ` usd=${usd.toFixed(4)}` : ''}`)
  if (process.env.PROBE_LEDGER) appendFileSync(process.env.PROBE_LEDGER, `${new Date().toISOString()} ${name} ${kind} calls=${calls} usd=${usd.toFixed(5)}\n`)
}
