// src/bot/adapter/dontstarve/danger.js: plain facts for a fight turn
// (T767, DST nightly 261221).
//
// The nightly's unarmed hound fights (4/5 ended with no hit landed) showed
// the brain choosing between "fight" and "run" without the facts that decide
// it: she had no weapon, she carried the makings of an axe, and a hound runs
// faster than she does, so running never ended the chase. Helper 0.3.8 sends
// `faster` on the hit; the weapon facts come from the observation.

const AXE = { twigs: 1, flint: 1 }

function countOf(self, prefab) {
  let n = 0
  for (const it of [...(self?.inv ?? []), ...(self?.pack ?? []), ...Object.values(self?.equip ?? {})]) {
    if (it?.prefab === prefab) n += it.qty ?? 1
  }
  return n
}

/**
 * @param {object} [state]  the observation state (protocol.js)
 * @returns {{ armed: boolean, axeMakings: boolean }|null}  null without a self block
 */
export function weaponFacts(state) {
  const self = state?.self
  if (!self) return null
  const all = [...(self.inv ?? []), ...(self.pack ?? []), ...Object.values(self.equip ?? {})]
  const armed = all.some((it) => Array.isArray(it?.flags) && it.flags.includes('weapon'))
  const axeMakings = !armed && Object.entries(AXE).every(([p, n]) => countOf(self, p) >= n)
  return { armed, axeMakings }
}

// Carried things that light her (sei/reflexes.lua LIGHT_ITEMS + Willow's lighter).
const LIGHT_ITEMS = new Set(['torch', 'lantern', 'minerhat', 'lighter'])

/**
 * T767: the light she has for the dark (nightly 261221: 9 of 11 deaths were
 * in the caves with no light, after a moved turn that only said "stay close
 * to a light"). A light she carries, or the makings of a torch (her body
 * crafts and lights one itself, mod 0.3.0 habits).
 * @param {object} [state]
 * @returns {{ hasLight: boolean, torchMakings: boolean, needGrass: number, needTwigs: number }|null}
 */
export function lightFacts(state) {
  const self = state?.self
  if (!self) return null
  const all = [...(self.inv ?? []), ...(self.pack ?? []), ...Object.values(self.equip ?? {})]
  const hasLight = all.some((it) => LIGHT_ITEMS.has(it?.prefab))
  const needGrass = Math.max(0, 2 - countOf(self, 'cutgrass'))
  const needTwigs = Math.max(0, 2 - countOf(self, 'twigs'))
  return { hasLight, torchMakings: needGrass === 0 && needTwigs === 0, needGrass, needTwigs }
}
