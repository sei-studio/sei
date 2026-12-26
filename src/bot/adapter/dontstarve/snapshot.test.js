import { describe, it, expect } from 'vitest'
import { createObservationState, createHandleRegistry } from './protocol.js'
import { createSnapshotComposer } from './observers/snapshot.js'
import { createFakeMod } from '../../../../scripts/fake-dst-mod.mjs'

function fixtureState() {
  const st = createObservationState()
  const mod = createFakeMod({ botPort: 1, token: 'x' })
  const frame = mod.frame(true)
  frame.self.hunger = 30
  frame.self.inlight = false
  st.apply(frame)
  st.world.phase = 'night'
  return { st, mod }
}

describe('DST snapshot composer', () => {
  it('renders the clock, vitals, inventory, buckets with #N handles, follow state and the last result under ~1k tokens', () => {
    const { st } = fixtureState()
    const handles = createHandleRegistry()
    const composer = createSnapshotComposer({ state: st, handles, dst: { prefab: 'wigfrid', label: 'Fake World' }, getBodyState: () => ({ fight: true, followLabel: 'Steve' }) })
    const text = composer.next({ lastActionResult: 'gathered 3 twigs', inFlight: null, pinUsername: 'Steve', worldTag: '#1 Fake World' })
    expect(text).toContain('world: #1 Fake World | day 3 autumn, night')
    expect(text).toContain('you: Wigfrid at (10, -20) | health 150/150 hunger 30/150 sanity 180/200')
    expect(text).toContain('IN THE DARK')
    expect(text).toContain('inventory (4): axe, log x4, berries x3, twigs x2')
    expect(text).toContain('equipped: hands=axe')
    expect(text).toMatch(/follow: Steve \(your body goes after them when they walk off, until you call unfollow\) \| fight back when hit: on/)
    expect(text).toMatch(/players: Steve #\d+ \(/)
    expect(text).toMatch(/threats: spider #\d+ \([\d.]+m, 100% hp\)/)
    expect(text).toMatch(/choppable: evergreen #\d+/)
    expect(text).toMatch(/mineable: rock1 #\d+/)
    expect(text).toMatch(/pickable: (sapling|grass|berrybush) #\d+/)
    expect(text).toMatch(/on the ground: flint #\d+/)
    expect(text).toMatch(/chests: treasurechest #\d+/)
    expect(text).toMatch(/stations: researchlab #\d+/)
    expect(text).toContain('last_action_result: gathered 3 twigs')
    // Budget: the fixture is a busy scene; ~4 chars per token.
    expect(text.length).toBeLessThan(4000)
    // Handles are stable across turns.
    const again = composer.next({ lastActionResult: null, inFlight: { name: 'gather', progress: { have: 1 } } })
    const h1 = /spider (#\d+)/.exec(text)[1]
    expect(again).toContain(`spider ${h1}`)
    expect(again).toContain('in_flight: gather ({"have":1})')
    expect(again).toContain('last_action_result: none')
  })

  it('flags an inventory change loudly and a health drop quietly', () => {
    const { st, mod } = fixtureState()
    const composer = createSnapshotComposer({ state: st, handles: createHandleRegistry(), dst: { prefab: 'wilson' } })
    composer.next({})
    const f = mod.frame(false)
    f.self.inv = [...f.self.inv, { g: 3999, p: 'flint', q: 2, f: [] }]
    f.self.hp = 120
    st.apply(f)
    const text = composer.next({})
    expect(text).toContain('*** INVENTORY JUST CHANGED ***: +2 flint')
    expect(text).toContain('recent_events: health -30')
  })

  it('261212: a player who is a ghost is marked as one', () => {
    const { st, mod } = fixtureState()
    const composer = createSnapshotComposer({ state: st, handles: createHandleRegistry(), dst: { prefab: 'wilson' } })
    const f = mod.frame(true)
    f.ents = f.ents.map((e) => (e.n === 'Steve' ? { ...e, f: [...e.f, 'ghost'] } : e))
    st.apply(f)
    expect(composer.next({})).toMatch(/Steve [^\n]*a GHOST, needs reviving/)
  })

  it('says so when no observation has arrived', () => {
    const st = createObservationState()
    const composer = createSnapshotComposer({ state: st, handles: createHandleRegistry(), dst: {} })
    expect(composer.next({})).toMatch(/snapshot unavailable/)
  })

  it('mod 0.3.0: season countdown, what the player is doing, who a creature attacks, habits and heads-up', () => {
    const st = createObservationState()
    const mod = createFakeMod({ botPort: 1, token: 'x' })
    const frame = mod.frame(true)
    frame.world.seasondays = 2
    const player = frame.ents.find((e) => e.f.includes('player'))
    Object.assign(player, { a: 'chop', at: 'evergreen', hold: 'axe', hu: 0.2, sa: 0.9 })
    frame.ents.find((e) => e.p === 'spider').t = player.g
    st.apply(frame)
    const composer = createSnapshotComposer({
      state: st, handles: createHandleRegistry(), dst: { prefab: 'wilson' }, getBodyState: () => ({ fight: true }),
      getSelfGuid: () => 9001, getHabits: () => ['made a torch for tonight', 'fed the campfire with log (x2)'],
    })
    const text = composer.next({ lastActionResult: null })
    expect(text).toContain('day 3 autumn (2 days left), day')
    expect(text).toMatch(/Steve #\d+ \([\d.]+m, chopping evergreen, holding axe, hunger 20%, sanity 90%\)/)
    expect(text).toMatch(/spider #\d+ \([\d.]+m, [^)]*attacking Steve/)
    expect(text).toContain('your_habits (done on your own lately): made a torch for tonight; fed the campfire with log (x2)')
    expect(text).toMatch(/heads_up: winter starts in 2 days; Steve is hungry \(20%\); spider is attacking Steve/)
  })

  it('an older helper sends none of the new fields and the lines stay out', () => {
    const { st } = fixtureState()
    const composer = createSnapshotComposer({ state: st, handles: createHandleRegistry(), dst: { prefab: 'wilson' }, getBodyState: () => ({ fight: true }) })
    const text = composer.next({ lastActionResult: null })
    expect(text).not.toContain('your_habits')
    expect(text).not.toContain('days left')
    expect(text).not.toMatch(/holding|attacking/)
  })
  it('says how far the follow target is once it is out of sight (helper 0.3.2), and that a command leaves it behind', () => {
    const st = createObservationState()
    const mod = createFakeMod({ botPort: 1, token: 'x' })
    const frame = mod.frame(true)
    frame.self.follow = 99999
    frame.self.followd = 82.4
    st.apply(frame)
    const handles = createHandleRegistry()
    const composer = createSnapshotComposer({ state: st, handles, getBodyState: () => ({ fight: true, followLabel: 'Steve' }) })
    expect(composer.next({})).toContain('follow: Steve (82m away, out of sight: while another command runs you stay behind) | fight back')
    // An older helper sends no distance: the target is simply not in sight.
    const st2 = createObservationState()
    const f2 = createFakeMod({ botPort: 1, token: 'x' }).frame(true)
    f2.self.follow = 99999
    st2.apply(f2)
    const c2 = createSnapshotComposer({ state: st2, handles: createHandleRegistry(), getBodyState: () => ({ fight: true, followLabel: 'Steve' }) })
    expect(c2.next({})).toContain('follow: Steve (over 24m away, out of sight')
    // Close by: no note.
    const st3 = createObservationState()
    const f3 = createFakeMod({ botPort: 1, token: 'x' }).frame(true)
    f3.self.followd = 3
    st3.apply(f3)
    const c3 = createSnapshotComposer({ state: st3, handles: createHandleRegistry(), getBodyState: () => ({ fight: true, followLabel: 'Steve' }) })
    expect(c3.next({})).not.toContain('out of sight')
  })

  it('T814: the follow line says what the body does when the player walks off, following or not', () => {
    const mk = (self, followLabel) => {
      const st = createObservationState()
      const f = createFakeMod({ botPort: 1, token: 'x' }).frame(true)
      Object.assign(f.self, self)
      st.apply(f)
      const text = createSnapshotComposer({ state: st, handles: createHandleRegistry(), getBodyState: () => ({ fight: true, followLabel }) }).next({})
      return /follow: (.*?) \| fight back/.exec(text)[1]
    }
    expect(mk({ followd: 4, keepup: false }, 'Steve')).toBe('Steve (your body goes after them when they walk off, until you call unfollow)')
    const stay = mk({ follow: undefined, followd: undefined, keepup: false }, null)
    expect(stay).toBe('nobody (you stay where you are when players walk off; follow makes you go with them again)')
    // The one she followed left the world: the body follows nobody, whatever was asked last.
    expect(mk({ follow: undefined, followd: undefined, keepup: false }, 'Steve')).toBe(stay)
    // On a job the body does not simply walk after them (review of T814).
    expect(mk({ followd: 4, keepup: false, cmd: 'c1', cmdfirst: true }, 'Steve')).toBe('Steve (your body stays with your job and goes after them once it is done, until you call unfollow)')
    expect(mk({ followd: 4, keepup: false, cmd: 'c1', cmdfirst: false }, 'Steve')).toBe('Steve (when they walk off, your body leaves the job and goes with them, until you call unfollow)')
    // An older helper does not say whom it follows when it has no target: trust what was asked.
    expect(mk({ follow: undefined }, 'Steve')).toMatch(/^Steve \(your body goes after them/)
  })

  it('T814: once they are apart, the follow line says which of the two walked away', () => {
    const LEADER = 2001
    // Each frame: where she and the player are. The player is only listed within 24.
    const line = (frames, self = {}) => {
      const st = createObservationState()
      const mod = createFakeMod({ botPort: 1, token: 'x' })
      for (const [x, lx] of frames) {
        const f = mod.frame(true)
        const d = Math.abs(lx - x)
        Object.assign(f.self, { x, z: 0, follow: LEADER, followd: d, keepup: false }, self)
        f.ents = d <= 24 ? [{ g: LEADER, p: 'wendy', n: 'Steve', x: lx - x, z: 0, f: ['player'] }] : []
        st.apply(f)
      }
      const text = createSnapshotComposer({ state: st, handles: createHandleRegistry(), getBodyState: () => ({ fight: true, followLabel: 'Steve' }) }).next({})
      return /follow: (.*?) \| fight back/.exec(text)[1]
    }
    // She went off on a job; the player has not moved (seen, then out of sight).
    expect(line([[0, 4], [-10, 4], [-15, 4]])).toMatch(/^Steve \(19m away: you walked away from them, and they are still about where you left them; your body goes after them when they walk off\)$/)
    expect(line([[0, 4], [-20, 4], [-45, 4]])).toBe('Steve (49m away, out of sight: you have come 45m from where you two were last together)')
    expect(line([[0, 4], [-45, 4]], { cmdfirst: true })).toBe('Steve (49m away, out of sight: you have come 45m from where you two were last together; while another command runs you stay behind)')
    // The player walked off and she did not.
    expect(line([[0, 4], [0, 20]])).toMatch(/^Steve \(20m away: they walked away, you stayed about where you were; /)
    expect(line([[0, 4], [0, 34]])).toBe('Steve (34m away, out of sight: you are still about where you two were last together)')
    // Both walked: neither is blamed, in sight or out of it (review of T814:
    // 45 one way and 44 another read as "they are still where you left them").
    expect(line([[0, 4], [-9, 13]])).toMatch(/^Steve \(your body goes/)
    expect(line([[0, 4], [20, 50]])).toBe('Steve (30m away, out of sight: you have come 20m from where you two were last together)')
    // She trailed after a player who was walking when last seen: no "you have come 80m".
    expect(line([[0, 4], [5, 20], [40, 60], [80, 120]])).toBe('Steve (40m away, out of sight)')
    // Back together, then apart again: only the last parting counts.
    expect(line([[0, 4], [-45, 4], [2, 4], [2, 40]])).toMatch(/you are still about where you two were last together/)
    expect(line([[0, 4], [5, 20], [18, 22], [-30, 22]])).toBe('Steve (52m away, out of sight: you have come 48m from where you two were last together)')
    // Never seen together (Play pressed far from the player): no claim.
    expect(line([[0, 40]])).toBe('Steve (40m away, out of sight)')
  })
})

describe('DST snapshot: backpack, full bag, stations (helper 0.3.5)', () => {
  function compose(mutate) {
    const st = createObservationState()
    const mod = createFakeMod({ botPort: 1, token: 'x' })
    const frame = mod.frame(true)
    mutate(frame)
    st.apply(frame)
    const composer = createSnapshotComposer({ state: st, handles: createHandleRegistry(), dst: { prefab: 'wilson' } })
    return { st, composer, mod }
  }

  it('lists the backpack and says when no slot is left', () => {
    const { composer } = compose((f) => {
      f.self.pack = [{ g: 9001, p: 'meat', q: 2, f: ['eat'] }]
      f.self.free = 0
    })
    const text = composer.next({})
    expect(text).toMatch(/inventory \(4, FULL: no empty slot/)
    expect(text).toContain('backpack (1): meat x2')
  })

  it('says nothing about a backpack or a full bag for an older helper', () => {
    const { composer } = compose(() => {})
    const text = composer.next({})
    expect(text).toContain('inventory (4): axe')
    expect(text).not.toContain('backpack')
    expect(text).not.toContain('FULL')
  })

  it('sums stacks of one kind in the change line, across bag and backpack', () => {
    const { st, composer, mod } = compose((f) => {
      f.self.inv = [{ g: 1, p: 'log', q: 40, f: [] }, { g: 2, p: 'log', q: 3, f: [] }]
      f.self.pack = []
    })
    composer.next({})
    const next = mod.frame(true)
    next.self.inv = [{ g: 1, p: 'log', q: 40, f: [] }, { g: 2, p: 'log', q: 5, f: [] }]
    next.self.pack = [{ g: 3, p: 'flint', q: 1, f: [] }]
    st.apply(next)
    const text = composer.next({})
    expect(text).toMatch(/\+2 log/)
    expect(text).toMatch(/\+1 flint/)
    expect(text).not.toMatch(/-\d+ log/)
  })

  it('T814: what she puts on or takes off is not a change; what breaks, burns out or falls off is', () => {
    const inv = (...ps) => ps.map((p, i) => ({ g: 100 + i, p, q: 1, f: [] }))
    const eq = (o) => Object.fromEntries(Object.entries(o).map(([slot, p], i) => [slot, { g: 200 + i, p, q: 1, f: ['equip'] }]))
    // One composer over a list of [bag, equipped, backpack] states: the change line of each step.
    const steps = (...list) => {
      const st = createObservationState()
      const mod = createFakeMod({ botPort: 1, token: 'x' })
      const composer = createSnapshotComposer({ state: st, handles: createHandleRegistry(), dst: { prefab: 'wilson' } })
      return list.map(([bag, worn, pack]) => {
        const f = mod.frame(true)
        f.self.inv = inv(...bag)
        f.self.equip = eq(worn)
        if (pack) f.self.pack = inv(...pack)
        st.apply(f)
        return /INVENTORY JUST CHANGED \*\*\*: (.*)/.exec(composer.next({}))?.[1] ?? null
      }).slice(1)
    }
    // Equip, unequip, swap a torch for a spear, armour and hat on.
    expect(steps([['spear', 'torch'], {}], [['torch'], { hands: 'spear' }], [['spear', 'torch'], {}])).toEqual([null, null])
    expect(steps([['spear'], { hands: 'torch' }], [['torch'], { hands: 'spear' }])).toEqual([null])
    expect(steps([['armorwood', 'footballhat'], {}], [[], { body: 'armorwood', head: 'footballhat' }])).toEqual([null])
    // The tool in her hand breaks; armour wears through; crafted straight into her hand.
    expect(steps([['log'], { hands: 'axe' }], [['log'], {}])).toEqual(['-1 axe'])
    expect(steps([[], { body: 'armorgrass' }], [[], {}])).toEqual(['-1 armorgrass'])
    expect(steps([['twigs', 'flint'], {}], [[], { hands: 'axe' }])).toEqual(['+1 axe, -1 twigs, -1 flint'])
    // A backpack put on from the ground brings what is in it; dropped again, both go.
    expect(steps([[], {}], [[], { body: 'backpack' }, ['log']], [[], {}])).toEqual(['+1 log, +1 backpack', '-1 log, -1 backpack'])
  })

  it('shows a crock pot as a station with its state', () => {
    const { composer } = compose((f) => {
      f.ents.push({ g: 7001, p: 'cookpot', x: 2, z: 0, f: ['stewer', 'container', 'structure'], c: 3 })
      f.ents.push({ g: 7002, p: 'cookpot', x: 3, z: 0, f: ['stewer', 'container', 'structure', 'harvest'], pr: 'meatballs' })
      f.ents.push({ g: 7003, p: 'cookpot', x: 4, z: 0, f: ['stewer', 'container', 'structure', 'cooking'] })
    })
    const text = composer.next({})
    const stations = text.split('\n').find((l) => l.includes('stations:'))
    expect(stations).toMatch(/cookpot #\d+ \([\d.]+m, holds 3 of 4\)/)
    expect(stations).toMatch(/cookpot #\d+ \([\d.]+m, ready: meatballs, pick it to collect\)/)
    expect(stations).toMatch(/cookpot #\d+ \([\d.]+m, cooking\)/)
    expect(text.split('\n').find((l) => l.includes('chests:')) ?? '').not.toContain('cookpot')
  })
  it('T767 (helper 0.3.8): a body that keeps up says the job is on hold, and drops "you stay behind" unless a command outranks following', () => {
    const mk = (self) => {
      const st = createObservationState()
      const f = createFakeMod({ botPort: 1, token: 'x' }).frame(true)
      Object.assign(f.self, self)
      st.apply(f)
      return createSnapshotComposer({ state: st, handles: createHandleRegistry(), getBodyState: () => ({ fight: true, followLabel: 'Steve' }) }).next({})
    }
    expect(mk({ follow: 99999, followd: 31.2, keepup: true })).toContain('follow: Steve (31m away: they walked off, so your job is on hold while you catch up; it carries on once you are beside them)')
    const far = mk({ follow: 99999, followd: 40, keepup: false })
    expect(far).toContain('follow: Steve (40m away, out of sight) | fight back')
    expect(far).not.toContain('stay behind')
    expect(mk({ followd: 3, keepup: false })).not.toMatch(/out of sight|on hold/)
    // goto, build, attack still outrank following: she does stay behind.
    expect(mk({ follow: 99999, followd: 40, keepup: false, cmdfirst: true }))
      .toContain('follow: Steve (40m away, out of sight: while another command runs you stay behind) | fight back')
  })

  it('T814: told to wait, she reads it when a fight took her off the spot', () => {
    const st = createObservationState()
    const mod = createFakeMod({ botPort: 1, token: 'x' })
    const line = (self) => {
      const f = mod.frame(true)
      Object.assign(f.self, { z: 0, follow: undefined, followd: undefined, keepup: false }, self)
      st.apply(f)
      const text = createSnapshotComposer({ state: st, handles: createHandleRegistry(), getBodyState: () => ({ fight: true, followLabel: null }) }).next({})
      return /follow: (.*?) \| fight back/.exec(text)[1]
    }
    const WAITS = 'nobody (you stay where you are when players walk off; follow makes you go with them again)'
    expect(line({ x: 3 })).toBe(WAITS)
    expect(line({ x: 6, cmd: 'c1', attacking: true })).toBe(WAITS)
    expect(line({ x: 33 })).toBe('nobody (you were waiting at 3,0, and your body went 30m from there to get out of danger; goTo takes you back)')
    // She walked somewhere on a job: that is where she waits now.
    expect(line({ x: 20, cmd: 'c2' })).toBe(WAITS)
    expect(line({ x: 3 })).toBe(WAITS)
  })
})
