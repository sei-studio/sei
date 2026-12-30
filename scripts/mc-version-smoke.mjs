#!/usr/bin/env node
// scripts/mc-version-smoke.mjs — live check that Sei's REAL Minecraft adapter
// (connect.js + the action registry, no LLM) works against a running server.
//
// Written for the 26.2 support work (260926): run it against an offline-mode
// vanilla server of the version you are adding, and against one version we
// already support, before changing the supported set.
//
//   ELECTRON_RUN_AS_NODE=1 npx electron scripts/mc-version-smoke.mjs \
//     --port 25620 [--host 127.0.0.1] [--username SeiSmoke] \
//     [--console /path/to/server/console.in]
//
// Electron-as-node (not plain node) because the render natives (gl, canvas)
// are built for Electron's ABI; see the render-pov-smoke.mjs header. On a
// Linux box where the gl build links a newer libstdc++ than canvas bundles,
// prefix LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libstdc++.so.6.
//
// Vanilla 26.3 servers default to white-list=true: run `whitelist off`.
//
// --console is a file the server's stdin tails (`tail -F console.in | java
// -jar server.jar nogui`). With it the script ops itself and /gives the
// items the craft/place steps need; without it those steps are skipped.
//
// Steps: status ping + version resolve, spawn, chat round-trip, block
// lookup, pathfind (goTo), dig + pickup, inventory, craft, equip, place,
// follow a second (plain mineflayer) player, POV render; then (--console) the
// longer survival steps: chat from the player, looking and swinging as another
// client sees it, crafting at a table, chest, furnace, eating, a fight,
// knockback, sleeping, death and respawn, the Nether, leaving and joining
// again. Prints one PASS/FAIL/SKIP line per step and exits non-zero on any
// FAIL. --lan also looks for the world without being told the port.

import { appendFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveServerVersion, createBotInstance } from '../src/bot/adapter/minecraft/connect.js'
import { createMinecraftAdapter } from '../src/bot/adapter/minecraft/index.js'
import { ConfigSchema } from '../src/bot/config.js'
import { closeContainerSession } from '../src/bot/adapter/minecraft/behaviors/container.js'
import { closeFurnaceSession } from '../src/bot/adapter/minecraft/behaviors/furnace.js'
import { createBot } from 'mineflayer'

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : dflt
}
const host = arg('host', '127.0.0.1')
const port = Number(arg('port', '25565'))
const username = arg('username', 'SeiSmoke')
const consoleFile = arg('console', null)

