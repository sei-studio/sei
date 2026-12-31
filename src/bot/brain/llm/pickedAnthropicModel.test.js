// 261227: the request built for every Claude model a player can pick for
// their own key. `reject` below is a stand-in for the API with the 400 rules
// of Anthropic's docs (read 2026-12-27); no model is called here.
import { describe, it, expect } from 'vitest'
import { applyPickedModelRules, pickedModelTraits, THINKING_ROOM_TOKENS } from './pickedAnthropicModel.js'
import { applyAnthropicModelDefaults } from './anthropicModelDefaults.js'

const ALWAYS = ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5',
  'claude-mythos-5-2', 'claude-mythos-5-1', 'claude-mythos-5']
const NO_FORCED_TOOL = ALWAYS.filter((m) => !/(fable|mythos)-5$/.test(m)).concat('claude-sonnet-5-5')
const OFF_BY_DEFAULT = ['claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-5-20251101',
  'claude-haiku-4-5-20251001', 'claude-haiku-4-5']
const SELECTABLE = [...ALWAYS, ...OFF_BY_DEFAULT, 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5']
const NO_EFFORT = ['claude-haiku-4-5-20251001', 'claude-haiku-4-5']
/** Think when the request says nothing. */
const THINKS_UNASKED = [...ALWAYS, 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5']

/** Why the API would refuse this request, or null. */
function reject(req) {
  const m = req.model
  const t = req.thinking?.type
  if (req.messages.at(-1)?.role === 'assistant' && !/-4-5/.test(m)) return 'prefill'
  if (['temperature', 'top_p', 'top_k'].some((k) => k in req)) return 'sampling'
  if (t === 'enabled') return 'budget'
  if (t === 'disabled' && (ALWAYS.includes(m) || m === 'claude-sonnet-5-5')) return 'disabled'
  if (t === 'between_tools' && m !== 'claude-sonnet-5-5') return 'between_tools'
  if (t === 'adaptive' && /-4-5/.test(m)) return 'adaptive'
  if (req.output_config?.effort && NO_EFFORT.includes(m)) return 'effort'
  if (['tool', 'any'].includes(req.tool_choice?.type) && NO_FORCED_TOOL.includes(m)) return 'tool_choice'
  if (req.messages.some((x) => Array.isArray(x.content) && !x.content.length)) return 'empty content'
  if (req.messages.some((x) => Array.isArray(x.content) && x.content.some((b) => /thinking/.test(b.type)))) return 'stale thinking'
  return null
}

const chat = (model, over = {}) => ({
  model,
  max_tokens: 200,
  system: [{ type: 'text', text: 'persona' }],
  tools: [{ name: 'remember', input_schema: { type: 'object' } }],
  messages: [{ role: 'user', content: 'hey' }],
  ...over,
})
const toolLoop = () => [
  { role: 'user', content: 'what is new in minecraft?' },
  { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'lemme check' }, { type: 'tool_use', id: 't1', name: 'search', input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
]

describe('a picked model gets a request it accepts', () => {
  for (const model of SELECTABLE) {
    it(model, () => {
      const cases = {
        'a chat turn': chat(model),
        'a tool loop with her thinking in it': chat(model, { messages: toolLoop() }),
        'a forced tool': chat(model, { tool_choice: { type: 'tool', name: 'remember' } }),
        'sampling, a budget and a prefill': chat(model, {
          temperature: 0.7, top_p: 0.9, top_k: 5, thinking: { type: 'enabled', budget_tokens: 1024 },
          messages: [{ role: 'user', content: 'hey' }, { role: 'assistant', content: 'Sui:' }],
        }),
      }
      for (const [name, req] of Object.entries(cases)) {
        const out = applyPickedModelRules(req)
        expect(reject(out), name).toBeNull()
        expect(out.model).toBe(model)
        expect(out.tools).toHaveLength(1)
        // Either it is not thinking, or it thinks little and has room for it:
        // max_tokens is sized for a line, and thinking comes out of it.
        const off = ['disabled', 'between_tools'].includes(out.thinking?.type) || !THINKS_UNASKED.includes(model)
        if (off) expect(out.max_tokens, name).toBe(200)
        else {
          expect(out.output_config, name).toEqual({ effort: 'low' })
          expect(out.max_tokens, name).toBe(200 + THINKING_ROOM_TOKENS)
        }
      }
    })
  }

  it('the stand-in refuses what the Haiku-only rules would have sent', () => {
    const before = (model, over) => reject(applyAnthropicModelDefaults(chat(model, over)))
    expect(before('claude-opus-5-6', { tool_choice: { type: 'tool', name: 'remember' } })).toBe('tool_choice')
    expect(before('claude-opus-5-6', { messages: toolLoop() })).toBe('stale thinking')
    expect(before('claude-sonnet-5', { temperature: 1 })).toBe('sampling')
  })
})

describe('details', () => {
  it('Opus 5 is not told to stop thinking: it then writes reasoning into the reply', () => {
    const r = applyPickedModelRules(chat('claude-opus-5'))
    expect(r.thinking).toBeUndefined()
    expect(r.output_config).toEqual({ effort: 'low' })
  })

  it('keeps text and tool_use, drops thinking, and drops a turn that was only thinking', () => {
    const messages = [...toolLoop(), { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'x' }] }, { role: 'user', content: 'and?' }]
    const before = structuredClone(messages)
    const r = applyPickedModelRules(chat('claude-opus-5-6', { messages }))
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'user'])
    expect(r.messages[1].content.map((b) => b.type)).toEqual(['text', 'tool_use'])
    expect(messages).toEqual(before) // the caller's history is not edited
  })

  it('sends a paused web search back whole, thinking included', () => {
    const search = (id) => ({
      role: 'assistant',
      content: [{ type: 'thinking', thinking: '', signature: id }, { type: 'server_tool_use', id, name: 'web_search', input: { query: 'x' } }],
    })
    for (const model of ['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-opus-5-6']) {
      const messages = [...toolLoop(), search('a'), search('b')]
      const r = applyPickedModelRules(chat(model, { messages }))
      expect(r.messages.slice(-2)).toEqual(messages.slice(-2))
      expect(r.messages[1].content.map((b) => b.type)).toEqual(['text', 'tool_use'])
      // Answered by the player's next line, it is history like any other.
      const later = applyPickedModelRules(chat(model, { messages: [...messages, { role: 'user', content: 'ok' }] }))
      expect(JSON.stringify(later.messages)).not.toContain('"thinking"')
    }
  })

  it('a history without thinking is passed on as the same array', () => {
    const messages = [{ role: 'user', content: 'hey' }]
    expect(applyPickedModelRules(chat('claude-opus-5-6', { messages })).messages).toBe(messages)
  })

  it('the key test keeps its one token', () => {
    expect(applyPickedModelRules(chat('claude-opus-5-6', { max_tokens: 1 }), { room: false }).max_tokens).toBe(1)
  })

  it('a newer version than we know is treated like the newest, an unreadable id is left alone', () => {
    for (const m of ['claude-opus-5-7', 'claude-sonnet-6', 'claude-haiku-6', 'claude-fable-6-1-20270301']) {
      expect(pickedModelTraits(m), m).toEqual({ thinking: 'always', forcedTool: false })
    }
    const odd = chat('claude-next-preview', { temperature: 1 })
    expect(applyPickedModelRules(structuredClone(odd))).toEqual(odd)
  })
})
