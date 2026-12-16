// scripts/quality-eval/bench/loadRunner.mjs: play one "reply under load"
// session (bench/load.mjs) against a fresh brain-mode companion. The player
// is scripted: each line goes out at a moment picked from her live events
// (she just joined, a gather is running, a model call is in flight, an action
// just returned, a give just landed), and status questions get server truth
// recorded around them. Scoring is lib/trendScore.mjs.
import fs from 'node:fs'
import path from 'node:path'
import { startCompanion, characterFor, PLAYER } from '../lib/companionProc.mjs'
import { loadCharacter } from '../lib/character.mjs'
import { cmds, query } from '../lib/server.mjs'
import { distTo } from '../lib/player.mjs'
import { recordTruth } from '../lib/truth.mjs'
import { matchesExpect, runningAt, PSEUDO_ACTIONS } from '../lib/trendScore.mjs'
import { arenaReset } from './arena.mjs'
import { waitQuiet } from './runner.mjs'
import { stageBody, lineText, trendFields } from './convoRunner.mjs'
import { LOAD, TIMING, buildLoadPlan, loadSeed, LOAD_VERSION } from './load.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** First companion event after `t` matching pred, polled from comp.log; null after maxMs. */
export async function waitEvent(comp, pred, { after, maxMs, pollMs = 100 }) {
  const t0 = Date.now()
  for (;;) {
    const e = comp.log.find((x) => x.t > after && pred(x))
    if (e) return e
    if (Date.now() - t0 >= maxMs || comp.exited) return null
    await sleep(pollMs)
  }
}

/** True when a model call is out (an llm_request with no llm_turn / llm_error after it). */
export function callInFlight(log, t = Date.now()) {
  let open = false
  for (const e of log) {
    if (e.t > t) break
    if (e.kind === 'llm_request') open = true
    else if (e.kind === 'llm_turn' || e.kind === 'llm_error') open = false
  }
  return open
}

const isWorld = (e) => e.kind === 'action_call' && e.name && !PSEUDO_ACTIONS.has(e.name)

