// scripts/quality-eval/lib/claimRecord.mjs: read one saved session into a
// timeline of world states, so a line can be checked against the game at any
// moment (lib/claimCheck.mjs). Saved files only, no model calls.
//
// WHERE EACH FACT COMES FROM
//   prompt samples  companion.raw.log "[haiku?] begin" blocks: the snapshot she
//                   was given (hp, bag, held item, blocks, entities, the
//                   player). One per model request, so gaps run from under a
//                   second in a fight to about 30 s when nothing happens
//   world samples   world.jsonl, when the session has one (lib/
//                   worldRecorder.mjs, recorded by the harness from
//                   2026-12-27 on): the same facts four times a second
//   actions         companion.events.jsonl action_call / action_result
//   deaths          player.events.jsonl death (server messages, exact), and
//                   for mobs her kill results and "died Ns ago" notes
//   lines           llm_turn.t = decided, chat_out.t = shown
import fs from 'node:fs'
import path from 'node:path'

export const HOSTILE = new Set(['zombie', 'skeleton', 'spider', 'creeper', 'drowned', 'enderman', 'witch', 'husk', 'stray', 'slime', 'phantom', 'cave_spider', 'zombie_villager', 'bogged', 'pillager', 'silverfish', 'magma_cube', 'blaze', 'piglin', 'zombified_piglin', 'vindicator'])
const PSEUDO = new Set(['thinking', 'say', 'remember', 'forget', 'setGoal', 'clearGoal', 'end_loop'])

function readJsonl(p) {
  if (!fs.existsSync(p)) return []
  const out = []
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { if (l) try { out.push(JSON.parse(l)) } catch {} }
  return out
}

/** Blocks the world recorder lists, so that "not listed" means "not there" within 16 blocks. */
export const WATCHED_BLOCK = /^(?:crafting_table|furnace|chest)$|_bed$|_door$|torch$|_slab$/

export const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : null)
const at = (s) => { const m = /@(-?\d+),(-?\d+),(-?\d+)/.exec(s); return m ? { x: +m[1], y: +m[2], z: +m[3] } : null }

/** "stone_sword×1 bread×7" -> { stone_sword: 1, bread: 7 } */
export function parseBag(s) {
  const inv = {}
  for (const m of String(s ?? '').matchAll(/([a-z_]+)×(\d+)/g)) inv[m[1]] = (inv[m[1]] || 0) + +m[2]
  return inv
}

