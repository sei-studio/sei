// T724 (261219): a follow the player asked for holds her own cross-map
// errands off until they let her go. Pure hold first, then the adapter path
// through the fake mod.
import { describe, it, expect, afterEach } from 'vitest'
import { createFakeMod } from '../../../../scripts/fake-stardew-mod.mjs'
import { createStardewClient } from './client.js'
import { createStardewAdapter } from './index.js'
import { createErrandHold, destinationOf, isHomeMap, playerMapOf } from './errand.js'

const inShop = (over = {}) => ({
  location: 'SeedShop', locationKind: 'indoors', x: 6, y: 18, follow: 'Mika',
  player: { name: 'Mika', location: 'SeedShop', x: 7, y: 18, sameLocation: true, dist: 1 },
  ...over,
})
const PLAYER = { playerTurn: true }
const OWN = { playerTurn: false }

describe('errand hold (pure)', () => {
  it('reads where each verb would take her', () => {
    expect(destinationOf('water', { scope: 'farm' })).toBe('Farm')
    expect(destinationOf('harvest', { scope: 'farm' })).toBe('Farm')
    expect(destinationOf('water', {})).toBe(null)
    expect(destinationOf('ship', {})).toBe('Farm')
    expect(destinationOf('goTo', { location: 'Town' })).toBe('Town')
    expect(destinationOf('goTo', { x: 3, y: 4 })).toBe(null)
    expect(destinationOf('chop', { target: '#4' })).toBe(null)
    expect(isHomeMap('FarmHouse')).toBe(true)
    expect(isHomeMap('SeedShop', 'indoors')).toBe(false)
    expect(playerMapOf(inShop())).toBe('SeedShop')
    expect(playerMapOf({ location: 'Town', player: { location: 'SeedShop', sameLocation: false } })).toBe('SeedShop')
  })

  it('a follow on the player\'s turn holds her own trip home until they let her go', () => {
    const h = createErrandHold()
    const obs = inShop()
    h.note('follow', { player: 'Mika' }, PLAYER, 'following Mika', obs)
    expect(h.askedBy(obs)).toBe('Mika')
    // Her own turn (idle tick, action_complete continuation): held.
    expect(h.check('water', { scope: 'farm' }, OWN, obs)).toMatch(/^not started: Mika asked you to come along and is in Pierre's shop, and this would take you to the farm on your own/)
    expect(h.check('ship', {}, OWN, obs)).toMatch(/^not started/)
    expect(h.check('goTo', { location: 'Farm' }, OWN, obs)).toMatch(/^not started/)
    expect(h.check('unfollow', {}, OWN, obs)).toMatch(/^still following: Mika asked you to come along to Pierre's shop and has not let you go yet/)
    // Work where they are is fine, and so is anything on the player's turn.
    expect(h.check('buy', { item: 'Parsnip Seeds', qty: 5 }, OWN, obs)).toBe(null)
    expect(h.check('water', {}, OWN, obs)).toBe(null)
    expect(h.check('goTo', { location: 'SeedShop' }, OWN, obs)).toBe(null)
    expect(h.check('water', { scope: 'farm' }, PLAYER, obs)).toBe(null)
    expect(h.check('unfollow', {}, PLAYER, obs)).toBe(null)
    // A path that does not say whose turn it is is never held.
    expect(h.check('water', { scope: 'farm' }, {}, obs)).toBe(null)
  })

  it('ends when the player lets her go, sends her off, or the follow ends', () => {
    const h = createErrandHold()
    const obs = inShop()
    h.note('follow', { player: 'Mika' }, PLAYER, 'following Mika', obs)
    h.note('unfollow', {}, PLAYER, 'stopped following', obs)
    expect(h.askedBy(obs)).toBe(null)
    expect(h.check('water', { scope: 'farm' }, OWN, obs)).toBe(null)

    h.note('follow', {}, PLAYER, 'following Mika', obs)
    expect(h.askedBy(obs)).toBe('Mika')
    h.note('water', { scope: 'farm' }, PLAYER, 'watered 12 crops on the farm', obs)
    expect(h.askedBy(obs)).toBe(null)

    h.note('follow', {}, PLAYER, 'following Mika', obs)
    expect(h.askedBy({ ...obs, follow: null })).toBe(null)
  })

  it('a follow she starts on her own, or one that failed, does not hold her', () => {
    const h = createErrandHold()
    h.note('follow', {}, OWN, 'following Mika', inShop())
    expect(h.askedBy(inShop())).toBe(null)
    h.note('follow', {}, PLAYER, 'failed: no player', inShop())
    expect(h.askedBy(inShop())).toBe(null)
    // Re-calling follow on her own keeps a hold the player started.
    h.note('follow', {}, PLAYER, 'following Mika', inShop())
    h.note('follow', {}, OWN, 'following Mika', inShop())
    expect(h.askedBy(inShop())).toBe('Mika')
  })

  it('lifts at home and at a festival, where holding her would only strand her', () => {
    const h = createErrandHold()
    h.note('follow', {}, PLAYER, 'following Mika', inShop())
    const home = inShop({ location: 'Farm', locationKind: 'farm', player: { name: 'Mika', location: 'Farm', sameLocation: true } })
    expect(h.check('water', { scope: 'farm' }, OWN, home)).toBe(null)
    expect(h.check('unfollow', {}, OWN, home)).toBe(null)
    const fest = inShop({ location: 'Town', player: { name: 'Mika', location: 'Temp', sameLocation: false } })
    expect(h.check('water', { scope: 'farm' }, OWN, fest)).toBe(null)
  })
})

describe('errand hold through the adapter', () => {
  const quiet = { info: () => {}, warn: () => {}, error: () => {} }
  let mod = null
  let client = null
  afterEach(async () => {
    try { client?.close() } catch {}
    client = null
    if (mod) { await mod.close(); mod = null }
  })

  it('refuses her own farm-wide water from the shop without sending it, and the snapshot says she was asked along', async () => {
    mod = createFakeMod({ obsHz: 0, commandDelayMs: 5, modVersion: '0.1.3' })
    const port = await mod.ready
    client = createStardewClient({ port, token: 'test-token', logger: quiet })
    await client.connect()
    expect((await client.request({ t: 'spawn', name: 'Sui' })).ok).toBe(true)
    mod.state.obsPatch = {
      location: 'SeedShop', locationKind: 'indoors', x: 6, y: 18, follow: 'Mika',
      player: { name: 'Mika', location: 'SeedShop', x: 7, y: 18, sameLocation: true, dist: 1 },
      farm: { crops: 24, dryCrops: 12, readyCrops: 1, deadCrops: 0, soil: 6, debris: 0 },
    }
    const adapter = createStardewAdapter({ client, config: { persona: {} }, botUsername: 'Sui', logger: quiet })
    await adapter.refreshObservation()
    const sent = []
    mod.state.commandOverride = (name) => { sent.push(name); return null }

    expect(await adapter.executeAction('follow', { player: 'Mika' }, { playerTurn: true })).toMatch(/following Mika/)
    const held = await adapter.executeAction('water', { scope: 'farm' }, { playerTurn: false })
    expect(held).toMatch(/^not started: Mika asked you to come along/)
    expect(sent).toEqual(['follow'])

    const text = adapter.createSnapshotComposer().next({})
    expect(text).toMatch(/^follow_target: Mika \(Mika asked you to come along\. Going with them is their task for you and comes before your own goals and the farm chores/m)
    // The farm's work reads as for later, without the hint that walks her home.
    expect(text).toMatch(/^farm chores for when you are back home \(you are out with the player now\): 12 dry crops on the farm; 1 crop ready to harvest on the farm/m)
    expect(text).not.toMatch(/scope "farm"/)

    // The player sends her home on their own turn: it runs and the hold ends.
    expect(await adapter.executeAction('water', { scope: 'farm' }, { playerTurn: true })).not.toMatch(/^not started/)
    expect(sent).toEqual(['follow', 'water'])
    expect(adapter.createSnapshotComposer().next({})).not.toMatch(/asked you to come along/)
  })
})