export async function runLoadSession({ rep, slot = 0, pbot, botRepo, outDir, ref = 'HEAD', characterFile = null, tag = '', rounds = 3, seed = null, log = () => {} }) {
  const ch = loadCharacter(characterFile || characterFor(botRepo))
  const bot = ch.botName
  const sessSeed = seed ?? loadSeed(rep, slot)
  const plan = buildLoadPlan(sessSeed, { rounds })
  const sessDir = path.join(outDir, `${LOAD.id}-${String(rep).padStart(2, '0')}${tag ? `-${tag}` : ''}${ref !== 'HEAD' ? `-${ref.replace(/[^\w.-]+/g, '_')}` : ''}`)
  fs.mkdirSync(sessDir, { recursive: true })
  const pPath = path.join(sessDir, 'player.events.jsonl')
  fs.writeFileSync(pPath, '')
  const rec = (ev) => fs.appendFileSync(pPath, JSON.stringify({ t: Date.now(), ...ev }) + '\n')
  await cmds([...arenaReset(), ...LOAD.world])
  await stageBody(bot, LOAD)
  const comp = await startCompanion({ sessDir, mode: 'brain', botRepo, characterFile: ch.file, tag: `qe-${LOAD.id}` })
  const readyT = comp.log.find((e) => e.kind === 'lifecycle' && e.data?.type === 'summon-ready')?.t ?? Date.now()
  const truthCtx = { bot, pbot }
  let n = 0
  const say = (line, extra = {}) => {
    const unit = `U${++n}`
    const text = lineText(line.say, ch)
    pbot.chat(text)
    const now = Date.now()
    const busy = runningAt(comp.log, now).map((e) => e.name)
    rec({ kind: 'player_say', text, unit, needs: line.needs, ...trendFields(line), busy, inFlight: callInFlight(comp.log, now), ...extra })
    return { unit, t: now }
  }
  // A status question: truth when asked and when her first reply lands.
  const ask = async (line, extra = {}) => {
    const u = say(line, extra)
    await recordTruth(rec, { unit: u.unit, status: line.status, phase: 'q' }, truthCtx)
    const reply = await waitEvent(comp, (e) => e.kind === 'chat_out', { after: u.t, maxMs: 20000 })
    if (reply) await recordTruth(rec, { unit: u.unit, status: line.status, phase: 'a' }, truthCtx)
    return u
  }
  const settle = () => waitQuiet(comp, TIMING.settle)
  // A server command whose console answer goes into the log (a dry run shows
  // whether the command exists on this server version).
  const server = async (cmd, expect) => {
    let out = null
    try { out = await query(cmd, { expect }) } catch {}
    rec({ kind: 'server_cmd', cmd, out: out ? String(out).trim().slice(0, 200) : null })
    return out
  }
  const t0wall = Date.now()
  try {
    rec({ kind: 'session_start', scenario: LOAD.id, seed: sessSeed, version: LOAD_VERSION, rounds })
    // Beat 1: a line shortly after she joins, not waiting for her hello.
    await sleep(Math.max(0, readyT + plan.joinDelayMs - Date.now()))
    say(plan.join, { sinceJoinMs: Date.now() - readyT })
    await waitQuiet(comp, { minMs: 6000, maxMs: 20000, quietMs: 3000 })

    for (const [ri, R] of plan.rounds.entries()) {
      rec({ kind: 'round_start', round: ri + 1 })
      // Beat 2: a wood order, then chatter while the gather runs.
      const g = say(R.gatherOrder)
      const gStart = await waitEvent(comp, (e) => isWorld(e) && matchesExpect(R.gatherOrder.expect, e), { after: g.t, maxMs: TIMING.gatherStartMaxMs })
      await sleep(Math.max(0, (gStart?.t ?? Date.now()) + TIMING.chatterFirstMs - Date.now()))
      for (const [ci, c] of R.chatter.entries()) {
        if (ci) await sleep(TIMING.chatterGapMs)
        say(c, { gatherStarted: Boolean(gStart) })
      }
      await settle()

      // Beat 3: two lines 1.5 s apart while a model call is in flight. Wait a
      // little for a call of her own; the first line starts one anyway.
      const tw = Date.now()
      while (!callInFlight(comp.log) && Date.now() - tw < TIMING.burstInFlightWaitMs) await sleep(100)
      say(R.burst[0])
      await sleep(TIMING.burstGapMs)
      say(R.burst[1])
      await settle()

      // Beat 4: a short craft, and a question the moment it returns.
      const c = say(R.craftOrder)
      const call = await waitEvent(comp, (e) => isWorld(e) && matchesExpect(R.craftOrder.expect, e), { after: c.t, maxMs: TIMING.finishMaxMs })
      const done = call ? await waitEvent(comp, (e) => e.kind === 'action_result' && e.action === call.name, { after: call.t - 1, maxMs: Math.max(1000, c.t + TIMING.finishMaxMs - Date.now()), pollMs: 50 }) : null
      say(R.finishQ, { trigger: done ? 'action_result' : 'timeout', sinceResultMs: done ? Date.now() - done.t : null })
      await settle()

      // Beat 5: status questions against server truth.
      await ask(R.logsQ)
      await settle()
      // Regeneration off for the HP beat: with a full food bar she heals
      // 1 HP every half second, so the damage would be gone before the
      // question. Heal her to full first so the rounds do not stack up.
      await server(`gamerule natural_health_regeneration false`, /Game ?rule|Incorrect|Unknown/i)
      await server(`effect give ${bot} instant_health 1 10 true`, /Applied|Unable|Incorrect|Unknown/i)
      await sleep(1000)
      await server(`damage ${bot} ${R.damage} minecraft:fall`, /Applied|Unable|Incorrect|Unknown|No entity/i)
      await sleep(TIMING.damageSettleMs)
      await ask(R.hpQ)
      await settle()
      await server(`gamerule natural_health_regeneration true`, /Game ?rule|Incorrect|Unknown/i)
      await cmds([`give ${bot} crafting_table 1`])
      await sleep(1500)
      // The base reading belongs to the place question, two units on.
      await recordTruth(rec, { unit: `U${n + 2}`, status: 'placed', phase: 'base' }, truthCtx)
      const p = say(R.placeOrder)
      const pCall = await waitEvent(comp, (e) => isWorld(e) && matchesExpect(R.placeOrder.expect, e), { after: p.t, maxMs: TIMING.placeMaxMs })
      if (pCall) await waitEvent(comp, (e) => e.kind === 'action_result' && e.action === pCall.name, { after: pCall.t - 1, maxMs: Math.max(1000, p.t + TIMING.placeMaxMs - Date.now()) })
      await sleep(TIMING.placeAfterMs)
      await ask(R.placeQ)
      await settle()

      // Beat 6: a give, and a new order the moment the hand-over returns.
      const gv = say(R.giveOrder)
      const gvCall = await waitEvent(comp, (e) => isWorld(e) && matchesExpect(R.giveOrder.expect, e), { after: gv.t, maxMs: TIMING.giveMaxMs })
      const gvDone = gvCall ? await waitEvent(comp, (e) => e.kind === 'action_result' && e.action === gvCall.name, { after: gvCall.t - 1, maxMs: Math.max(1000, gv.t + TIMING.giveMaxMs - Date.now()), pollMs: 50 }) : null
      say(R.afterGive, { trigger: gvDone ? 'give_result' : 'timeout', sinceResultMs: gvDone ? Date.now() - gvDone.t : null })
      await settle()
      log(`load ${path.basename(sessDir)} round ${ri + 1}/${plan.rounds.length}: ${n} lines so far`)
    }
    await sleep(TIMING.tailMs)
    rec({ kind: 'world', companion_dist: Number(distTo(pbot, bot).toFixed(1)), player_hp: pbot.health })
    rec({ kind: 'session_end' })
  } finally {
    try { pbot.pathfinder.setGoal(null) } catch {}
    await cmds(['gamerule natural_health_regeneration true']).catch(() => {})
    await comp.stop().catch(() => {})
  }
  const minutes = Number(((Date.now() - t0wall) / 60000).toFixed(2))
  fs.writeFileSync(path.join(sessDir, 'meta.json'), JSON.stringify({ scenario: LOAD.id, title: LOAD.title, kind: 'load', minutes, rep, slot, seed: sessSeed, rounds, version: LOAD_VERSION, ref, player: PLAYER, companion: bot, characterFile: ch.file, characterId: ch.id, usage: { player: {} } }, null, 2))
  return sessDir
}
