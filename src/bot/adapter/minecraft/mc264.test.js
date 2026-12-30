/**
 * What Minecraft 26.4 changed on the wire and in the world, as our patches
 * handle it (patches/README.md, "Minecraft 26.4 and 26.4.1"). Each case also
 * pins that older versions keep their own behavior. Live coverage:
 * scripts/mc-version-smoke.mjs against vanilla servers.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { HOSTILE_MOBS } from './behaviors/hostiles.js'

const require = createRequire(import.meta.url)
const minecraftData = require('minecraft-data')
const { keyPair, sessionKeys } = require('minecraft-protocol/src/transforms/sessionKeys')
const { applyLoginOptions } = require('minecraft-protocol/src/client/loginOptions')
const compress = require('minecraft-protocol/src/client/compress')
const encrypt = require('minecraft-protocol/src/client/encrypt')
const { createSerializer, createDeserializer } = require('minecraft-protocol/src/transforms/serializer')
const loadChunk = require('prismarine-chunk')
const loadWindows = require('prismarine-windows')

const V264 = ['26.4', '26.4.1']

const collect = (stream) => {
  const out = []
  stream.on('data', (d) => out.push(Buffer.from(d)))
  return () => Buffer.concat(out)
}

function bothSides() {
  const [server, client] = [keyPair(), keyPair()]
  const args = [server.publicKey, client.publicKey, 'srv', 'Sui', 1234n, 778, true]
  return { onServer: sessionKeys(server, ...args, true), onClient: sessionKeys(client, ...args, false) }
}

describe('26.4 key exchange (X25519, replaces RSA)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('client and server derive the same signature, server id and ciphers', async () => {
    const { onServer, onClient } = bothSides()
    expect(onClient.signature).toEqual(onServer.signature)
    expect(onClient.serverId).toBe(onServer.serverId)
    expect(onClient.serverId).toMatch(/^[0-9A-V]{40}$/)
    const text = Buffer.from('hello through the link'.repeat(20))
    const got = collect(onServer.decipher)
    onClient.cipher.pipe(onServer.decipher)
    onClient.cipher.write(text)
    await vi.waitFor(() => expect(got()).toEqual(text))
  })

  // Electron's crypto has no aes-128-cfb8, so the app always runs the aes-js
  // stream; plain node (and vitest) would only ever test the native one.
  it('works the same without a native aes-128-cfb8, as in Electron', async () => {
    const native = bothSides()
    vi.spyOn(crypto, 'getCiphers').mockReturnValue(['aes-128-cbc'])
    require('crypto').getCiphers = crypto.getCiphers
    const { onServer, onClient } = bothSides()
    expect(onClient.cipher.constructor.name).toBe('Cipher')
    expect(onClient.cipher.aes, 'aes-js stream').toBeTruthy()
    expect(native.onClient.cipher.aes).toBeUndefined()
    const text = crypto.randomBytes(5000)
    const got = collect(onClient.decipher)
    onServer.cipher.pipe(onClient.decipher)
    onServer.cipher.write(text.subarray(0, 7))
    onServer.cipher.write(text.subarray(7))
    await vi.waitFor(() => expect(got()).toEqual(text))
  })
})

describe('26.4 login options', () => {
  const fakeClient = (version) => Object.assign(new EventEmitter(), {
    version, username: 'Sui', compressionThreshold: -1, write: vi.fn(), end: vi.fn(),
    setEncryption: vi.fn(), setEncryptionStreams: vi.fn(),
  })

  it('compression starts at `success`, not at the threshold packet; older versions at once', () => {
    const now = fakeClient('26.4')
    compress(now, {})
    now.emit('compress', { threshold: 256 })
    expect(now.compressionThreshold).toBe(-1)
    applyLoginOptions(now, 2)
    expect(now.compressionThreshold).toBe(256)

    const old = fakeClient('26.3')
    compress(old, {})
    old.emit('compress', { threshold: 256 })
    expect(old.compressionThreshold).toBe(256)
  })

  it('refuses options the server never prepared', () => {
    expect(() => applyLoginOptions(fakeClient('26.4'), 1)).toThrow(/exchanging keys/)
    expect(() => applyLoginOptions(fakeClient('26.4'), 2)).toThrow(/threshold/)
    expect(() => applyLoginOptions(fakeClient('26.4'), 0)).not.toThrow()
  })

  // An "Open to LAN" world asks every joiner to authenticate and lets the ones
  // without an account in. Failing here would keep Sei out of every LAN world.
  it('answers the key request without an account, and encrypts only when told to', () => {
    const client = fakeClient('26.4')
    const onError = vi.fn()
    client.on('error', onError)
    encrypt(client, { protocolVersion: 778, haveCredentials: false })
    client.emit('encryption_begin', { serverId: '', publicKey: keyPair().publicKey, salt: 5n, shouldAuthenticate: true })
    expect(onError).not.toHaveBeenCalled()
    expect(client.write).toHaveBeenCalledWith('encryption_begin', {
      publicKey: expect.any(Buffer), signature: expect.any(Buffer),
    })
    expect(client.setEncryptionStreams).not.toHaveBeenCalled()
    applyLoginOptions(client, 1)
    expect(client.setEncryptionStreams).toHaveBeenCalledTimes(1)
  })

  it('a broken key from the server ends the join with an error', () => {
    const client = fakeClient('26.4')
    const onError = vi.fn()
    client.on('error', onError)
    encrypt(client, { protocolVersion: 778, haveCredentials: false })
    client.emit('encryption_begin', { serverId: '', publicKey: Buffer.from('nope'), salt: 5n, shouldAuthenticate: true })
    expect(onError).toHaveBeenCalled()
    expect(client.end).toHaveBeenCalledWith('encryptionLoginError')
  })
})

describe('packets that changed', () => {
  // One serializer and one parser of the play state each way.
  const roundTrip = (version, name, params) => {
    const opts = { state: 'play', version, customPackets: {} }
    const buf = createSerializer({ ...opts, isServer: true }).createPacketBuffer({ name, params })
    return createDeserializer({ ...opts, isServer: false, noErrorLogging: true }).parsePacketBuffer(buf).data.params
  }

  for (const version of ['26.3', ...V264]) {
    it(`${version}: entity_look carries the ground flag before the angles`, () => {
      const data = minecraftData(version).protocol.play.toClient.types.packet_entity_look
      expect(data[1].map((f) => f.name)).toEqual(['entityId', 'onGround', 'yaw', 'pitch'])
      expect(roundTrip(version, 'entity_look', { entityId: 7, onGround: true, yaw: 64, pitch: -20 }))
        .toMatchObject({ entityId: 7, onGround: true, yaw: 64, pitch: -20 })
    })
  }

  it('26.3 numbers the wake-up animation 0, where older versions have the arm swing', () => {
    // The mapping lives inside mineflayer's entities plugin; run it on a stub.
    const inject = require('mineflayer/lib/plugins/entities')
    const heard = (version, packet, data) => {
      const bot = Object.assign(new EventEmitter(), {
        version, registry: minecraftData(version), supportFeature: minecraftData(version).supportFeature,
        protocolVersion: minecraftData(version).version.version, _client: new EventEmitter(), players: {},
      })
      inject(bot)
      bot.entities[5] = { id: 5 }
      const events = []
      for (const e of ['entityWake', 'entitySwingArm', 'entityCriticalEffect']) bot.on(e, () => events.push(e))
      bot._client.emit(packet, { entityId: 5, ...data })
      return events
    }
    for (const v of ['26.3', ...V264]) {
      expect(heard(v, 'animation', { animation: 0 }), v).toEqual(['entityWake'])
      expect(heard(v, 'swing_animation', {}), v).toEqual(['entitySwingArm'])
    }
    expect(heard('26.2', 'animation', { animation: 0 })).toEqual(['entitySwingArm'])
    expect(heard('26.2', 'animation', { animation: 2 })).toEqual(['entityWake'])
  })

  it('26.2 keeps the old entity_look order', () => {
    const data = minecraftData('26.2').protocol.play.toClient.types.packet_entity_look
    expect(data[1].map((f) => f.name)).toEqual(['entityId', 'yaw', 'pitch', 'onGround'])
  })

  it('gates the punch packet to 26.3+ and the login options to 26.4+', () => {
    const has = (v, f) => minecraftData(v).supportFeature(f)
    for (const v of ['26.3', ...V264]) expect(has(v, 'swingUsesPunchPacket'), v).toBe(true)
    for (const v of ['26.2', '1.21.1', '1.8.8']) expect(has(v, 'swingUsesPunchPacket'), v).toBe(false)
    for (const v of V264) expect(has(v, 'usesLoginOptions'), v).toBe(true)
    for (const v of ['26.3', '26.2', '1.21.1', '1.8.8']) expect(has(v, 'usesLoginOptions'), v).toBe(false)
    for (const v of ['26.3', ...V264]) {
      expect(minecraftData(v).protocol.play.toServer.types.packet_punch, v).toBeTruthy()
    }
  })
})

describe('world data', () => {
  it('26.4 stores a biome per block, older versions one per 4x4x4', () => {
    const at = { x: 5, y: 70, z: 6 }
    const beside = { x: 6, y: 70, z: 6 }
    for (const [version, own] of [['26.4', true], ['26.4.1', true], ['26.3', false], ['1.21.1', false]]) {
      const chunk = new (loadChunk(version))({ minY: -64, worldHeight: 384 })
      chunk.setBiome(at, 3)
      expect(chunk.getBiome(at), version).toBe(3)
      expect(chunk.getBiome(beside), version).toBe(own ? 0 : 3)
      const copy = new (loadChunk(version))({ minY: -64, worldHeight: 384 })
      copy.load(chunk.dump())
      expect(copy.getBiome(at), version).toBe(3)
      expect(copy.getBiome(beside), version).toBe(own ? 0 : 3)
    }
  })

  it('the jukebox menu moves the menus after it by one, on 26.4 only', () => {
    const type = (version, name) => loadWindows(version).windows[`minecraft:${name}`].type
    for (const v of V264) {
      expect(type(v, 'jukebox'), v).toBe(8)
      expect(type(v, 'crafting'), v).toBe(type('26.3', 'crafting') + 1)
      expect(type(v, 'furnace'), v).toBe(type('26.3', 'furnace') + 1)
      expect(type(v, 'generic_9x3'), v).toBe(type('26.3', 'generic_9x3'))
    }
    expect(loadWindows('26.3').windows['minecraft:jukebox']).toBeUndefined()
  })

  it('has the new blocks, items and the new hostile mob, which she fights', () => {
    for (const v of V264) {
      const data = minecraftData(v)
      for (const b of ['brittle_ice', 'icicle', 'polished_calcite']) expect(data.blocksByName[b], b).toBeTruthy()
      expect(data.itemsByName.ice_ball).toBeTruthy()
      expect(data.entitiesByName.frostbite.category).toBe('Hostile mobs')
    }
    expect(HOSTILE_MOBS.has('frostbite')).toBe(true)
  })
})
