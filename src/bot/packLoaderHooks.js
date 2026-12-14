/**
 * Module customization hooks for the game pack loader (260908). Installed by
 * packLoader.js, in-thread via `module.registerHooks()` (createSyncResolve,
 * 261214) or, on a runtime without it, via `module.register()` (initialize +
 * resolve), which runs them on Node's loader thread. So it must stay
 * self-contained (no imports from the rest of the bot).
 *
 * The one rule: a BARE specifier that normal resolution reports as not found
 * is retried with `parentURL` set to the pack root, so `import x from 'pkg'`
 * inside app code finds `<packRoot>/node_modules/pkg`. Relative and absolute
 * specifiers, and anything the app tree already satisfies, are untouched.
 */
let packParentURL = null

export async function initialize(data) {
  packParentURL = data && typeof data.parentURL === 'string' ? data.parentURL : null
}

/** Pure: is `specifier` a bare package specifier (not relative, absolute, or a URL)? */
export function isBareSpecifier(specifier) {
  if (typeof specifier !== 'string' || specifier === '') return false
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('\\')) return false
  if (/^[a-zA-Z]:[\\/]/.test(specifier)) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)) return false // node:, file:, data:, http:
  return true
}

/** Pure: should a failed resolve be retried from the pack root? */
function retryFromPack(parentURL, specifier, context, err) {
  return !!parentURL &&
    isBareSpecifier(specifier) &&
    !!err &&
    err.code === 'ERR_MODULE_NOT_FOUND' &&
    context.parentURL !== parentURL
}

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context)
  } catch (err) {
    if (!retryFromPack(packParentURL, specifier, context, err)) throw err
    return nextResolve(specifier, { ...context, parentURL: packParentURL })
  }
}

/**
 * The same rule as `resolve`, synchronous, for `module.registerHooks()`
 * (261214, summon speed). `module.register()` starts a loader thread (about
 * 90 ms) and sends every ESM resolve and load of the game runtime's graph
 * across it; in-thread hooks do neither. Sync hooks also see `require()`,
 * whose not-found code is MODULE_NOT_FOUND, so CJS keeps resolving exactly
 * as before (its pack fallback is NODE_PATH, see packLoader.js).
 */
export function createSyncResolve(parentURL) {
  return function resolveSync(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (!retryFromPack(parentURL, specifier, context, err)) throw err
      return nextResolve(specifier, { ...context, parentURL })
    }
  }
}
