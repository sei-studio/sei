// /v1/responses with the player's own OpenAI key (261231, issue #65), for the
// models openaiRoute.js sends there. The events are read by responsesWire.js,
// the module the ChatGPT plan uses. What differs from the plan:
//   - tools go flat and a forced tool by name, as in OpenAI's function calling
//     guide (the plan route wants one namespace);
//   - `max_output_tokens` is sent;
//   - the system text is a developer message at the start of `input`. From
//     GPT-6.2 on, `instructions` are placed AFTER the input and billed at the
//     full price on every request; a developer message in front is cached
//     (docs/guides/prompt-caching);
//   - failures read "openai API <status>: <body>" like every own-key answer, so
//     wrong key, no credit, rate limit and model gone keep their texts.

import { anthropicToResponsesInput, flattenInstructions, forcedToolNote, functionTools, streamErrorStatus, streamResponses } from './responsesWire.js'
import { reasoningHeadroom } from './openaiReasoning.js'
import { ownKeyHttpError } from './openaiRoute.js'

/**
 * @param {{model: string, system?: any, messages: any[], tools?: any[],
 *   toolChoice?: {name: string} | null, effort: string | null, noStream?: boolean, maxTokens?: number}} p
 * @returns {Record<string, any>}
 */
export function buildOwnKeyResponsesBody({ model, system, messages, tools, toolChoice, effort, noStream, maxTokens }) {
  const text = flattenInstructions(system) + (toolChoice ? forcedToolNote(toolChoice.name) : '')
  const visible = typeof maxTokens === 'number' && maxTokens > 0 ? maxTokens : 1024
  const fns = Array.isArray(tools) ? functionTools(tools) : []
  return {
    model,
    input: [
      ...(text ? [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }] : []),
      ...anthropicToResponsesInput(messages, { namespace: null }),
    ],
    store: false,
    stream: !noStream,
    max_output_tokens: visible + reasoningHeadroom(effort),
    ...(effort ? { reasoning: { effort } } : {}),
    ...(fns.length ? { tools: fns } : {}),
    ...(fns.length && toolChoice ? { tool_choice: { type: 'function', name: toolChoice.name } } : {}),
  }
}

/** Cache writes have their own price from GPT-5.6 on and are part of `input_tokens`. */
export function ownKeyResponsesUsage(usage) {
  const n = (v) => Number(v) || 0
  const read = n(usage?.input_tokens_details?.cached_tokens)
  const write = n(usage?.input_tokens_details?.cache_write_tokens)
  return {
    input_tokens: Math.max(0, n(usage?.input_tokens) - read - write),
    output_tokens: n(usage?.output_tokens),
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
  }
}

const DIALECT = {
  /** @param {any} resp */
  async httpError(resp) {
    return Object.assign(ownKeyHttpError('openai', resp.status, await resp.text().catch(() => '')), { headers: resp.headers })
  },
  /** An error event inside a 200: what it would have been as an HTTP answer. */
  streamError(error) {
    const status = streamErrorStatus(error) ?? (error?.code === 'insufficient_quota' ? 429 : error?.code === 'invalid_prompt' ? 400 : 500)
    return new Error(`openai API ${status}: ${JSON.stringify({ error }).slice(0, 500)}`)
  },
  interrupted: () => new Error('openai connection error: the answer stopped before it was complete'),
  connectionError: (err) => err,
  usage: ownKeyResponsesUsage,
}

/** One request. `opts` as in streamResponses, without url, token and dialect. */
export function streamOwnKeyResponses(baseURL, apiKey, opts) {
  return streamResponses({ ...opts, url: `${baseURL.replace(/\/+$/, '')}/responses`, token: apiKey, dialect: DIALECT })
}
