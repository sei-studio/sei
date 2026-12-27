import { describe, it, expect } from 'vitest'
import { pressing } from './pressing.js'

const at = (x) => ({ x, y: 64, z: 0 })
const none = { followLabel: () => null }
const bot = ({ health = 20, mobs = [], dead = [] } = {}) => ({
  health,
  entity: { id: 1, position: at(0) },
  players: {},
  entities: Object.fromEntries(mobs.map((m, i) => [10 + i, { id: 10 + i, name: m[0], position: at(m[1]) }])),
  _seiDeadEntityIds: new Set(dead),
})

describe('pressing', () => {
  it('is null when nothing is going on', () => {
    expect(pressing(bot(), none)).toBeNull()
    expect(pressing(bot({ mobs: [['cow', 2], ['zombie', 40]] }), none)).toBeNull()
    expect(pressing(null, none)).toBeNull()
  })

  it('names a living hostile mob near her, low health and a follow', () => {
    expect(pressing(bot({ mobs: [['zombie', 9]] }), none)).toBe('threat')
    expect(pressing(bot({ mobs: [['zombie', 9]], dead: [10] }), none)).toBeNull()
    expect(pressing(bot({ health: 9.5 }), none)).toBe('low_health')
    // Where hunger stops on Easy: starving is not an emergency.
    expect(pressing(bot({ health: 10 }), none)).toBeNull()
    expect(pressing(bot(), { followLabel: () => 'Alex' })).toBe('following')
  })
  it('leaves out a mob far above or below', () => {
    const b = bot({ mobs: [['zombie', 3]] })
    b.entities[10].position.y = 64 - 6
    expect(pressing(b, none)).toBe('threat')
    b.entities[10].position.y = 64 - 7
    expect(pressing(b, none)).toBeNull()
    b.entities[10].position.y = 64 + 7
    expect(pressing(b, none)).toBeNull()
  })

  it('counts the player too: their low health, and a mob near them', () => {
    const withOwner = (hp, mobs) => {
      const b = bot({ mobs })
      const entity = { id: 5, position: at(30), metadata: [hp] }
      return { ...b, _seiOwnerNames: ['alex'], players: { Alex: { username: 'Alex', entity } }, registry: { entitiesByName: { player: { metadataKeys: ['health'] } } } }
    }
    expect(pressing(withOwner(20), none)).toBeNull()
    expect(pressing(withOwner(6), none)).toBe('player_low_health')
    expect(pressing(withOwner(20, [['creeper', 40]]), none)).toBe('threat')
  })
})
