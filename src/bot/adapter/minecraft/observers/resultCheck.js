// src/bot/adapter/minecraft/observers/resultCheck.js — did the bag agree with
// what placeBlock / craft / give reported? (261216, T701)
//
// Why: "false status claims" had no field number. The 12-15 placeBlock bug
// ("placed crafting_table" while the held block went down and the table
// stayed in her bag) is a result string the server state contradicts. This
// compares her bag before the action with her bag after it and counts, per
// session, how often a success claim did not match (brain/actionStats.js
// noteResultCheck -> mc_session_actions action_result_*). Telemetry only:
// the action's result and behaviour are never touched, and nothing here
// leaves the process except a kind and a boolean.
//
// Checks (each only on a success claim, with a live inventory):
//   place  "placed X ...": the bag must hold fewer X than before. Skipped in
//          creative (placing there does not use the item), and when no X was
//          in the bag at the start (it was still landing from a craft).
//   craft  "crafted N X ...": the bag must hold at least N more X than before.
//   give   "gave N X to ...; you have L X left": once the slot updates settle
//          (up to 1.5 s), the bag must hold at most L X. A toss the server
//          refused comes back into the bag after the action returned.
// Known noise: an item of the same name picked up during the action (a walk
// over loose drops) can hide a place or craft mismatch, or invent a place one.
import { liveInventoryItems, hasLiveInventory, waitInventoryQuiet } from './liveInventory.js'

/** Registry action name -> check kind (actionStats RESULT_CHECK_KINDS). */
export const RESULT_CHECK_ACTIONS = Object.freeze({ placeBlock: 'place', craft: 'craft', give: 'give' })

const GIVE_SETTLE = { quietMs: 250, minMs: 300, maxMs: 1500 }

/** Item name -> count in her bag right now (the open window's view when one is open). */
export function bagCounts(bot) {
  const out = new Map()
  for (const it of liveInventoryItems(bot)) {
    if (!it || typeof it.name !== 'string') continue
    out.set(it.name, (out.get(it.name) ?? 0) + (Number(it.count) || 0))
  }
  return out
}

/**
 * What a result string claims, or null when it claims no success this
 * module checks. Pure.
 * @returns {{ kind: 'place'|'craft'|'give', item: string, n?: number, left?: number } | null}
 */
export function claimedResult(kind, result) {
  if (typeof result !== 'string') return null
  if (kind === 'place') {
    const m = /^placed ([a-z0-9_]+) /.exec(result)
    return m ? { kind, item: m[1] } : null
  }
  if (kind === 'craft') {
    const m = /^crafted (\d+) ([a-z0-9_]+)/.exec(result)
    return m && Number(m[1]) > 0 ? { kind, item: m[2], n: Number(m[1]) } : null
  }
  if (kind === 'give') {
    const m = /^gave (\d+) ([a-z0-9_]+) to [\s\S]*?; you have (\d+) \2 left/.exec(result)
    return m && Number(m[1]) > 0 ? { kind, item: m[2], n: Number(m[1]), left: Number(m[3]) } : null
  }
  return null
}

/**
 * True when the bag after the action contradicts the claim, false when it
 * agrees, null when it cannot tell (a place whose item was not in the bag
 * when the action started: it was still landing from the craft before). Pure.
 */
export function claimMismatch(claim, before, after) {
  const was = before?.get(claim.item) ?? 0
  const now = after?.get(claim.item) ?? 0
  if (claim.kind === 'place') return was === 0 ? null : now >= was
  if (claim.kind === 'craft') return now - was < claim.n
  if (claim.kind === 'give') return now > claim.left
  return false
}

/**
 * Check one settled action. `before` = bagCounts at the action's start (null
 * when it was not taken). `stillCurrent()` = no other action started since
 * (the give check waits for the slot updates, and a new action's own bag
 * changes would blur it, so it is skipped then). Never throws, never awaits
 * on the caller's path: the give check runs in the background.
 * @param {{ bot: any, name: string, result: unknown, before: Map<string, number>|null,
 *   stats: { noteResultCheck: (kind: string, mismatch: boolean) => void } | null | undefined,
 *   stillCurrent?: () => boolean }} o
 */
export function checkActionResult({ bot, name, result, before, stats, stillCurrent = () => true }) {
  try {
    const kind = RESULT_CHECK_ACTIONS[name]
    if (!kind || !before || !stats || !hasLiveInventory(bot)) return
    const claim = claimedResult(kind, result)
    if (!claim) return
    if (kind === 'place' && bot?.game?.gameMode === 'creative') return
    if (kind !== 'give') {
      // place and craft already wait for the slot updates before they report.
      const m = claimMismatch(claim, before, bagCounts(bot))
      if (m !== null) stats.noteResultCheck(kind, m)
      return
    }
    void waitInventoryQuiet(bot, GIVE_SETTLE).then((r) => {
      if (r === 'aborted' || !stillCurrent()) return
      stats.noteResultCheck(kind, claimMismatch(claim, before, bagCounts(bot)))
    }).catch(() => {})
  } catch { /* telemetry never breaks an action */ }
}
