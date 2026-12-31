// Which OpenAI endpoint an own-key request goes to (261231, issue #65).
//
// From OpenAI's docs, read 2026-12-31:
//   - "Starting with GPT-5.4, Chat Completions does not support tool calling
//     with `reasoning_effort` values other than `none`."
//     (docs/guides/migrate-to-responses)
//   - "Tool calling requires the Responses API." (model pages of gpt-6.1-sol
//     and gpt-6.1-terra; changelog for gpt-6-astra, gpt-6.2-astra, gpt-6.2-sol)
// Every Sei surface sends tools, so these models never answered. They now go
// to /v1/responses (openaiResponses.js). Older models keep /chat/completions
// and the exact request they had.
//
// A gateway (a base URL that is not OpenAI's) may have no /responses and keeps
// /chat/completions for every model.
//
// A model we do not know must not be dead again. When OpenAI's refusal names
// the effort (or says the model needs /v1/responses) the request is changed
// and sent again at once, and the change is kept for this model until the app
// closes. The steps only go forward and end, so a refusal is never repeated:
//   OpenAI:   /chat/completions -> /responses low -> no effort
//             /responses none -> low -> no effort
//   gateway:  effort as before -> none -> no effort
//
// Shared by the bot (openaiCompatProvider.js) and main (openaiCompat.ts);
// each process learns for itself.

import { bareModel, isOpenAIReasoningModel, openaiReasoningEffort } from './openaiReasoning.js'

/** @typedef {{ api: 'chat' | 'responses', effort: string | null }} OpenAIRoute */

/** OpenAI's own address, regional ones (eu.api.openai.com) included. */
export function isOpenAIAddress(baseURL) {
  try {
    return /(^|\.)api\.openai\.com$/.test(new URL(baseURL).hostname)
  } catch {
    return false
  }
}

/** True for a model whose tool calls need /v1/responses: gpt-5.4 and later, and every -pro, -codex and -cyber model. */
export function needsResponsesApi(model) {
  if (!isOpenAIReasoningModel(model)) return false
  const m = bareModel(model)
  if (/-(pro|codex|cyber)(-|$)/.test(m)) return true
  const v = /^gpt-(\d+)(?:\.(\d+))?/.exec(m)
  return !!v && (Number(v[1]) > 5 || (Number(v[1]) === 5 && Number(v[2] ?? 0) >= 4))
}

/**
 * The lowest reasoning effort the model's page lists, so a spoken line is
 * quick. The -pro models start at `medium`. A model not named here gets `low`,
 * which every other page from gpt-5.4 on lists.
 */
export function responsesEffort(model) {
  const m = bareModel(model)
  if (/-pro(-|$)/.test(m)) return 'medium'
  if (/-(codex|cyber)(-|$)/.test(m)) return 'low'
  return /^gpt-(5\.[456]|6-luna|6-sol|6\.1-terra)(-|$)/.test(m) ? 'none' : 'low'
}

/** What a refusal taught us: `${baseURL}|${model}` -> route. */
const learned = new Map()
export const _resetOpenAIRoutesForTests = () => learned.clear()

/**
 * @param {string} kind
 * @param {string} baseURL
 * @param {string} model
 * @returns {OpenAIRoute}
 */
export function openaiRoute(kind, baseURL, model) {
  const known = kind === 'openai' && learned.get(`${baseURL}|${model}`)
  if (known) return known
  return kind === 'openai' && isOpenAIAddress(baseURL) && needsResponsesApi(model)
    ? { api: 'responses', effort: responsesEffort(model) }
    : { api: 'chat', effort: openaiReasoningEffort(kind, model) }
}

/** The route to try after this refusal, or null when another request would not help. */
export function nextOpenAIRoute(route, baseURL, err) {
  const status = err?.httpStatus
  if (status !== 400 && status !== 404) return null
  const param = String(err.param ?? '')
  const text = String(err.message ?? '')
  const effort = status === 400 && (/^reasoning([._]effort)?$/.test(param) || /reasoning[._]effort/.test(text))
  if (route.api === 'responses' || !isOpenAIAddress(baseURL)) {
    if (!effort || !route.effort) return null
    if (route.api === 'chat') return { api: 'chat', effort: route.effort === 'none' ? null : 'none' }
    return { api: 'responses', effort: route.effort === 'none' ? 'low' : null }
  }
  // A reasoning model we took for an older one: it refuses these two fields.
  const oldShape = status === 400 && /^(max_tokens|stop)$/.test(param) && /unsupported|not supported/i.test(text)
  return effort || oldShape || /v1\/responses/.test(text) ? { api: 'responses', effort: 'low' } : null
}

/**
 * Send a request along the model's route; after a refusal that says how, along
 * the next one.
 * @template T
 * @param {string} kind
 * @param {string} baseURL
 * @param {string} model
 * @param {(route: OpenAIRoute) => Promise<T>} send
 * @returns {Promise<T>}
 */
export async function alongOpenAIRoute(kind, baseURL, model, send) {
  for (;;) {
    const route = openaiRoute(kind, baseURL, model)
    try {
      return await send(route)
    } catch (err) {
      if (kind !== 'openai') throw err
      const now = openaiRoute(kind, baseURL, model)
      // A request sent at the same time may have learned it already.
      if (now.api === route.api && now.effort === route.effort) {
        const next = nextOpenAIRoute(route, baseURL, err)
        if (!next) throw err
        learned.set(`${baseURL}|${model}`, next)
        console.warn(`[sei] openai model=${model} refused ${route.api}/${route.effort ?? 'default'}, now ${next.api}/${next.effort ?? 'default'}`)
      } else if (!nextOpenAIRoute(route, baseURL, err)) throw err
    }
  }
}

/**
 * The error for a refused own-key request, worded as it always was (the
 * classifiers read the status and the body from the message), plus what
 * nextOpenAIRoute needs from the whole body.
 * @param {string} kind
 * @param {number} status
 * @param {string} text
 */
export function ownKeyHttpError(kind, status, text) {
  let param = null
  try { param = JSON.parse(text)?.error?.param ?? null } catch { /* not JSON */ }
  return Object.assign(new Error(`${kind} API ${status}: ${text.slice(0, 500)}`), { httpStatus: status, param })
}