const results = []
const record = (step, status, detail = '') => {
  results.push({ step, status, detail })
  console.log(`[smoke] ${status.padEnd(4)} ${step}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const serverCmd = (cmd) => { if (consoleFile) appendFileSync(consoleFile, cmd + '\n') }
const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms)),
])
const quiet = { info: () => {}, warn: (m) => console.log(`[warn] ${m}`), error: (m) => console.log(`[error] ${m}`) }

async function step(name, fn) {
  try {
    const detail = await fn()
    if (detail && typeof detail === 'object' && detail.skip) record(name, 'SKIP', detail.skip)
    else record(name, 'PASS', detail ?? '')
  } catch (err) {
    record(name, 'FAIL', (err && err.message) || String(err))
  }
}

const count = (bot, name) => bot.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0)

async function main() {
  let version
  await step('ping + resolve version', async () => {
    version = await resolveServerVersion({ host, port, logger: quiet })
    return version
  })
  if (!version) return

  const config = ConfigSchema.parse({
    player_username: 'SmokePlayer',
    persona: { name: 'Smoke', expanded: 'smoke test' },
    anthropic: { api_key: 'smoke-test-unused' },
    adapter: { kind: 'minecraft', minecraft: { host, port, auth: 'offline', username, version } },
  })

  let bot
  await step('spawn', async () => {
    await withTimeout(new Promise((resolve, reject) => {
      bot = createBotInstance({
        host, port, auth: 'offline', username, version, config, logger: quiet,
        onSpawn: resolve,
        onEnd: (reason) => reject(new Error(`connection ended: ${reason}`)),
        onError: (err) => reject(err),
        onConnectTimeout: (err) => reject(err),
      })
    }), 45_000, 'spawn')
    await withTimeout(bot.waitForChunksToLoad(), 30_000, 'chunks')
    const p = bot.entity.position
    return `as ${bot.username} on ${bot.version} (protocol ${bot.protocolVersion}) at ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} hp=${bot.health}`
  })
  if (!bot?.entity) return summary()

  const adapter = createMinecraftAdapter({ bot, config })
  const act = (name, args) => withTimeout(adapter.executeAction(name, args), 60_000, name)

  await step('chat round-trip', async () => {
    const heard = new Promise((resolve) => {
      bot.on('messagestr', (m) => { if (m.includes('sei smoke hello')) resolve(m) })
    })
    bot.chat('sei smoke hello')
    return await withTimeout(heard, 10_000, 'own chat echo')
  })

  let arena = null
  if (consoleFile) {
    arena = bot.entity.position.floored()
    serverCmd(`op ${username}`)
    serverCmd(`gamemode survival ${username}`)
    // A flat, open 25x25 arena around the bot so the movement / place /
    // follow steps do not depend on where the world happened to spawn it
    // (it also exercises multi-block-change packets).
    serverCmd(`execute at ${username} run fill ~-12 ~ ~-12 ~12 ~12 ~12 air`)
    serverCmd(`execute at ${username} run fill ~-12 ~-3 ~-12 ~12 ~-2 ~12 dirt`)
    serverCmd(`execute at ${username} run fill ~-12 ~-1 ~-12 ~12 ~-1 ~12 grass_block`)
    await sleep(2000)
  }

  await step('block lookup', async () => {
    const below = bot.blockAt(bot.entity.position.offset(0, -1, 0))
    if (!below) throw new Error('blockAt(feet-1) returned null')
    const found = bot.findBlocks({ matching: (b) => b && b.name !== 'air' && b.name !== 'cave_air', maxDistance: 8, count: 50 })
    if (found.length === 0) throw new Error('findBlocks returned nothing')
    return `standing on ${below.name}; ${found.length} solid blocks within 8`
  })

  await step('goTo (pathfinder)', async () => {
    const start = bot.entity.position.clone()
    // Pick a standable surface block ~6-10 blocks away.
    const target = bot.findBlock({
      matching: (b) => b && ['grass_block', 'dirt', 'sand', 'stone', 'snow_block', 'podzol'].includes(b.name),
      maxDistance: 16,
      useExtraInfo: (b) => {
        const d = b.position.distanceTo(start)
        const above = bot.blockAt(b.position.offset(0, 1, 0))
        const above2 = bot.blockAt(b.position.offset(0, 2, 0))
        return d > 6 && d < 12 && above?.name === 'air' && above2?.name === 'air'
      },
    })
    if (!target) return { skip: 'no standable block 6-12 away' }
    const goal = target.position.offset(0, 1, 0)
    const res = await act('goTo', { x: goal.x, y: goal.y, z: goal.z, range: 1 })
    const moved = bot.entity.position.distanceTo(start)
    const left = bot.entity.position.distanceTo(goal)
    if (left > 2.5) throw new Error(`ended ${left.toFixed(1)} from goal (moved ${moved.toFixed(1)}); result: ${JSON.stringify(res)}`)
    return `moved ${moved.toFixed(1)} blocks, ${left.toFixed(1)} from goal; result: ${String(res?.message ?? res).slice(0, 80)}`
  })

  await step('dig + pickup', async () => {
    const pick = ['dirt', 'grass_block', 'sand', 'gravel', 'short_grass']
    const before = Object.fromEntries(pick.map((n) => [n, count(bot, n)]))
    const target = bot.findBlock({ matching: (b) => b && ['grass_block', 'dirt', 'sand'].includes(b.name), maxDistance: 6 })
    if (!target) return { skip: 'no dirt/grass/sand within 6' }
    const res = await act('dig', { x: target.position.x, y: target.position.y, z: target.position.z })
    const after = bot.blockAt(target.position)
    if (after && after.name === target.name) throw new Error(`block still ${after.name}; result: ${JSON.stringify(res)}`)
    await sleep(1500)
    const gained = pick.filter((n) => count(bot, n) > before[n])
    return `dug ${target.name} -> now ${after?.name}; inventory gained: ${gained.join(',') || 'nothing (pickup not observed)'}`
  })

  await step('inventory', async () => {
    if (consoleFile) {
      // Clear first: the world persists across runs, so leftovers would satisfy the wait early.
      serverCmd(`clear ${username}`)
      await withTimeout((async () => { while (bot.inventory.items().length) await sleep(250) })(), 10_000, 'inventory cleared')
      serverCmd(`give ${username} oak_log 4`)
      serverCmd(`give ${username} cobblestone 8`)
      await withTimeout((async () => { while (count(bot, 'oak_log') < 4 || count(bot, 'cobblestone') < 8) await sleep(250) })(), 10_000, 'given items')
    }
    const items = bot.inventory.items().map((i) => `${i.name}x${i.count}`)
    if (consoleFile && !items.length) throw new Error('inventory empty after /give')
    return items.join(' ') || 'empty'
  })

  await step('craft planks', async () => {
    if (!count(bot, 'oak_log')) return { skip: 'no oak_log (needs --console)' }
    const res = await act('craft', { item: 'oak_planks', count: 4 })
    if (count(bot, 'oak_planks') < 4) throw new Error(`no planks; result: ${JSON.stringify(res)}`)
    return `oak_planks=${count(bot, 'oak_planks')}`
  })

  await step('equip', async () => {
    if (!count(bot, 'cobblestone')) return { skip: 'no cobblestone (needs --console)' }
    await act('equip', { item: 'cobblestone', destination: 'hand' })
    if (bot.heldItem?.name !== 'cobblestone') throw new Error(`holding ${bot.heldItem?.name}`)
    return 'holding cobblestone'
  })

  await step('placeBlock', async () => {
    if (!count(bot, 'cobblestone')) return { skip: 'no cobblestone (needs --console)' }
    const before = count(bot, 'cobblestone')
    const res = await act('placeBlock', { block: 'cobblestone' })
    // The inventory update can trail the action when the server is behind; poll briefly.
    for (let i = 0; i < 20 && count(bot, 'cobblestone') >= before; i++) await sleep(200)
    if (count(bot, 'cobblestone') >= before) throw new Error(`cobblestone count unchanged (${before} -> ${count(bot, 'cobblestone')}, held ${bot.heldItem?.name}x${bot.heldItem?.count}, slots ${bot.inventory.items().filter((i) => i.name === 'cobblestone').map((i) => i.slot + ':' + i.count).join(',')}); result: ${JSON.stringify(res)}`)
    return String(res?.message ?? res).slice(0, 100)
  })

  await step('follow a player', async () => {
    if (!consoleFile) return { skip: 'needs --console to place the player' }
    // A second, plain mineflayer client stands in for the human host.
    const player = createBot({ host, port, username: 'SmokePlayer', auth: 'offline', version })
    try {
      await withTimeout(new Promise((resolve, reject) => {
        player.once('spawn', resolve)
        player.once('kicked', (r) => reject(new Error(`player kicked: ${JSON.stringify(r)}`)))
        player.once('error', reject)
      }), 30_000, 'player spawn')
      // Inside the flat arena, 10 blocks east of where it was built.
      serverCmd(`tp SmokePlayer ${arena.x + 10.5} ${arena.y} ${arena.z + 0.5}`)
      await sleep(1500)
      const tracked = () => bot.players.SmokePlayer?.entity
      await withTimeout((async () => { while (!tracked()) await sleep(200) })(), 10_000, 'player entity tracked')
      const startDist = tracked().position.distanceTo(bot.entity.position)
      await act('follow', { player: 'SmokePlayer' })
      const gap = () => (tracked() ? tracked().position.distanceTo(bot.entity.position) : Infinity)
      try {
        await withTimeout((async () => { while (gap() > 3.5) await sleep(250) })(), 25_000, 'follow closing the gap')
      } catch (err) {
        const pp = tracked()?.position
        throw new Error(`${err.message}: gap ${startDist.toFixed(1)} -> ${gap().toFixed(1)}; player at ${pp ? `${pp.x.toFixed(1)},${pp.y.toFixed(1)},${pp.z.toFixed(1)}` : '?'}, bot at ${bot.entity.position.toString()}, pathfinder moving=${bot.pathfinder?.isMoving?.()}`)
      }
      const endDist = tracked().position.distanceTo(bot.entity.position)
      await act('unfollow', {})
      return `gap ${startDist.toFixed(1)} -> ${endDist.toFixed(1)} blocks`
    } finally {
      try { player.quit() } catch {}
    }
  })

  await step('POV render', async () => {
    const { renderPov } = await import('../src/bot/adapter/minecraft/render/povRenderer.js')
    const r = await withTimeout(renderPov(bot), 60_000, 'renderPov')
    if (r?.ok) {
      const dir = join(tmpdir(), 'sei-mc-version-smoke')
      mkdirSync(dir, { recursive: true })
      const f = join(dir, `pov-${bot.version}.jpg`)
      writeFileSync(f, r.buffer)
      return `rendered ${r.buffer.length} bytes -> ${f}`
    }
    return { skip: `degraded: ${r?.reason ?? JSON.stringify(r)}` }
  })

  if (consoleFile) bot = (await survivalSteps({ bot, act, arena, version, config })) ?? bot
  if (process.argv.includes('--lan')) await lanStep()

  await step('still connected', async () => {
    await sleep(3000)
    if (!bot.entity || bot._client?.ended) throw new Error('connection dropped during the run')
    return `hp=${bot.health} food=${bot.food}`
  })

  try { bot.quit('smoke done') } catch {}
  return summary()
}

const until = (cond, ms, label) => withTimeout((async () => { while (!cond()) await sleep(200) })(), ms, label)

// The steps a survival world needs beyond building blocks. Every one runs
// Sei's own action handlers and then looks at the world, not at the answer.
async function survivalSteps({ bot, act, arena, version, config }) {
  const { x, y, z } = arena
  const me = username
  const reset = async () => {
    // Back to the middle, both players on known spots.
    serverCmd(`execute in minecraft:overworld run tp ${me} ${x + 0.5} ${y} ${z + 0.5} 0 0`)
    serverCmd('execute in minecraft:overworld run tp SmokePlayer ' + `${x + 4.5} ${y} ${z + 0.5} 90 0`)
    await sleep(1200)
  }
  const give = async (item, n) => {
    const had = count(bot, item)
    serverCmd(`give ${me} ${item} ${n}`)
    await until(() => count(bot, item) >= had + n, 10_000, `given ${item}`)
  }
  const set = async (dx, dz, block, name = block) => {
    serverCmd(`setblock ${x + dx} ${y} ${z + dz} ${block}`)
    await until(() => bot.blockAt(arena.offset(dx, 0, dz))?.name === name, 10_000, `${name} set`)
    return { x: x + dx, y, z: z + dz }
  }

  const mobs = () => Object.values(bot.entities).filter((e) => e !== bot.entity && !e.username && e.position && e.type !== 'other' && e.name !== 'item')
    .map((e) => `${e.name}@${bot.entity.position.distanceTo(e.position).toFixed(0)}`).join(' ')

  serverCmd('difficulty easy')
  serverCmd('time set day')
  for (const rule of ['doMobSpawning', 'spawn_mobs', 'minecraft:spawn_mobs']) serverCmd(`gamerule ${rule} false`)
  const player = createBot({ host, port, username: 'SmokePlayer', auth: 'offline', version })
  player.on('error', (e) => console.log(`[player] ${e.message}`))
  await step('second player joins', async () => {
    await withTimeout(new Promise((resolve, reject) => {
      player.once('spawn', resolve)
      player.once('kicked', (r) => reject(new Error(`player kicked: ${JSON.stringify(r)}`)))
    }), 30_000, 'player spawn')
    serverCmd('op SmokePlayer')
    await reset()
    await until(() => player.players[me]?.entity && bot.players.SmokePlayer?.entity, 10_000, 'both see each other')
    // A superflat world makes slimes in the seconds before the gamerule. They
    // hunt her through the later steps, and she walks off to fight or flee.
    const before = mobs()
    for (const type of ['slime', 'zombie', 'skeleton', 'creeper', 'spider']) serverCmd(`kill @e[type=${type}]`)
    return `mobs around before: ${before || 'none'}`
  })
  const seen = () => player.players[me]?.entity

  await step('chat from the player', async () => {
    const heard = new Promise((resolve) => bot.on('chat', (who, text) => { if (who === 'SmokePlayer') resolve(text) }))
    player.chat('hello from the player')
    return await withTimeout(heard, 10_000, 'player line heard')
  })

  await step('looks and arm swings cross both ways', async () => {
    const off = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
    const near = (e, yaw, pitch) => e && off(e.yaw, yaw) < 0.1 && off(e.pitch, pitch) < 0.1
    // The player turns in place, she has to read the right angles.
    for (const [yaw, pitch] of [[1.5, 0.4], [-2.2, -0.6]]) {
      await player.look(yaw, pitch, true)
      const e = bot.players.SmokePlayer.entity
      await until(() => near(e, yaw, pitch), 5_000,
        `player at yaw ${yaw} pitch ${pitch}`).catch((err) => { throw new Error(`${err.message}: she reads ${e.yaw.toFixed(2)} ${e.pitch.toFixed(2)}`) })
    }
    // Her own head follows the player (gaze.js), so compare with where it is.
    const from = bot.entity.yaw
    serverCmd(`tp SmokePlayer ${x + 0.5} ${y} ${z + 4.5}`)
    await until(() => off(bot.entity.yaw, from) > 0.8, 8_000, 'she turns to the player')
    await until(() => near(seen(), bot.entity.yaw, bot.entity.pitch), 5_000, 'the player sees her turn')
    const swung = (viewer, name) => new Promise((resolve) => viewer.on('entitySwingArm', (e) => { if (e.username === name) resolve() }))
    const [hers, theirs] = [swung(player, me), swung(bot, 'SmokePlayer')]
    bot.swingArm('right')
    await withTimeout(hers, 5_000, 'her swing seen by the player')
    player.swingArm('right')
    await withTimeout(theirs, 5_000, "the player's swing seen by her")
  })

  await step('craft at a table', async () => {
    serverCmd(`clear ${me}`)
    await until(() => !bot.inventory.items().length, 10_000, 'inventory cleared')
    await set(2, 0, 'crafting_table')
    await give('oak_planks', 8)
    await act('craft', { item: 'stick', count: 4 })
    const res = await act('craft', { item: 'wooden_pickaxe', count: 1 })
    await sleep(500)
    if (!count(bot, 'wooden_pickaxe')) throw new Error(`no pickaxe; result: ${JSON.stringify(res)}`)
    return `sticks=${count(bot, 'stick')} wooden_pickaxe=1 planks left=${count(bot, 'oak_planks')}`
  })

  await step('mine stone with it', async () => {
    const at = await set(-2, 0, 'stone')
    // A slow machine fails this one first: say how many of her 20 ticks per
    // second she got, and what the world holds, so load reads as load.
    let ticks = 0
    const onTick = () => { ticks++ }
    bot.on('physicsTick', onTick)
    const t0 = Date.now()
    const res = await act('dig', at)
    const seen = `${JSON.stringify(res)}, ${ticks} ticks in ${Date.now() - t0} ms, now ${bot.blockAt(arena.offset(-2, 0, 0))?.name}, held ${bot.heldItem?.name}`
    bot.removeListener('physicsTick', onTick)
    await sleep(500)
    await act('pickup', {}).catch(() => {})
    await until(() => count(bot, 'cobblestone') > 0, 8_000, `cobblestone in the bag (${seen})`)
    return `cobblestone=${count(bot, 'cobblestone')}`
  })

  await step('chest: put in and take out', async () => {
    await reset() // the pickup may have walked her out of reach
    const at = await set(0, 3, 'chest')
    await give('iron_ingot', 9)
    await act('openContainer', at)
    const put = await act('depositItem', { item: 'iron_ingot', count: 9 })
    // bot.inventory only learns of a transfer once the window is closed (container.js).
    await closeContainerSession()
    await sleep(600)
    const left = count(bot, 'iron_ingot')
    if (left) throw new Error(`${left} iron_ingot still in the bag; result: ${JSON.stringify(put)}`)
    await act('openContainer', at)
    const res = await act('withdrawItem', { item: 'iron_ingot', count: 4 })
    await sleep(600)
    await closeContainerSession()
    await sleep(300)
    if (count(bot, 'iron_ingot') !== 4) throw new Error(`took ${count(bot, 'iron_ingot')} of 4; result: ${JSON.stringify(res)}`)
    return '9 in, 4 out'
  })

  await step('smelt', async () => {
    await reset()
    const at = await set(0, -3, 'furnace')
    await give('raw_iron', 1).catch(() => give('iron_ore', 1)) // raw_iron is 1.17+
    await give('coal', 1)
    const ore = count(bot, 'raw_iron') ? 'raw_iron' : 'iron_ore'
    const had = count(bot, 'iron_ingot')
    await act('openFurnace', at)
    await act('smeltInput', { item: ore, count: 1 })
    await act('addFuel', { item: 'coal', count: 1 })
    await closeFurnaceSession()
    await sleep(12_500)
    const opened = await act('openFurnace', at)
    const res = await act('takeSmelted', {})
    await sleep(600)
    await closeFurnaceSession()
    await sleep(300)
    if (count(bot, 'iron_ingot') !== had + 1) throw new Error(`iron_ingot ${had} -> ${count(bot, 'iron_ingot')}; result: ${JSON.stringify([opened, res])}; she is at ${bot.entity.position.floored()}, the furnace at ${x} ${y} ${z - 3}; mobs: ${mobs()}`)
    return `${ore} -> iron_ingot`
  })

  await step('eat', async () => {
    serverCmd(`effect give ${me} minecraft:hunger 6 200`)
    await until(() => bot.food < 16, 20_000, 'hungry')
    serverCmd(`effect clear ${me}`)
    await sleep(500)
    await give('bread', 3)
    const [food, had] = [bot.food, count(bot, 'bread')]
    const res = await act('consumeItem', { item: 'bread' })
    await until(() => bot.food > food && count(bot, 'bread') < had, 8_000, `fed (${JSON.stringify(res)})`)
    return `food ${food} -> ${bot.food}`
  })

  await step('fight a zombie', async () => {
    await give('iron_sword', 1)
    await reset()
    serverCmd('time set midnight')
    let hits = 0
    const onHurt = (e) => { if (e === bot.entity) hits++ }
    bot.on('entityHurt', onHurt)
    serverCmd(`summon zombie ${x + 0.5} ${y} ${z + 5.5}`)
    const zombie = () => Object.values(bot.entities).find((e) => e.name === 'zombie')
    await until(zombie, 10_000, 'zombie seen')
    const t = Date.now()
    const said = new Set()
    while (zombie() && Date.now() - t < 40_000) {
      said.add(String(await act('attackEntity', { entity: 'zombie', times: 5 }).catch((e) => e.message)))
      await sleep(300) // a refusal answers at once: never spin
    }
    bot.off('entityHurt', onHurt)
    if (zombie()) throw new Error(`the zombie is still there at ${zombie().position}, she is at ${bot.entity.position}; results: ${[...said].join(' | ').slice(0, 400)}`)
    return `won in ${((Date.now() - t) / 1000).toFixed(1)}s, hit ${hits} times, hp=${bot.health}`
  })

  await step('a zombie hit is felt and knocks her back', async () => {
    serverCmd(`clear ${me}`)
    serverCmd(`effect give ${me} minecraft:instant_health 1 5`)
    await reset()
    const hp = bot.health
    let kick = 0
    const onTick = () => { const v = bot.entity.velocity; kick = Math.max(kick, Math.hypot(v.x, v.z)) }
    bot.on('physicsTick', onTick)
    serverCmd(`summon zombie ${x + 0.5} ${y} ${z + 2.5}`)
    try { await until(() => bot.health < hp, 20_000, 'hurt') } finally { await sleep(300); bot.off('physicsTick', onTick) }
    serverCmd('kill @e[type=zombie]')
    return `hp ${hp} -> ${bot.health}, top sideways speed ${kick.toFixed(3)} blocks/tick`
  })

  await step('sleep', async () => {
    serverCmd('kill @e[type=zombie]')
    await reset()
    // One that is still falling over counts as a monster near the bed.
    await until(() => !Object.values(bot.entities).some((e) => e.name === 'zombie'), 10_000, 'no zombie left')
    await sleep(500)
    serverCmd('time set midnight')
    serverCmd(`setblock ${x - 3} ${y} ${z - 3} red_bed[part=foot,facing=east]`)
    serverCmd(`setblock ${x - 2} ${y} ${z - 3} red_bed[part=head,facing=east]`)
    await until(() => bot.blockAt(arena.offset(-3, 0, -3))?.name === 'red_bed', 10_000, 'bed set')
    await until(() => bot.time.isDay === false, 10_000, 'she knows it is night')
    let slept = false
    bot.once('sleep', () => { slept = true })
    const res = await act('sleep', { x: x - 3, y, z: z - 3 })
    await until(() => slept, 5_000, `in bed (${JSON.stringify(res)})`)
    const saw = await until(() => bot.isSleeping, 1_000, 'sleeping').then(() => 'in bed', () => 'was in bed')
    serverCmd('time set day')
    await until(() => !bot.isSleeping, 10_000, 'awake again')
    return `${saw}; ${String(res?.message ?? res).slice(0, 80)}`
  })

  await step('die and respawn', async () => {
    await reset()
    let died = 0
    bot.once('death', () => { died = Date.now() })
    serverCmd(`kill ${me}`)
    await until(() => died, 10_000, 'death noticed')
    await until(() => bot.health > 0 && bot.entity?.position, 15_000, 'alive again')
    await sleep(1500)
    await reset()
    const from = bot.entity.position.clone()
    await act('goTo', { x: x + 6, y, z: z + 6, range: 1 })
    const moved = bot.entity.position.distanceTo(from)
    if (moved < 4) throw new Error(`moved only ${moved.toFixed(1)} after the respawn`)
    return `hp=${bot.health}, walks (${moved.toFixed(1)} blocks)`
  })

  await step('the Nether and back', async () => {
    // A closed room: the place in the Nether is netherrack or lava otherwise.
    serverCmd(`execute in minecraft:the_nether run forceload add ${x - 8} ${z - 8} ${x + 8} ${z + 8}`)
    await sleep(3000)
    serverCmd(`execute in minecraft:the_nether run fill ${x - 6} 69 ${z - 6} ${x + 6} 76 ${z + 6} netherrack`)
    serverCmd(`execute in minecraft:the_nether run fill ${x - 5} 70 ${z - 5} ${x + 5} 75 ${z + 5} air`)
    serverCmd(`execute in minecraft:the_nether run tp ${me} ${x + 0.5} 70 ${z + 0.5}`)
    await until(() => /nether/.test(bot.game.dimension), 15_000, 'dimension change')
    await withTimeout(bot.waitForChunksToLoad(), 20_000, 'Nether chunks')
    await sleep(1500)
    const below = bot.blockAt(bot.entity.position.offset(0, -1, 0))?.name
    if (below !== 'netherrack') throw new Error(`stands on ${below} at ${bot.entity.position}`)
    const from = bot.entity.position.clone()
    await act('goTo', { x: x + 4, y: 70, z: z + 4, range: 1 })
    const moved = bot.entity.position.distanceTo(from)
    if (moved < 3) throw new Error(`moved only ${moved.toFixed(1)} in the Nether`)
    await reset()
    await until(() => /overworld/.test(bot.game.dimension), 15_000, 'back in the overworld')
    await sleep(1500)
    return `${moved.toFixed(1)} blocks walked on ${below}, back on ${bot.blockAt(bot.entity.position.offset(0, -1, 0))?.name}`
  })

  let next = null
  await step('leave and join again', async () => {
    const gone = new Promise((resolve) => player.on('playerLeft', (p) => { if (p.username === me) resolve() }))
    bot.quit('smoke relog')
    await withTimeout(gone, 10_000, 'other client sees her leave')
    await withTimeout(new Promise((resolve, reject) => {
      next = createBotInstance({
        host, port, auth: 'offline', username, version, config, logger: quiet,
        onSpawn: resolve,
        onEnd: (reason) => reject(new Error(`connection ended: ${reason}`)),
        onError: reject,
        onConnectTimeout: reject,
      })
    }), 45_000, 'second spawn')
    await until(() => player.players[me]?.entity, 10_000, 'other client sees her again')
    return `back at ${next.entity.position.floored()}`
  })
  try { player.quit() } catch {}
  return next
}

// Sei finds an "Open to LAN" world by its listening port and a status ping
// (no multicast, see lanDiscovery.js). The answer also carries the version.
async function lanStep() {
  await step('LAN discovery', async () => {
    const { discoverLanPort } = await import('../src/bot/adapter/minecraft/lanDiscovery.js')
    const found = await discoverLanPort({ timeoutMs: 8000 })
    if (found.port !== port) throw new Error(`found another world: ${JSON.stringify(found)}`)
    return JSON.stringify(found)
  })
}

function summary() {
  const failed = results.filter((r) => r.status === 'FAIL')
  console.log(`[smoke] ${results.length - failed.length}/${results.length} steps ok (${failed.length} failed)`)
  setTimeout(() => process.exit(failed.length ? 1 : 0), 500)
}

process.on('unhandledRejection', (e) => console.log(`[smoke] unhandledRejection: ${(e && e.stack) || e}`))
main().catch((e) => { record('harness', 'FAIL', (e && e.stack) || String(e)); summary() })
