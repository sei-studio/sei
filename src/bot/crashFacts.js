// src/bot/crashFacts.js — what an error was, without what it said (T915).
//
// Sent with a BOT_CRASH lifecycle error. Main checks every value against a
// closed list before any of it reaches analytics (src/main/crashCause.ts), so
// this stays local: the error's class and code, and what was being done.

/**
 * @param {unknown} err
 * @param {'module_load'|'config_parse'|'persona_missing'} [kind] what failed,
 *   when the caller knows; an errno on the error still wins.
 */
export function crashFacts(err, kind) {
  const e = err && typeof err === 'object' ? err : {}
  const code = typeof e.code === 'string' ? e.code : typeof e.cause?.code === 'string' ? e.cause.code : null
  const name = typeof e.name === 'string' ? e.name : null
  const message = typeof e.message === 'string' ? e.message : ''
  const k = kind ?? (name === 'SyntaxError' ? (/\bJSON\b/.test(message) ? 'json_parse' : 'module_load') : null)
  return { ...(k ? { kind: k } : {}), ...(name ? { name } : {}), ...(code ? { code } : {}) }
}
