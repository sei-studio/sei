// Retired provider model ids (261221, T759).
//
// Google stopped serving the Gemini 1.x / 2.0 / 2.5 ids to new API users:
// generateContent answers 404 "This model models/gemini-2.5-flash is no
// longer available to new users. Please update your code to use
// models/gemini-3.5-flash-lite ...". Sei's own Gemini default WAS
// gemini-2.5-flash, and onboarding writes the picked model into
// provider_config, so the users who took the default carry the dead id in
// their config (35 of 76 active Gemini own-key users hit it in 30 days, with
// zero successful replies). Changing the default alone cannot reach them.
//
// So the id is mapped when a provider is BUILT (main: src/main/llm/index.ts
// and llmInitSection.ts; bot: geminiProvider.js, openaiCompatProvider.js), never written back to the
// player's settings: a stored retired id runs the current default instead.
// The Playtime model list hides the same ids (src/main/llm/listModels.ts).
//
// Pure and dependency-free so the bot (raw ESM), main (bundled) and the tests
// share one table. The replacements mirror DEFAULT_MODELS in
// src/shared/llmCatalog.ts (src/bot/llmCatalogSync.test.js pins them).
//
// 261227: Anthropic ids too. Until then app chat ran Haiku whatever was
// picked, so a stored Claude 3 / Sonnet 4.5 did no harm there; now that chat
// runs the pick, it would answer 404. List: Anthropic's model deprecations
// page, read 2026-12-27. Claude Opus 4.5 follows on 2027-01-22.
//
// 261231 (T898): OpenAI, Groq, Cerebras, DeepSeek, Together and Fireworks, by
// exact id and shutdown date (SHUTDOWNS). Sei's defaults for five of them were
// dead: gpt-5-mini went off on 2026-12-11. An id runs as picked until its
// date. A base URL that is not the provider's own is never mapped, for any
// provider: that server decides itself what it calls its models.
//
// The player pays, so a replacement may not cost more than the model it stands
// in for, by the provider's list prices for input, cached input and output
// (product call 261231). Where the one the provider names does, the id runs a
// cheaper living model instead. A dearer one stays only where the provider has
// nothing cheaper of the same kind; those rows say so.

/** The model a retired Gemini id runs as. Mirrors DEFAULT_MODELS.gemini. */
export const GEMINI_REPLACEMENT_MODEL = 'gemini-3.5-flash-lite'

/** The model a retired Claude id runs as. Mirrors DEFAULT_MODELS.anthropic. */
export const ANTHROPIC_REPLACEMENT_MODEL = 'claude-haiku-5-5'

const RETIRED_ANTHROPIC_RE = /^claude-(?:instant|[123])(?:[-.]|$)|^claude-(?:sonnet-4(?:-[05])?|opus-4(?:-[01])?)(?:-\d{8})?$/i

// Every Gemini 1.0 / 1.5 / 2.0 / 2.5 id (chat, -lite, -pro, dated previews,
// -latest suffixes, and the 2.5 TTS / image / audio variants, which cannot
// run a companion turn either), plus the unversioned 1.0 names. Except
// gemini-2.5-flash-lite: Google still serves it to keys that used Gemini 2.5
// before, "until further notice" (deprecations page, read 2026-12-31), and it is
// cheaper than anything newer. Other keys read that it isn't available.
const RETIRED_GEMINI_RE = /^(?:models\/)?gemini-(?!2\.5-flash-lite$)(?:1\.0|1\.5|2\.0|2\.5)(?:-|$)|^(?:models\/)?gemini-pro(?:-vision)?$/i

// The small and the 1.0 ids cost less than the default, so they run the cheapest
// model a new key gets, until its shutdown date. (For the small ones that is
// still dearer; nothing cheaper is left.)
const SMALL_GEMINI_RE = /^(?:models\/)?gemini-(?:1\.0-|1\.5-flash|2\.0-flash|2\.5-flash-lite|pro)/i
const SMALL_GEMINI_REPLACEMENT = 'gemini-3.1-flash-lite'
const SMALL_GEMINI_UNTIL = Date.parse('2027-05-07')

