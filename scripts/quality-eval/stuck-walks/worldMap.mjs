// scripts/quality-eval/stuck-walks/worldMap.mjs: a map of the untouched world
// (every block state in one box), written once by survey.mjs and read back
// before every trial to prove the ground was put back.
//
// File: a JSON header line {box, seed, version}, then uint16 LE state ids in
// y, z, x order (x fastest).
import fs from 'node:fs'

export const sizeOf = (b) => (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1)
export const indexIn = (b, x, y, z) => ((y - b.y0) * (b.z1 - b.z0 + 1) + (z - b.z0)) * (b.x1 - b.x0 + 1) + (x - b.x0)
export const inside = (b, x, y, z) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 && z >= b.z0 && z <= b.z1

/** Read every state id in `box` from a mineflayer client. null = a chunk is not loaded. */
export function readBox(bot, box) {
  const out = new Uint16Array(sizeOf(box))
  let i = 0
  const sx = box.x1 - box.x0 + 1
  for (let cz = box.z0 >> 4; cz <= box.z1 >> 4; cz++) for (let cx = box.x0 >> 4; cx <= box.x1 >> 4; cx++) {
    const col = bot.world.getColumn(cx, cz)
    if (!col) return null
    const p = { x: 0, y: 0, z: 0 }
    const x0 = Math.max(box.x0, cx * 16), x1 = Math.min(box.x1, cx * 16 + 15)
    for (let y = box.y0; y <= box.y1; y++) for (let z = Math.max(box.z0, cz * 16); z <= Math.min(box.z1, cz * 16 + 15); z++) {
      i = indexIn(box, x0, y, z)
      p.y = y; p.z = z & 15
      for (let x = x0; x <= x1; x++) { p.x = x & 15; out[i++] = col.getBlockStateId(p) }
    }
  }
  return out.length === sx * (box.y1 - box.y0 + 1) * (box.z1 - box.z0 + 1) ? out : null
}

export function writeMap(file, { box, states, ...meta }) {
  fs.writeFileSync(file, Buffer.concat([Buffer.from(JSON.stringify({ box, ...meta }) + '\n'), Buffer.from(states.buffer, states.byteOffset, states.byteLength)]))
}

export function loadMap(file) {
  const buf = fs.readFileSync(file)
  const nl = buf.indexOf(10)
  const head = JSON.parse(buf.subarray(0, nl).toString())
  const states = new Uint16Array(sizeOf(head.box))
  Buffer.from(states.buffer).set(buf.subarray(nl + 1))
  return { ...head, states, at: (x, y, z) => (inside(head.box, x, y, z) ? states[indexIn(head.box, x, y, z)] : -1) }
}

/** Cells of `box` where two readers differ: [{x,y,z,from,to}]. */
export function diffBox(box, before, after) {
  const out = []
  for (let y = box.y0; y <= box.y1; y++) for (let z = box.z0; z <= box.z1; z++) for (let x = box.x0; x <= box.x1; x++) {
    const from = before(x, y, z), to = after(x, y, z)
    if (from !== to) out.push({ x, y, z, from, to })
  }
  return out
}

/** Name lookup for state ids from a minecraft-data registry. */
export function namer(registry) {
  const names = []
  for (const b of Object.values(registry.blocksByName)) for (let s = b.minStateId; s <= b.maxStateId; s++) names[s] = b.name
  return (id) => names[id] ?? 'unknown'
}
