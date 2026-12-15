// 261216 (T701): who a player's line could be for (reply telemetry only).
import { describe, it, expect } from 'vitest'
import { lineAudience } from './chat.js'

const pos = (x) => ({ x, distanceTo: (o) => Math.abs(x - o.x) })
function bot(players) {
  return { username: 'Sui', entity: { position: pos(0) }, players }
}

describe('lineAudience', () => {
  it('named wins; alone with the player = only_companion', () => {
    const b = bot({ Sui: {}, Steve: { entity: { position: pos(3) } } })
    expect(lineAudience(b, 'Steve', [], true)).toEqual({ addressedKind: 'named', otherHumans: false })
    expect(lineAudience(b, 'Steve', [], false)).toEqual({ addressedKind: 'only_companion', otherHumans: false })
  })

  it('another companion within 20 blocks makes an unnamed line ambiguous; a far one does not', () => {
    const near = bot({ Sui: {}, Steve: {}, Marv: { entity: { position: pos(10) } } })
    expect(lineAudience(near, 'Steve', ['Marv'], false).addressedKind).toBe('no')
    const far = bot({ Sui: {}, Steve: {}, marv: { entity: { position: pos(80) } } })
    expect(lineAudience(far, 'Steve', ['Marv'], false).addressedKind).toBe('only_companion')
    const unseen = bot({ Sui: {}, Steve: {}, Marv: {} })
    expect(lineAudience(unseen, 'Steve', ['Marv'], false).addressedKind).toBe('only_companion')
  })

  it('a second human anywhere in the world sets otherHumans (multiplayer chat between humans)', () => {
    const b = bot({ Sui: {}, Steve: {}, Alex: {} })
    expect(lineAudience(b, 'Steve', [], false)).toEqual({ addressedKind: 'only_companion', otherHumans: true })
    expect(lineAudience(b, 'steve', ['Marv'], true)).toEqual({ addressedKind: 'named', otherHumans: true })
  })

  it('tolerates a bot without players or position', () => {
    expect(lineAudience({}, 'Steve', null, false)).toEqual({ addressedKind: 'only_companion', otherHumans: false })
  })
})