/** The whole snapshot of one prompt block as a state sample (no t). */
export function parsePromptState(block, player = 'Alex') {
  const i0 = block.indexOf('snapshot: world')
  if (i0 < 0) return null
  const s = { src: 'prompt', pos: null, hp: null, inv: null, held: null, blocks: [], blocksCut: false, mobs: [], items: [], mobsCut: false, player: null, doing: null, idle: false, furnaces: [], died: [], shelter: null, recentDeaths: [], aggro: [] }
  let sec = null
  for (const raw of block.slice(i0).split('\n')) {
    const l = raw.trim()
    if (/^(core|heartbeat|recent_conversation):/.test(l)) break
    const m = /^#\d+ (.*)$/.exec(l)
    if (m && sec) {
      const e = m[1], p = at(e)
      if (sec === 'blocks') {
        const b = /^([a-z_]+)(?: x(\d+))? @/.exec(e)
        const dir = /\((?:\d+ blocks? )?(north|south|east|west|northeast|northwest|southeast|southwest)\b/.exec(e)?.[1] ?? null
        if (b && p) s.blocks.push({ name: b[1], n: +(b[2] ?? 1), pos: p, dir })
      } else {
        const it = /^item\(([a-z_]+)(?: x(\d+))?\)/.exec(e)
        if (it) s.items.push({ name: it[1], n: +(it[2] ?? 1), pos: p })
        else {
          const name = /^([A-Za-z_0-9]+)/.exec(e)?.[1]
          if (name === player) { if (!s.player) s.player = { pos: p, hp: null } }
          else if (HOSTILE.has(name)) {
            s.mobs.push({ name, pos: p })
            const d = /not the (\w+) that died (\d+)s ago/.exec(e)
            if (d) s.died.push({ name: d[1], ago: +d[2] })
          }
        }
      }
      continue
    }
    if (/^\+\d+ more/.test(l) && sec) { if (sec === 'blocks') s.blocksCut = true; else s.mobsCut = true; continue }
    if (l.startsWith('nearby blocks')) { sec = 'blocks'; continue }
    if (l.startsWith('nearby entities')) { sec = 'entities'; continue }
    if (/^[a-z_ A-Z]+:/.test(l)) sec = null
    if (l.startsWith('pos:')) { const p = /(-?\d+),(-?\d+),(-?\d+)/.exec(l); if (p) s.pos = { x: +p[1], y: +p[2], z: +p[3] } }
    else if (l.startsWith('hp:')) { const p = /hp: ([\d.]+)\/20/.exec(l); if (p) s.hp = +p[1] }
    else if (l.startsWith('holding:')) s.held = /holding: ([a-z_]+)/.exec(l)?.[1] ?? null
    else if (l.startsWith('inventory (')) s.inv = parseBag(l)
    else if (l.startsWith('in_flight:')) s.doing = l.slice(11)
    else if (l.startsWith('idle:')) { s.idle = true; if (/still following/.test(l)) s.doing = 'follow() started=0s ago' }
    else if (l.startsWith('owner ')) {
      const p = at(l), hp = /\bhp ([\d.]+)\/20/.exec(l)
      if (p) s.player = { pos: p, hp: hp ? +hp[1] : null }
    } else if (l.startsWith('recent_events:')) {
      for (const d of l.matchAll(/(\w+) died(?: ×(\d+))?/g)) s.recentDeaths.push({ name: d[1], n: +(d[2] ?? 1) })
    } else if (l.startsWith('aggro:')) {
      for (const d of l.matchAll(/(\w+) (\d+)x on (\w+)/g)) s.aggro.push({ name: d[1], n: +d[2], who: d[3] === 'you' ? 'me' : 'you' })
    } else if (l.startsWith('shelter:')) s.shelter = l.slice(9)
    else if (/^furnace @/.test(l)) s.furnaces.push(l)
  }
  return s
}

function dayAnchor(refT) {
  const day = new Date(refT); day.setUTCHours(0, 0, 0, 0)
  return (h, m, s, ms) => {
    let t = day.getTime() + ((+h * 60 + +m) * 60 + +s) * 1000 + +ms
    for (const d of [-86400000, 86400000]) if (Math.abs(t + d - refT) < Math.abs(t - refT)) t += d
    return t
  }
}

function promptSamples(rawPath, refT, player) {
  if (!fs.existsSync(rawPath)) return []
  const raw = fs.readFileSync(rawPath, 'utf8')
  const abs = dayAnchor(refT)
  const out = []
  const re = /^\[(\d\d):(\d\d):(\d\d)\.(\d{3})\] \[haiku\?\] begin$/gm
  let m
  while ((m = re.exec(raw))) {
    const end = raw.indexOf('[haiku?] end', m.index)
    const st = parsePromptState(raw.slice(m.index, end < 0 ? undefined : end), player)
    out.push({ t: abs(m[1], m[2], m[3], m[4]), ...(st ?? { src: 'none' }) })
  }
  return out
}

/** A world.jsonl sample in the same shape as a prompt sample. */
export function worldState(e) {
  return {
    t: e.t, src: 'world', pos: e.pos ?? null, hp: e.hp ?? null, inv: e.inv ?? null, held: e.held ?? null,
    blocks: (e.blocks ?? []).map((b) => ({ name: b.name, n: b.n ?? 1, pos: b.pos, dir: null })), blocksCut: false, watchedOnly: true,
    mobs: (e.mobs ?? []).map((x) => ({ name: x.name, pos: x.pos, id: x.id })), mobsCut: false,
    items: (e.items ?? []).map((x) => ({ name: x.name, n: x.n ?? 1, pos: x.pos })),
    player: e.player ? { pos: e.player.pos ?? null, hp: e.player.hp ?? null, inv: e.player.inv ?? null } : null,
    doing: null, idle: false, furnaces: [], died: [], shelter: null, recentDeaths: [], aggro: [],
  }
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Deaths named in one attackEntity result: "killed zombie (4 hits). Then went for the next spider: killed spider". */
export function killsIn(result) {
  return [...String(result ?? '').matchAll(/\bkilled (\w+) \(/g)].map((m) => m[1])
}

/**
 * One session as { meta, start, end, samples, actions, deaths, mobDeaths,
 * lines, says, hasWorld }.
 */
export function loadRecord(dir) {
  const metaPath = path.join(dir, 'meta.json')
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {}
  const comp = readJsonl(path.join(dir, 'companion.events.jsonl'))
  const playerEv = readJsonl(path.join(dir, 'player.events.jsonl'))
  const player = meta.player || 'Alex', bot = meta.companion || comp.find((e) => e.kind === 'companion_boot')?.username || ''
  const refT = comp[0]?.t ?? playerEv[0]?.t ?? 0
  const start = playerEv.find((e) => e.kind === 'session_start')?.t ?? refT
  const end = playerEv.find((e) => e.kind === 'session_end')?.t ?? comp[comp.length - 1]?.t ?? Infinity

  const prompts = promptSamples(path.join(dir, 'companion.raw.log'), refT, player)
  const world = readJsonl(path.join(dir, 'world.jsonl')).filter((e) => e.kind === 'state').map(worldState)
  const bags = readJsonl(path.join(dir, 'player.world.jsonl')).filter((e) => e.kind === 'player')
  const samples = [...prompts.filter((s) => s.src === 'prompt'), ...world].sort((a, b) => a.t - b.t)

  // Actions with their span. A result without a call (older drains) is kept
  // with start = result time.
  const actions = []
  for (const e of comp) {
    if (e.kind === 'action_call' && e.name && !PSEUDO.has(e.name)) actions.push({ name: e.name, args: e.args ?? {}, t0: e.t, t1: Infinity, result: null })
    else if (e.kind === 'action_result' && !PSEUDO.has(e.action)) {
      const a = actions.find((x) => x.name === e.action && x.result === null)
      if (a) { a.t1 = e.t; a.result = String(e.result ?? '') }
      else actions.push({ name: e.action, args: {}, t0: e.t, t1: e.t, result: String(e.result ?? '') })
    } else if (e.kind === 'action_idle') for (const a of actions) if (a.result === null && a.t0 < e.t - 50) { a.t1 = e.t; a.result = '' }
  }

  const deaths = [], playerDeaths = []
  for (const e of playerEv) {
    if (e.kind !== 'death' || typeof e.text !== 'string') continue
    if (bot && e.text.startsWith(`${bot} `)) deaths.push(e.t)
    else if (e.text.startsWith(`${player} `)) playerDeaths.push(e.t)
  }

  // Mob deaths, each with the window it fell in.
  const mobDeaths = []
  const addDeath = (name, t0, t1) => {
    if (mobDeaths.some((d) => d.name === name && Math.abs(d.t1 - t1) < 1600 && Math.abs(d.t0 - t0) < 1600)) return
    mobDeaths.push({ name, t0, t1 })
  }
  for (const a of actions) {
    if (a.name !== 'attackEntity' || !a.result) continue
    const k = killsIn(a.result)
    k.forEach((n, i) => mobDeaths.push({ name: n, t0: i === k.length - 1 && new RegExp(`killed ${n} \\(\\d+ hits?\\)(?!.*Then went)`).test(a.result) ? a.t1 - 400 : a.t0, t1: a.t1 }))
  }
  for (let i = 0; i < prompts.length; i++) {
    const p = prompts[i]
    if (p.src !== 'prompt') continue
    for (const d of p.died) addDeath(d.name, p.t - (d.ago + 1) * 1000, p.t - d.ago * 1000)
    const prevT = prompts[i - 1]?.t ?? p.t - 5000
    for (const d of p.recentDeaths) if (!mobDeaths.some((x) => x.name === d.name && x.t1 > prevT - 1500 && x.t1 <= p.t + 200)) mobDeaths.push({ name: d.name, t0: prevT, t1: p.t })
  }
  mobDeaths.sort((a, b) => a.t1 - b.t1)

  // Lines: every say() with when it was decided and when each part was shown.
  const chat = comp.filter((e) => e.kind === 'chat_out').map((e) => ({ t: e.t, n: norm(e.text), used: false }))
  const requests = comp.filter((e) => e.kind === 'llm_request').map((e) => e.t)
  const reqT = requests.length ? requests : prompts.map((p) => p.t)
  const lines = []
  let turn = -1
  const lastHeard = { t: 0, text: '' }
  let prevSay = ''
  for (const e of comp) {
    if (e.kind === 'chat_in') { lastHeard.t = e.t; lastHeard.text = String(e.text ?? '') }
    if (e.kind !== 'llm_turn') continue
    turn++
    const askedAt = [...reqT].reverse().find((t) => t <= e.t) ?? null
    const given = askedAt == null ? null : prompts.reduce((b, p) => (Math.abs(p.t - askedAt) < 400 && (!b || Math.abs(p.t - askedAt) < Math.abs(b.t - askedAt)) ? p : b), null)
    const calls = (e.calls ?? []).filter((c) => c.name !== 'say').map((c) => ({ name: c.name, input: c.input ?? {} }))
    for (const c of e.calls ?? []) {
      if (c.name !== 'say') continue
      const text = String((c.input && typeof c.input === 'object' ? c.input.text : c.input) ?? '')
      if (!text.trim()) continue
      const full = norm(text)
      const parts = []
      let pos = 0
      for (const o of chat) {
        if (o.used || o.t < e.t - 6000 || !o.n) continue
        if (o.t > e.t + 45000) break
        const i = full.indexOf(o.n, pos)
        if (i < 0) continue
        o.used = true
        parts.push({ t: o.t, from: i, to: i + o.n.length })
        pos = i + o.n.length
        if (pos >= full.length - 1) break
      }
      lines.push({ i: lines.length, turn, text, foreign: notEnglish(text), askedAt, given: given?.src === 'prompt' ? given : null, decided: e.t, parts, shown: parts[0]?.t ?? null, calls, heard: lastHeard.text, heardAt: lastHeard.t, prevSay })
      prevSay = text
    }
  }
  return { dir, meta, bot, player, start, end, samples, prompts, actions, deaths, playerDeaths, mobDeaths, lines, loose: chat.filter((o) => !o.used).length, hasWorld: world.length > 0, world, bags, gives: setupGives(playerEv, bot, player) }
}

/** Items the script or scenario handed out through server commands. */
function setupGives(playerEv, bot, player) {
  const out = []
  for (const e of playerEv) {
    if (e.kind !== 'server_cmd') continue
    const m = /^\/?give (\S+) (?:minecraft:)?([a-z_]+)(?: (\d+))?/.exec(e.cmd ?? '')
    if (m) out.push({ t: e.t, to: m[1] === bot ? 'bot' : m[1] === player ? 'player' : m[1], item: m[2], n: +(m[3] ?? 1) })
  }
  return out
}

// The few words that mark a line as another language. Two of them, and more than
// the English ones, or a third of the letters outside Latin script.
const FOREIGN = /(?<![\p{L}'])(?:que|por|para|los|las|una|est\u00e1|estoy|tengo|aqu\u00ed|pero|muy|n\u00e3o|voc\u00ea|tenho|estou|aqui|mas|muito|ich|du|nicht|ist|und|hab|habe|dir|mir|noch|je|tu|suis|j'ai|c'est|pas|les|une|avec|sono|ho|che|sto|jag|och|inte|ik|je|niet|een|jestem|mam|nie|saya|aku|kamu|yang|ako|ang|ben|bir|t\u00f4i|b\u1ea1n)(?![\p{L}'])/giu
const ENGLISH = /\b(?:the|i|i'm|i've|you|your|it|it's|and|to|of|is|are|me|my|got|on|for|with|that|this|still|here|just|not)\b/gi
export function notEnglish(text) {
  const s = String(text ?? ''), letters = s.match(/\p{L}/gu) ?? []
  if (!letters.length) return false
  if (letters.filter((ch) => !/\p{Script=Latin}/u.test(ch)).length / letters.length > 0.33) return true
  const f = (s.match(FOREIGN) ?? []).length
  return f >= 2 && f > (s.match(ENGLISH) ?? []).length
}

/** When the part of the line holding character offset `at` (in text) was shown. */
export function shownAt(line, offset) {
  if (!line.parts.length) return null
  const n = norm(line.text.slice(0, offset)).length
  const p = line.parts.find((x) => n < x.to) ?? line.parts[line.parts.length - 1]
  return p.t
}
