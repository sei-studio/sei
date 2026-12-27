// Switches for a paired prompt comparison (T848). Everything here is off in
// the app and only a test hook turns it on; with all of it off a request is
// byte for byte what it was without this file.
//
//   toolListOnce  the Anthropic system prompt leaves out its prose copy of
//                 the tool list. The tools array of the same request carries
//                 every name and description word for word.
const SHIPPED = Object.freeze({ toolListOnce: false })
let variant = SHIPPED

/** The switches as they are now. Read where a request or a turn is built. */
export function promptVariant() {
  return variant
}

/** Test hook; no argument puts everything back to off. */
export function __setPromptVariant(v = {}) {
  variant = Object.freeze({ ...SHIPPED, ...v })
}
