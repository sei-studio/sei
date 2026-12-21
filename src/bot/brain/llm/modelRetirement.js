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
// and llmInitSection.ts; bot: geminiProvider.js), never written back to the
// player's settings: a stored retired id runs the current default instead.
// The Playtime model list hides the same ids (src/main/llm/listModels.ts).
//
// Pure and dependency-free so the bot (raw ESM), main (bundled) and the tests
// share one table. The replacement mirrors DEFAULT_MODELS.gemini in
// src/shared/llmCatalog.ts (src/bot/llmCatalogSync.test.js pins the two).

/** The model a retired Gemini id runs as. Mirrors DEFAULT_MODELS.gemini. */
export const GEMINI_REPLACEMENT_MODEL = 'gemini-3.5-flash-lite'

// Every Gemini 1.0 / 1.5 / 2.0 / 2.5 id (chat, -lite, -pro, dated previews,
// -latest suffixes, and the 2.5 TTS / image / audio variants, which cannot
// run a companion turn either), plus the unversioned 1.0 names.
const RETIRED_GEMINI_RE = /^(?:models\/)?gemini-(?:1\.0|1\.5|2\.0|2\.5)(?:-|$)|^(?:models\/)?gemini-pro(?:-vision)?$/i

/**
 * True when `model` is a retired id for provider `kind`. Only Gemini has a
 * table today.
 * @param {string | null | undefined} kind
 * @param {string | null | undefined} model
 */
export function isRetiredModel(kind, model) {
  if (kind !== 'gemini' || typeof model !== 'string') return false
  return RETIRED_GEMINI_RE.test(model.trim())
}

/**
 * The model to actually run: `model` itself, or the replacement when it is
 * retired. `retiredFrom` is the stored id when a mapping happened (for the
 * log line and analytics), else null.
 * @param {string | null | undefined} kind
 * @param {string} model
 * @returns {{ model: string, retiredFrom: string | null }}
 */
export function resolveRetiredModel(kind, model) {
  if (isRetiredModel(kind, model)) return { model: GEMINI_REPLACEMENT_MODEL, retiredFrom: model }
  return { model, retiredFrom: null }
}

const logged = new Set()

/**
 * resolveRetiredModel plus one log line per process per stored id when a
 * mapping happens (providers are rebuilt per call in main, so the log would
 * otherwise repeat on every turn).
 * @param {string | null | undefined} kind
 * @param {string} model
 * @param {(line: string) => void} [log]
 * @returns {string}
 */
export function mapRetiredModel(kind, model, log = (line) => console.warn(line)) {
  const r = resolveRetiredModel(kind, model)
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
