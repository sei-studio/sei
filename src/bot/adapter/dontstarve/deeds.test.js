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
    expect(posts).toEqual([])
    obs({ phase: 'night' }, camp)
    obs({ phase: 'night' }, camp)
    expect(deeds()).toEqual(['fire', 'machine', 'meal'])
    expect(posts[0]).toEqual({ type: 'deed', game: 'dontstarve', deed: 'fire', world: 'w1', day: 5 })
  })
  it('is no fire by day, no meal while it cooks or when it went wrong', () => {
    obs({ phase: 'day' }, [thing(3, 'campfire', ['fire', 'burning']), thing(5, 'cookpot', ['stewer', 'cooking'])])
    obs({ phase: 'night' }, [thing(3, 'evergreen', ['burning']), thing(5, 'cookpot', ['stewer'], { product: 'wetgoop' })])
    expect(posts).toEqual([])
  })
  it('sees the seasons turn and the hundredth morning, not what was so already', () => {
    obs({ season: 'winter', day: 30 })
    obs({ season: 'winter', day: 30 })
    expect(deeds()).toEqual(['winterday'])
    posts.length = 0
    obs({ season: 'spring', day: 36 })
    obs({ season: 'autumn', day: 80 })
    obs({ season: 'winter', day: 92 })
    obs({ season: 'winter', day: 100 })
    obs({ season: 'winter', day: 100 })
    expect(deeds()).toEqual(['spring', 'winter', 'winterday', 'winterday', 'day100'])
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
    expect(deeds()).toEqual(['winterday', 'died', 'back'])
  })
  it('says nothing when it is not known who the player is', () => {
    link.playerUserid = () => ''
    obs({ phase: 'night' }, [thing(4, 'researchlab')])
    link.events.emit('leaderghost', { userid: '', ghost: true })
    expect(posts).toEqual([])
  })
})
