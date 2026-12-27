// Switches for a paired prompt comparison (T848). Everything here is off in
// the app and only a test hook turns it on; with all of it off a request is
// byte for byte what it was without this file.
//
//   toolListOnce  the Anthropic system prompt leaves out its prose copy of
//                 the tool list. The tools array of the same request carries
//                 every name and description word for word.
//   rulesOnce     how to read the conversation, and the long form of when to
//                 remember() and setGoal, are told once in the loop's first
//                 turn, in the stored block above the memory and the goals,
//                 instead of again with every line of the player
//                 (promptLibrary.js STANDING_RULES says why these two).
const SHIPPED = Object.freeze({ toolListOnce: false, rulesOnce: false })
let variant = SHIPPED

/** The switches as they are now. Read where a request or a turn is built. */
export function promptVariant() {
  return variant
}

/** Test hook; no argument puts everything back to off. */
export function __setPromptVariant(v = {}) {
  variant = Object.freeze({ ...SHIPPED, ...v })
}
