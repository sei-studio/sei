import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it } from 'vitest'
import { watchDstDeeds } from './deeds.js'

let link, posts, at
const you = { guid: 2, prefab: 'wilson', x: 0, z: 0, flags: ['player'], name: 'Kai', product: null }
const thing = (guid, prefab, flags = [], more = {}) => ({ guid, prefab, x: 3, z: 3, flags, name: null, product: null, ...more })
function obs(world, things = [], who = you) {
  link.state.world = { day: 5, phase: 'day', season: 'autumn', caves: false, ...world }
  link.state.ents = new Map([who, ...things].filter(Boolean).map((e) => [e.guid, e]))
  at += 2000
  link.events.emit('obs')
}
const deeds = () => posts.map((p) => p.deed)
/** Without the days, which she tells anyway. */
const things = () => posts.filter((p) => p.deed !== 'day')

beforeEach(() => {
  at = 0
  posts = []
  link = { events: new EventEmitter(), state: { world: null, ents: new Map() }, session: 'w1', playerName: () => 'Kai', playerUserid: () => 'KU_1' }
  watchDstDeeds(link, (p) => posts.push(p), { now: () => at })
})

describe('what happens in the wild', () => {
  it('needs the player beside it', () => {
    const camp = [thing(3, 'campfire', ['fire', 'burning']), thing(4, 'researchlab'), thing(5, 'cookpot', ['stewer'], { product: 'meatballs' })]
    obs({ phase: 'night' }, camp, null)
    obs({ phase: 'night' }, camp, { ...you, x: 40 })
    obs({ phase: 'night' }, camp, { ...you, flags: ['player', 'companion'] })
    obs({ phase: 'night' }, camp, { ...you, name: 'Tom' })
    expect(things()).toEqual([])
    obs({ phase: 'night' }, camp)
    obs({ phase: 'night' }, camp)
    expect(things().map((p) => p.deed)).toEqual(['fire', 'machine', 'meal'])
    expect(things()[0]).toEqual({ type: 'deed', game: 'dontstarve', deed: 'fire', world: 'w1', day: 5 })
  })
  it('is no fire by day, no meal while it cooks or when it went wrong', () => {
    obs({ phase: 'day' }, [thing(3, 'campfire', ['fire', 'burning']), thing(5, 'cookpot', ['stewer', 'cooking'])])
    obs({ phase: 'night' }, [thing(3, 'evergreen', ['burning']), thing(5, 'cookpot', ['stewer'], { product: 'wetgoop' })])
    expect(things()).toEqual([])
  })
  it('sees the seasons turn and the hundredth morning, not what was so already', () => {
    for (const [season, day] of [['winter', 30], ['spring', 36], ['autumn', 80], ['winter', 92], ['winter', 100]]) for (let i = 0; i < 3; i++) obs({ season, day })
    expect(deeds()).toEqual(['day', 'day', 'day', 'winter', 'day', 'day100', 'day'])
    expect(posts[0]).toEqual({ type: 'deed', game: 'dontstarve', deed: 'day', world: 'w1', day: 30, season: 'winter' })
  })
  it('says the season of a day when both have turned, and what is left of it', () => {
    obs({ season: 'autumn', day: 20, seasonDays: 1 })
    obs({ season: 'autumn', day: 20, seasonDays: 1 })
    obs({ season: 'autumn', day: 21, seasonDays: 1 })
    obs({ season: 'winter', day: 21, seasonDays: 15 })
    obs({ season: 'winter', day: 21, seasonDays: 15 })
    expect(posts.filter((p) => p.deed === 'day').map((p) => [p.day, p.season, p.left])).toEqual([[20, 'autumn', 1], [21, 'winter', 15]])
  })
  it('names the world by its master shard, also when she came in the caves', () => {
    link.session = 'caves'
    link.worldSession = 'forest'
    obs({ caves: true }, [thing(4, 'researchlab')])
    expect(posts[0]).toMatchObject({ deed: 'machine', world: 'forest' })
  })
  it('knows the player died and came back, and nobody else', () => {
    link.events.emit('leaderghost', { userid: 'KU_1', ghost: false })
    link.events.emit('leaderghost', { userid: 'KU_2', ghost: true })
    link.events.emit('leaderghost', { userid: 'KU_1', ghost: true })
    link.events.emit('leaderghost', { userid: 'KU_1', ghost: false })
    expect(deeds()).toEqual(['died', 'back'])
  })
  it('sees that the player was dead already when she came (T904 review)', () => {
    obs({ season: 'winter', day: 30 }, [], null)
    obs({ season: 'winter', day: 30 }, [], { ...you, flags: ['player', 'ghost'] })
    obs({ season: 'winter', day: 30 }, [], { ...you, flags: ['player', 'ghost'] })
    link.events.emit('leaderghost', { userid: 'KU_1', ghost: false })
    expect(deeds()).toEqual(['died', 'day', 'back'])
    expect(posts[1].dead).toBe(true)
  })
  it('says nothing when it is not known who the player is', () => {
    link.playerUserid = () => ''
    obs({ phase: 'night' }, [thing(4, 'researchlab')])
    link.events.emit('leaderghost', { userid: '', ghost: true })
    expect(posts).toEqual([])
  })
})
