// 261227: the bot's request for an own Anthropic key follows the rules of the
// picked model; cloud sessions and the compactor's own model do not.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const sent = vi.hoisted(() => [])
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor() {
      this.messages = { create: async (req) => { sent.push(req); return { content: [], usage: {}, stop_reason: 'end_turn' } } }
    }
  },
}))
vi.mock('./log.js', () => ({ logHaikuQuery: () => {}, logHaikuResponse: () => {}, logHaikuError: () => {} }))
import { createAnthropicClient } from './anthropicClient.js'

const ask = async (anthropic, over = {}) => {
  const c = createAnthropicClient({ anthropic: { timeout_ms: 1000, ...anthropic } })
  await c.call({ systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'hi' }], ...over })
  return sent.at(-1)
}
beforeEach(() => { sent.length = 0 })

describe('picked model in a game', () => {
  it('own key: low effort and room to think', async () => {
    expect(await ask({ api_key: 'k', model: 'claude-opus-5-6' })).toMatchObject({ output_config: { effort: 'low' }, max_tokens: 1024 + 2048 })
    expect((await ask({ api_key: 'k', model: 'claude-sonnet-5' })).thinking).toEqual({ type: 'disabled' })
  })
  it('own key on the default, a named model, and cloud: as before', async () => {
    expect(await ask({ api_key: 'k', model: 'claude-haiku-5-5' })).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 1024 })
    const compactor = await ask({ api_key: 'k', model: 'claude-opus-5-6' }, { model: 'claude-sonnet-5' })
    expect(compactor).not.toHaveProperty('thinking')
    expect(compactor.max_tokens).toBe(1024)
    const cloud = await ask({ model: 'claude-sonnet-5', cloudMode: { baseURL: 'http://x', authToken: 't' } })
    expect(cloud).not.toHaveProperty('thinking')
  })
})
