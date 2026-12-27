// The comparison switches (T848). Off, a request is what it was; on, nothing
// the model is told is missing from it, only where or how often it is told.
import { describe, it, expect, afterEach } from 'vitest'
import { createAnthropicClient } from './anthropicClient.js'
import { __setPromptVariant } from './promptVariant.js'

afterEach(() => __setPromptVariant())

const TOOLS = [
  { name: 'say', description: 'Speak ONE short line.', input_schema: { type: 'object', properties: {} } },
  { name: 'dig', description: 'Dig blocks.', input_schema: { type: 'object', properties: {} } },
  { type: 'web_search_20250305', name: 'web_search' },
]
const client = () => createAnthropicClient({ anthropic: { api_key: 'sk-test', model: 'claude-haiku-5-5' } })
const MARK = { cache_control: { type: 'ephemeral' } }

describe('toolListOnce', () => {
  it('off: the system prompt ends on its own copy of the list', () => {
    expect(client().buildCachedSystem(['A', 'B'], TOOLS)).toEqual([
      { type: 'text', text: 'A' },
      { type: 'text', text: 'B' },
      { type: 'text', text: 'Available actions:\n- say: Speak ONE short line.\n- dig: Dig blocks.', ...MARK },
    ])
  })

  it('on: only the copy is gone and the last block keeps the marker', () => {
    __setPromptVariant({ toolListOnce: true })
    expect(client().buildCachedSystem(['A', 'B'], TOOLS)).toEqual([{ type: 'text', text: 'A' }, { type: 'text', text: 'B', ...MARK }])
    // Nothing to leave out: the line that says so stays.
    expect(client().buildCachedSystem(['A'], []).at(-1)).toEqual({ type: 'text', text: 'No actions available.', ...MARK })
  })
})
