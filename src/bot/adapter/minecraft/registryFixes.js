// src/bot/adapter/minecraft/registryFixes.js — correct the tool speed table
// (registry.materials) that prismarine-block's digTime reads.
//
// 261111 (user feedback ae9a758e, on Minecraft 26.3): two data faults made
// the dig tool choice (toolSelect.js) and mineflayer's own dig timing wrong.
//
//  1. Our 26.3 backport (patches/minecraft-data+3.114.0.patch) points 26.3's
//     materials at pc/26.2. materials.json is keyed by numeric item id, and
//     26.3 renumbered items (wooden_pickaxe is 941 in 26.2 and 1027 in 26.3),
//     so on 26.3 the pickaxe row named poplar_fence_gate, detector_rail,
//     minecart and so on. No tool counted as the right tool: every pickaxe
//     dug stone in 2300ms (hand speed with harvest) and the choice between
//     tools was arbitrary.
//  2. minecraft-data lists every copper tool (1.21.9+) with speed 1, the hand
//     speed. In the game copper tools mine at 5, between stone (4) and iron
//     (6), so a wooden pickaxe was preferred over a copper one.
//
// The fix builds a corrected copy and assigns it to registry.materials (a
// plain writable property), so the require-cached JSON other versions share
// is never mutated. Idempotent.

const COPPER_TOOL_SPEED = 5
const TOOL_KINDS = ['pickaxe', 'axe', 'shovel', 'hoe', 'sword']
const PROBE_TABLE = 'mineable/pickaxe'
const SOURCE_SCAN = 8

function alignedWith(items, table) {
  const ids = Object.keys(table ?? {})
  return ids.length > 0 && ids.every((id) => /_pickaxe$/.test(items?.[id]?.name ?? ''))
}

/**
 * The item list materials.json was numbered against, when it is not the
 * registry's own: the newest known version that loads the very same
 * materials object and whose item ids name pickaxes in the pickaxe row.
 */
function sourceItems(registry, mcDataLib) {
  const mats = registry.materials
  const known = mcDataLib?.supportedVersions?.pc ?? []
  for (const v of known.slice(-SOURCE_SCAN).reverse()) {
    let data = null
    try { data = mcDataLib(v) } catch { data = null }
    if (!data) continue
    let same = false
    try { same = data.materials === mats } catch { same = false }
    if (same && alignedWith(data.items, mats[PROBE_TABLE])) return data.items
  }
  return null
}

/**
 * Fix registry.materials in place on the registry (new object). Returns
 * {remapped, copper, tierRows}: how many ids were renumbered, how many
 * copper entries were raised to the copper speed, and how many tier-tag
 * materials (incorrect_for_*_tool) now read the pickaxe row.
 * @param {object} registry  bot.registry
 * @param {Function} [mcDataLib]  the minecraft-data module (for the remap)
 */
export function fixToolMaterials(registry, mcDataLib) {
  const result = { remapped: 0, copper: 0, tierRows: 0 }
  const mats = registry?.materials
  const items = registry?.items
  const byName = registry?.itemsByName
  if (!mats || !items || !byName || registry._seiMaterialsFixed) return result

  let src = null
  if (mats[PROBE_TABLE] && !alignedWith(items, mats[PROBE_TABLE])) src = sourceItems(registry, mcDataLib)

  const out = {}
  for (const [key, table] of Object.entries(mats)) {
    if (!table || typeof table !== 'object') { out[key] = table; continue }
    const next = {}
    for (const [id, speed] of Object.entries(table)) {
      if (src) {
        const name = src[id]?.name
        const cur = name ? byName[name]?.id : null
        if (cur == null) continue
        next[cur] = speed
        if (String(cur) !== id) result.remapped++
      } else {
        next[id] = speed
      }
    }
    out[key] = next
  }

  for (const kind of TOOL_KINDS) {
    const copper = byName[`copper_${kind}`]?.id
    const stone = byName[`stone_${kind}`]?.id
    if (copper == null || stone == null) continue
    for (const table of Object.values(out)) {
      if (!table || typeof table !== 'object') continue
      if (table[copper] === 1 && table[stone] === 4) { table[copper] = COPPER_TOOL_SPEED; result.copper++ }
    }
  }

  // 261214 (pass 84): from 1.20.5 on, minecraft-data gives every block that
  // needs a stone pickaxe or better (iron, gold, diamond, copper, redstone and
  // lapis ores, obsidian, metal blocks: 108 blocks on 1.21.11) the material
  // `incorrect_for_wooden_tool`, a tier tag, not a tool row: its table lists
  // only the wooden shovel/pickaxe/axe/hoe at speed 2. So any other pickaxe
  // counted as no tool at all, and iron_ore took 4.5 s with a stone pickaxe
  // (vanilla 1.15 s; neutral QA 12-14, which also left underwater iron, 5x
  // slower again, unfinished). In the game these blocks are all
  // mineable/pickaxe: every pickaxe mines them at its own speed, and the tier
  // only decides the drop (canHarvest, from harvestTools, already right). A
  // wrong-tier pickaxe still gets its speed but the /100 no-drop divisor,
  // exactly as prismarine-block computes it with the pickaxe row.
  // The server accepts a break at 70% of the vanilla progress, so this
  // timing is never early for it.
  const pickRow = out[PROBE_TABLE]
  if (pickRow && typeof pickRow === 'object') {
    const tierMaterials = new Set()
    for (const b of blockList(registry)) {
      if (typeof b?.material === 'string' && /^incorrect_for_[a-z]+_tool$/.test(b.material)) tierMaterials.add(b.material)
    }
    for (const key of tierMaterials) {
      if (!pickaxeBlocksOnly(registry, key)) continue
      out[key] = { ...pickRow }
      result.tierRows++
    }
  }

  registry.materials = out
  registry._seiMaterialsFixed = true
  return result
}

function blockList(registry) {
  if (Array.isArray(registry?.blocksArray)) return registry.blocksArray
  return Object.values(registry?.blocks ?? {})
}

// Every block with this material is dug by pickaxes only (or by anything:
// no harvestTools), so the pickaxe row is the right speed table for it.
function pickaxeBlocksOnly(registry, material) {
  for (const b of blockList(registry)) {
    if (b?.material !== material || !b.harvestTools) continue
    for (const id of Object.keys(b.harvestTools)) {
      if (!/_pickaxe$/.test(registry.items?.[id]?.name ?? '')) return false
    }
  }
  return true
}
