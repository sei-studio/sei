import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { composeSnapshot, createSnapshotComposer, followLine, farmChores, hostActivity, forecastWord, placeWords, overnightLine } from './observers/snapshot.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const obs = () => JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'obs-farm.json'), 'utf8'))

describe('stardew snapshot composer', () => {
  it('renders the recorded farm observation as the snapshot text the brain expects', () => {
    const text = composeSnapshot(obs(), { pinUsername: 'Ouen', worldTag: '#1 Sunny Farm', lastActionResult: 'water: watered 12 crops' })
    expect(text).toContain('world: #1 Sunny Farm')
    expect(text).toContain('location: Farm (farm)  your tile: [62,18]')
    expect(text).toContain('spring 3, year 1 (Wed)  time: 1:30 PM  weather: sunny')
    expect(text).toContain('energy: 210/270  health: 100/100  gold: 500g')
    expect(text).toContain('holding: Axe  watering can: 18/40')
    expect(text).toContain('inventory (9/36 slots): Axe, Hoe, Watering Can, Pickaxe, Scythe, Bamboo Pole, Rusty Sword, Parsnip Seeds x15, Leek x2')
    expect(text).toContain('around you (8 tiles): crops 24 (12 dry, 1 ready), empty soil 6, twigs 3, weeds 9, stones 5, water (south-east of you) [71,30]')
    expect(text).toContain('crops: Parsnip 2/5 (just south-west of you) [60,20]; Parsnip dry 2/5 (just south-west of you) [61,20]; Cauliflower READY (just south-west of you) [59,21]')
    expect(text).toContain('trees: #4 oak (north-east of you) [70,12]')
    expect(text).toContain('machines: #8 Furnace READY (just north-east of you) [65,14]')
    expect(text).toContain('#1 Ouen (player, host) (next to you) [63,18]')
    expect(text).toContain('#2 Green Slime (monster 24/24 hp) (north-west of you) [50,10]')
    expect(text).toContain('#9 Marnie (villager) (south-west of you) [55,22]')
    expect(text).toContain('ways out: #3 to BusStop (far east of you) [79,17]')
    expect(text).toContain('follow_target: Ouen')
    expect(text).toContain('owner Ouen: (next to you) [63,18]')
    expect(text).toContain('last_action_result: water: watered 12 crops')
    // Budget: the fixture is a busy farm and still well under ~1.2k tokens.
    expect(text.length).toBeLessThan(2400)
  })

  it('says the owner is on another map instead of inventing coordinates', () => {
    const o = obs()
    o.player = { ...o.player, location: 'Town', sameLocation: false, dist: -1 }
    const text = composeSnapshot(o, { pinUsername: 'Ouen' })
    expect(text).toContain('owner Ouen: in Town (a different map; call follow or come to reach them)')
  })

  it('keeps a held follow visible instead of reading as no follow (260924 playtest)', () => {
    // The old mod cleared the follow target on any commanded map change and
    // the snapshot said "(none)" for the rest of the session. The hold keeps
    // the target and names why the body is not trailing right now.
    const o = obs()
    o.location = 'Farm'
    o.followHold = 'FarmHouse'
    o.player = { ...o.player, location: 'FarmHouse', sameLocation: false, dist: -1 }
    const text = composeSnapshot(o, { pinUsername: 'Ouen', modVersion: '0.1.2' })
    expect(text).toContain('follow_target: Ouen (on hold while they stay in FarmHouse; picks up again when they leave it or come to you. unfollow to stop)')
    expect(text).not.toContain('follow_target: (none)')
  })

  it('renders the follow line for every mod state, old mods included', () => {
    expect(followLine({ follow: null }, true)).toBe('(none)')
    expect(followLine({}, true)).toBe('(none)')
    expect(followLine(null, true)).toBe('(none)')
    expect(followLine({ follow: 'Ouen' }, true)).toBe('Ouen')
    expect(followLine({ follow: 'Ouen', followHold: null }, true)).toBe('Ouen')
    expect(followLine({ follow: 'Ouen', sleeping: true }, true)).toBe('Ouen (resumes when you wake up)')
    expect(followLine({ follow: 'Ouen', followHold: 'Town' }, true)).toMatch(/^Ouen \(on hold while they stay in Town;/)
    // A mod before 0.1.2 ends follow on a trip and at night: never claim it holds.
    expect(followLine({ follow: 'Ouen', sleeping: true }, false)).toBe('Ouen')
    expect(followLine({ follow: 'Ouen', followHold: 'Town' }, false)).toBe('Ouen')
    expect(followLine({ follow: 'Ouen', followHold: 'Town' })).toBe('Ouen')
  })

  it('gates the held-follow wording on the mod version', () => {
    const o = obs()
    o.followHold = 'FarmHouse'
    const line = (v) => composeSnapshot(o, { modVersion: v }).split('\n').find((l) => l.startsWith('follow_target:'))
    expect(line('0.1.2')).toMatch(/on hold/)
    expect(line('0.2.0')).toMatch(/on hold/)
    expect(line('0.1.1')).toBe('follow_target: Ouen')
    expect(line(null)).toBe('follow_target: Ouen')
    // The live composer reads the version the adapter got in the welcome.
    let v = '0.1.1'
    const composer = createSnapshotComposer({ getObs: () => o, getModVersion: () => v })
    expect(composer.next()).toContain('follow_target: Ouen\n')
    v = '0.1.2'
    expect(composer.next()).toMatch(/follow_target: Ouen \(on hold/)
  })

  it('handles a missing observation and labels companions', () => {
    expect(composeSnapshot(null)).toMatch(/snapshot unavailable/)
    const o = obs()
    o.entities.push({ handle: '#12', kind: 'companion', name: 'Marv', x: 61, y: 18, dist: 1 })
    expect(composeSnapshot(o, { companions: ['Marv'] })).toContain('#12 Marv (companion)')
  })

  it('calls out inventory changes and health loss between ticks', () => {
    let current = obs()
    const composer = createSnapshotComposer({ getObs: () => current })
    const first = composer.next({})
    expect(first).not.toContain('INVENTORY JUST CHANGED')
    current = obs()
    current.inventory.push({ slot: 9, id: '(O)388', name: 'Wood', count: 8, kind: 'resource' })
    current.inventory[8].count = 1
    current.health = 80
    const second = composer.next({})
    expect(second).toContain('*** INVENTORY JUST CHANGED ***: +8 Wood, -1 Leek')
    expect(second).toContain('recent_events: health -20')
    composer.reset()
    expect(composer.next({})).not.toContain('INVENTORY JUST CHANGED')
  })

  it('lists the farm\'s chores, with the farm-wide calls only for a 0.1.3 mod', () => {
    const o = { ...obs(), farm: { crops: 24, dryCrops: 12, readyCrops: 1, soil: 6 }, wateringCan: { left: 0, max: 40 } }
    const now = farmChores(o, { modVersion: '0.1.3' })
    expect(now).toEqual([
      '12 dry crops on the farm (water scope "farm")',
      '1 crop ready to harvest on the farm (harvest scope "farm")',
      '#8 Furnace ready to empty (harvest with its #N)',
      'Leek x2 in your bag to ship or give (unless the player wants it kept)',
    ])
    const old = farmChores(o, { modVersion: '0.1.2' })
    expect(old).toEqual([
      '12 dry crops on the farm (water() covers those within 20 tiles of you)',
      '1 crop ready to harvest on the farm (harvest() covers those within 20 tiles of you)',
      '#8 Furnace ready to empty (harvest with its #N)',
      'the watering can is empty (water() a water tile to refill, nearest [71,30])',
    ])
    expect(farmChores(null)).toEqual([])
    expect(farmChores({ farm: { dryCrops: 0, readyCrops: 0 } }, { modVersion: '0.1.3' })).toEqual([])
  })

  it('renders the chores line after the player line, and none when there is nothing to do', () => {
    const o = { ...obs(), farm: { crops: 24, dryCrops: 12, readyCrops: 0 }, host: { name: 'Ouen', money: 500, holding: 'Watering Can' } }
    const text = composeSnapshot(o, { pinUsername: 'Ouen', modVersion: '0.1.3' })
    const lines = text.split('\n')
    const hostAt = lines.findIndex((l) => l.startsWith('player Ouen: holding Watering Can, 500g'))
    expect(hostAt).toBeGreaterThan(-1)
    expect(lines[hostAt + 1]).toMatch(/^chores: 12 dry crops on the farm \(water scope "farm"\); #8 Furnace ready to empty/)
    const quiet = { ...obs(), farm: { crops: 0 }, tiles: { ...obs().tiles, machines: [] }, inventory: [] }
    expect(composeSnapshot(quiet, { modVersion: '0.1.3' })).not.toMatch(/^chores:/m)
  })

  it('says what the player is doing and tomorrow\'s weather when the mod reports it', () => {
    expect(hostActivity({ holding: 'Hoe' })).toBe('holding Hoe')
    expect(hostActivity({ menu: 'ShopMenu', holding: 'Hoe' })).toBe('busy: shopping, holding Hoe')
    expect(hostActivity({ menu: 'SomeModMenu' })).toBe('busy: in a menu')
    expect(hostActivity({ inEvent: true, menu: 'DialogueBox' })).toBe('busy: watching a cutscene')
    expect(hostActivity({})).toBe('')
    expect(hostActivity(null)).toBe('')
    expect(forecastWord('Rain')).toBe('rain')
    expect(forecastWord('GreenRain')).toBe('green rain')
    expect(forecastWord('Festival')).toBe('festival day')
    expect(forecastWord('')).toBeNull()
    expect(forecastWord('SomethingNew')).toBeNull()
    const text = composeSnapshot({ ...obs(), tomorrow: 'Storm' }, {})
    expect(text).toContain('weather: sunny (tomorrow: storm)')
    // An older mod sends neither: the lines read as before.
    const before = composeSnapshot(obs(), {})
    expect(before).toContain('weather: sunny\n')
    expect(before).not.toMatch(/tomorrow|busy:/)
  })

  // T724 (261219): coordinates were read aloud in 27% of the neutral test's
  // sessions. Every tile is in brackets the Targets rule calls tool-only, and
  // each listed thing has words she can say instead.
  it('prints tiles only in brackets, each with words for where it is', () => {
    const text = composeSnapshot(obs(), { pinUsername: 'Ouen' })
    expect(text).not.toMatch(/@\d+,\d+/)
    expect(text).not.toMatch(/(^|[^\[\d])\d+,\d+(?![\d\]])/m)
    expect(text).toMatch(/^tiles: the numbers in square brackets are map tiles for your tool calls\. The player never sees them/m)
    // Every bracketed tile on a list line has its words right before it.
    for (const line of text.split('\n').filter((l) => /^\s+(crops|trees|rocks|forage|chests|machines|#\d)/.test(l))) {
      for (const m of line.matchAll(/\[(\d+),(\d+)\]/g)) {
        expect(line.slice(0, m.index)).toMatch(/\((next to you|(just |far )?(north|south)?-?(east|west)? ?of you)\) $/)
      }
    }
  })

  it('turns a tile into words relative to her', () => {
    const me = { x: 10, y: 10 }
    expect(placeWords(11, 10, me)).toBe('next to you')
    expect(placeWords(13, 10, me)).toBe('just east of you')
    expect(placeWords(10, 6, me)).toBe('just north of you')
    expect(placeWords(18, 3, me)).toBe('north-east of you')
    expect(placeWords(-20, 12, me)).toBe('far west of you')
    expect(placeWords(5, 15, me)).toBe('south-west of you')
    expect(placeWords(5, 15, null)).toBe('')
  })

  it('marks villagers as the player\'s to talk with and gift, where she reads their names', () => {
    expect(composeSnapshot(obs(), {})).toMatch(/^nearby entities \(villagers are the player's to talk with, pass messages to and give gifts to; you can walk up and stand with one, but you cannot speak with them or hear them\):$/m)
    const o = obs()
    o.entities = o.entities.filter((e) => e.kind !== 'villager')
    expect(composeSnapshot(o, {})).toMatch(/^nearby entities:$/m)
  })

  it('frames the farm chores as for later while she is out with the player', () => {
    const o = obs()
    o.farm = { crops: 24, dryCrops: 12, readyCrops: 1, deadCrops: 0 }
    expect(composeSnapshot(o, { modVersion: '0.1.3' })).toMatch(/^chores: 12 dry crops on the farm \(water scope "farm"\)/m)
    // In town with the player beside her, nobody asked: still for later.
    const town = { ...o, location: 'Town', locationKind: 'outdoors' }
    const t1 = composeSnapshot(town, { modVersion: '0.1.3' })
    expect(t1).toMatch(/^farm chores for when you are back home \(you are out with the player now\): 12 dry crops on the farm; 1 crop ready/m)
    expect(t1).not.toMatch(/scope "farm"/)
    // In town on her own (the player is home): the hints stay.
    const alone = { ...town, player: { ...o.player, location: 'Farm', sameLocation: false } }
    expect(composeSnapshot(alone, { modVersion: '0.1.3' })).toMatch(/^chores: 12 dry crops on the farm \(water scope "farm"\)/m)
    // Asked along and a map behind them: for later too.
    expect(composeSnapshot(alone, { modVersion: '0.1.3', askedAlong: 'Ouen' })).toMatch(/^farm chores for when you are back home/m)
    expect(composeSnapshot({ ...town, follow: 'Ouen' }, { askedAlong: 'Ouen' })).toMatch(/^follow_target: Ouen \(Ouen asked you to come along\./m)
    expect(composeSnapshot({ ...town, follow: 'Ouen' }, {})).toMatch(/^follow_target: Ouen$/m)
  })

  it('says what the gold did overnight, through the morning only', () => {
    expect(overnightLine({ player: 620, own: 500 }, { player: 558, own: 500 })).toBe("the player's gold went from 620g last night to 558g this morning (62g less)")
    expect(overnightLine({ player: 620, own: 500 }, { player: 620, own: 500 })).toBe(null)
    expect(overnightLine({ player: 100, own: 500 }, { player: 310, own: 450 })).toBe("the player's gold went from 100g last night to 310g this morning (210g more); your gold went from 500g to 450g (50g less)")
    let cur = { ...obs(), season: 'spring', day: 5, time: 2550, host: { name: 'Ouen', money: 620 } }
    const c = createSnapshotComposer({ getObs: () => cur })
    expect(c.next()).not.toMatch(/^overnight:/m)
    cur = { ...cur, day: 6, time: 600, host: { name: 'Ouen', money: 558 } }
    expect(c.next()).toMatch(/^overnight: the player stayed up past 2 AM and passed out on the farm, and you were there too\. They woke up in bed at home this morning\. The player's gold went from 620g last night to 558g this morning \(62g less\)$/m)
    cur = { ...cur, time: 1130 }
    expect(c.next()).toMatch(/^overnight:/m)
    cur = { ...cur, time: 1200 }
    expect(c.next()).not.toMatch(/^overnight:/m)
  })

  it('T797: says where the player passed out, mines or farm, before the gold', () => {
    const mines = { player: 1460, own: 500, time: 2600, playerAt: 'UndergroundMine14', meAt: 'UndergroundMine14' }
    expect(overnightLine(mines, { player: 1314, own: 500 })).toBe("the player stayed up past 2 AM and passed out in the mines, level 14, and you were there too. They woke up in bed at home this morning. The player's gold went from 1460g last night to 1314g this morning (146g less)")
    // Seen last at 1:50 AM: the gold they lost overnight says they passed out.
    const farm = { player: 620, own: 500, time: 2550, playerAt: 'Farm', meAt: 'FarmHouse' }
    expect(overnightLine(farm, { player: 558, own: 500 })).toBe("the player stayed up past 2 AM and passed out on the farm, while you were in the farmhouse. They woke up in bed at home this morning. The player's gold went from 620g last night to 558g this morning (62g less)")
    // Went to bed before 2 AM and the bin paid out: the old line, no pass-out.
    const bed = { player: 620, own: 500, time: 2300, playerAt: 'FarmHouse', meAt: 'FarmHouse' }
    expect(overnightLine(bed, { player: 900, own: 500 })).toBe("the player's gold went from 620g last night to 900g this morning (280g more)")
    expect(overnightLine(bed, { player: 620, own: 500 })).toBe(null)
    // Through the composer: the player's map comes from the player line of the last snapshot.
    const base = obs()
    let cur = { ...base, location: 'UndergroundMine14', locationKind: 'mine', season: 'spring', day: 9, time: 2550, host: { name: 'Ouen', money: 1460 }, player: { ...base.player, location: 'UndergroundMine14', sameLocation: true } }
    const c = createSnapshotComposer({ getObs: () => cur })
    c.next()
    cur = { ...cur, location: 'FarmHouse', locationKind: 'farmhouse', day: 10, time: 600, host: { name: 'Ouen', money: 1314 }, player: { ...base.player, location: 'FarmHouse', sameLocation: true } }
    expect(c.next()).toMatch(/^overnight: the player stayed up past 2 AM and passed out in the mines, level 14, and you were there too\. .*\(146g less\)$/m)
  })

  it('T797: mine ladders read as going down', () => {
    const o = { ...obs(), location: 'UndergroundMine14', locationKind: 'mine' }
    o.tiles = { ...o.tiles, ladders: [{ handle: '#45', x: o.x + 6, y: o.y, kind: 'ladder', dist: 6 }, { handle: '#46', x: o.x, y: o.y + 3, kind: 'shaft', dist: 3 }] }
    const text = composeSnapshot(o, {})
    expect(text).toMatch(/^ {2}ladders down \(each one leads deeper and none of them goes up; to leave the mines, follow the player out\): #45 ladder down to level 15 \(east of you\) \[\d+,\d+\]; #46 shaft down \(drops you several levels\)/m)
    expect(text).not.toMatch(/#45 ladder(?! down)/)
  })
})