// Rows are [shutdown date, replacement, ids]. The replacement is the one the
// provider names for that id (where that one is gone too, the one named for it)
// unless it costs more, see above. Chat models only. Read 2026-12-31:
//   openai    developers.openai.com/api/docs/deprecations
//   groq      console.groq.com/docs/deprecations
//   cerebras  inference-docs.cerebras.ai/support/deprecation
//   deepseek  api-docs.deepseek.com/updates
//   together  docs.together.ai/docs/deprecations; names none for this id, so
//             it runs Sei's default
//   fireworks fireworks.ai/models/fireworks/llama-v3p1-70b-instruct says
//             "Serverless: Not supported"; no date or replacement is given
// Ids with no named replacement (Cerebras zai-glm-4.7, Groq compound) stay as
// they are: the player reads that the model isn't available and where to pick
// another one.
/** @type {Record<string, [string, string, string][]>} */
const SHUTDOWNS = {
  openai: [
    ['2027-04-01', 'gpt-6.1-terra', 'gpt-5.1 gpt-5.1-2025-11-13 gpt-5.3-codex'],
    ['2027-04-01', 'gpt-6-luna', 'gpt-5.4-nano gpt-5.4-nano-2026-03-17'],
    ['2027-01-14', 'gpt-6-luna', 'gpt-4o gpt-4o-2024-08-06 gpt-4o-2024-11-20 gpt-4o-mini gpt-4o-mini-2024-07-18 gpt-4.1 gpt-4.1-2025-04-14 gpt-4.1-mini gpt-4.1-mini-2025-04-14'],
    ['2026-12-11', 'gpt-6.2-sol', 'gpt-5-pro gpt-5-pro-2025-10-06 o3-pro o3-pro-2025-06-10'],
    ['2026-12-11', 'gpt-6.1-terra', 'gpt-5 gpt-5-2025-08-07 o3 o3-2025-04-16'],
    ['2026-12-11', 'gpt-6-luna', 'gpt-5-mini gpt-5-mini-2025-08-07'],
    ['2026-12-11', 'gpt-6-luna', 'gpt-5-nano gpt-5-nano-2025-08-07'], // dearer, nothing cheaper
    ['2026-10-23', 'gpt-5.6-sol', 'gpt-4 gpt-4-0613 gpt-4-1106-preview gpt-4-turbo gpt-4-turbo-2024-04-09 o1 o1-2024-12-17 o1-pro o1-pro-2025-03-19'],
    ['2026-10-23', 'gpt-6.1-terra', 'gpt-4o-2024-05-13'],
    ['2026-10-23', 'gpt-6-luna', 'gpt-3.5-turbo gpt-3.5-turbo-0125 o3-mini o3-mini-2025-01-31 o4-mini o4-mini-2025-04-16'],
    ['2026-10-23', 'gpt-6-luna', 'gpt-4.1-nano gpt-4.1-nano-2025-04-14'], // dearer, nothing cheaper
    ['2026-08-10', 'gpt-6.1-terra', 'gpt-5.2-chat-latest gpt-5.3-chat-latest'],
    ['2026-07-23', 'gpt-6.1-terra', 'gpt-5-chat-latest gpt-5.1-chat-latest gpt-5-codex gpt-5.1-codex gpt-5.1-codex-max gpt-5.2-codex'],
    ['2026-07-23', 'gpt-6-luna', 'gpt-5.1-codex-mini'],
  ],
  groq: [
    ['2026-09-14', 'qwen/qwen3.8-27b', 'qwen/qwen3.6-27b'], // dearer, the only one there that sees pictures
    ['2026-08-16', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile llama3-70b-8192 deepseek-r1-distill-llama-70b'],
    ['2026-08-16', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant llama3-8b-8192 gemma2-9b-it'], // dearer, nothing cheaper
    ['2026-07-17', 'openai/gpt-oss-120b', 'mistral-saba-24b moonshotai/kimi-k2-instruct moonshotai/kimi-k2-instruct-0905'],
    ['2026-07-17', 'openai/gpt-oss-20b', 'qwen/qwen3-32b qwen-qwq-32b meta-llama/llama-4-maverick-17b-128e-instruct'],
    ['2026-07-17', 'openai/gpt-oss-20b', 'meta-llama/llama-4-scout-17b-16e-instruct'], // dearer, nothing cheaper
  ],
  cerebras: [
    ['2026-09-03', 'qwen-3.8-27b', 'gemma-4-31b'],
    ['2026-05-27', 'gpt-oss-120b', 'llama3.1-8b'], // dearer, nothing cheaper
    ['2026-05-27', 'gpt-oss-120b', 'qwen-3-235b-a22b-instruct-2507 qwen-3-235b-a22b qwen-3-235b-a22b-thinking-2507'],
    ['2026-02-16', 'gpt-oss-120b', 'llama-3.3-70b llama3.1-70b qwen-3-32b deepseek-r1-distill-llama-70b llama-4-scout-17b-16e-instruct'],
    ['2026-02-16', 'gpt-oss-120b', 'llama-4-maverick-17b-128e-instruct'], // dearer, nothing cheaper
  ],
  deepseek: [['2026-07-24', 'deepseek-v4-flash', 'deepseek-chat deepseek-reasoner']], // dearer, nothing cheaper
  together: [['2026-10-22', 'zai-org/GLM-5.3-Flash', 'meta-llama/Llama-3.3-70B-Instruct-Turbo']],
  fireworks: [['2026-12-31', 'accounts/fireworks/models/glm-5p3-flash', 'accounts/fireworks/models/llama-v3p1-70b-instruct']],
}

/** @type {Map<string, { from: number, to: string }>} */
const BY_ID = new Map()
for (const [kind, rows] of Object.entries(SHUTDOWNS)) {
  for (const [date, to, ids] of rows) {
    for (const id of ids.split(' ')) BY_ID.set(`${kind}:${id.toLowerCase()}`, { from: Date.parse(date), to })
  }
}

/** The providers' own API hosts (regional ones such as eu.api.openai.com end the same). */
const OWN_HOSTS = {
  gemini: 'generativelanguage.googleapis.com',
  openai: 'api.openai.com',
  groq: 'api.groq.com',
  cerebras: 'api.cerebras.ai',
  deepseek: 'api.deepseek.com',
  together: 'api.together.xyz',
  fireworks: 'api.fireworks.ai',
}

function isCustomAddress(kind, baseURL) {
  // No request to Anthropic uses the config's address, so one left there counts for nothing.
  if (!baseURL || kind === 'anthropic') return false
  try {
    const host = new URL(baseURL).hostname
    const own = OWN_HOSTS[kind]
    return host !== own && !host.endsWith(`.${own}`)
  } catch {
    return true
  }
}

/**
 * @typedef {object} RetirementContext
 * @property {string | null} [baseURL] the address the request goes to; leave out for the provider's own
 * @property {number} [now] test seam, epoch ms
 */

/**
 * The model a retired id runs as, or null when `model` is not retired.
 * @param {string | null | undefined} kind
 * @param {string | null | undefined} model
 * @param {RetirementContext} [ctx]
 * @returns {string | null}
 */
function replacementFor(kind, model, { baseURL, now = Date.now() } = {}) {
  if (typeof model !== 'string' || typeof kind !== 'string' || isCustomAddress(kind, baseURL)) return null
  const id = model.trim()
  if (kind === 'gemini') {
    if (!RETIRED_GEMINI_RE.test(id)) return null
    return SMALL_GEMINI_RE.test(id) && now < SMALL_GEMINI_UNTIL ? SMALL_GEMINI_REPLACEMENT : GEMINI_REPLACEMENT_MODEL
  }
  if (kind === 'anthropic') return RETIRED_ANTHROPIC_RE.test(id) ? ANTHROPIC_REPLACEMENT_MODEL : null
  const hit = BY_ID.get(`${kind}:${id.toLowerCase()}`)
  return hit && now >= hit.from ? hit.to : null
}

/**
 * True when `model` is an id provider `kind` no longer serves.
 * @param {string | null | undefined} kind
 * @param {string | null | undefined} model
 * @param {RetirementContext} [ctx]
 */
export function isRetiredModel(kind, model, ctx) {
  return replacementFor(kind, model, ctx) !== null
}

/**
 * The model to actually run: `model` itself, or the replacement when it is
 * retired. `retiredFrom` is the stored id when a mapping happened (for the
 * log line and analytics), else null.
 * @param {string | null | undefined} kind
 * @param {string} model
 * @param {RetirementContext} [ctx]
 * @returns {{ model: string, retiredFrom: string | null }}
 */
export function resolveRetiredModel(kind, model, ctx) {
  const to = replacementFor(kind, model, ctx)
  return to === null ? { model, retiredFrom: null } : { model: to, retiredFrom: model }
}

const logged = new Set()

/**
 * resolveRetiredModel plus one log line per process per stored id when a
 * mapping happens (providers are rebuilt per call in main, so the log would
 * otherwise repeat on every turn).
 * @param {string | null | undefined} kind
 * @param {string} model
 * @param {(line: string) => void} [log]
 * @param {RetirementContext} [ctx]
 * @returns {string}
 */
export function mapRetiredModel(kind, model, log = (line) => console.warn(line), ctx) {
  const r = resolveRetiredModel(kind, model, ctx)
  if (r.retiredFrom !== null) {
    const key = `${kind}:${r.retiredFrom}`
    if (!logged.has(key)) {
      logged.add(key)
      try {
        log(`[llm] ${kind} model '${r.retiredFrom}' is retired by the provider; running '${r.model}' instead`)
      } catch {
        /* logging is best effort */
      }
    }
  }
  return r.model
}

/** Test seam: forget which mappings were logged. */
export function _resetRetiredModelLogForTests() {
  logged.clear()
}
