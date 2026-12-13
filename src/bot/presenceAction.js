// src/bot/presenceAction.js — the companion's presence-line action (the
// `action` lifecycle main forwards over bot:action).
//
// 261213: while a DST world is held (the game is paused) the line reads
// "game paused" and wins over the loop's own actions, which can still start
// or drain during the hold. On release the loop's latest action (or none)
// comes back, so a command that survived the pause keeps its verb.

export const WORLD_PAUSED_ACTION = 'world_paused'

/** @param {(name: string|null, args?: Record<string, unknown>) => void} emit */
export function createPresenceAction(emit) {
  let last = { name: null, args: undefined }
  let held = false
  const send = (name, args) => { try { emit(name, args) } catch {} }
  return {
    /** The loop started a world action (name) or drained to idle (null). */
    action(name, args) {
      last = { name: name ?? null, args }
      if (!held) send(last.name, last.args)
    },
    /** The runtime held (true) or released (false) the brain for a paused world. */
    hold(next) {
      next = next === true
      if (next === held) return
      held = next
      if (held) send(WORLD_PAUSED_ACTION)
      else send(last.name, last.args)
    },
  }
}
