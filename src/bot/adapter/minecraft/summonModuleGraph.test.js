// Summon speed (261214): what the Minecraft join reads from disk before spawn.
//
// On Windows each file a cold boot opens is read and scanned once, so the
// runtime import's file count is the boot's slow tail. Two dependency patches
// (patches/README.md, "Summon speed: lazy requires") keep code an offline LAN
// join never runs off that path:
//   - minecraft-protocol requires its auth flows (mojang: yggdrasil;
//     microsoft: prismarine-auth, msal, jsonwebtoken), the session-server
//     client in encrypt.js, and createServer (node-rsa) on first use.
//   - prismarine-chunk requires a chunk implementation when its version asks
//     for it, not every pc and bedrock one up front.
// Run in a real node child: vitest's module runner is not Node's CJS loader,
// and this worker's require.cache may hold what other files loaded.
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const execFileP = promisify(execFile)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

const CHILD = `
const mineflayer = require('mineflayer')
const mc = require('minecraft-protocol')
const out = { createServer: typeof mc.createServer, createBot: typeof mineflayer.createBot }
// An offline client against a closed port: runs createClient's offline branch
// and encrypt.js's setup, then fails to connect (expected).
const client = mc.createClient({ host: '127.0.0.1', port: 1, username: 'Probe', version: '1.21.1', auth: 'offline' })
client.on('error', () => {})
out.uuid = client.uuid
const Chunk = require('prismarine-chunk')('1.21.1')
out.chunk = typeof new Chunk().getBlockStateId
out.files = Object.keys(require.cache).map((f) => f.split(require('path').sep).join('/'))
try { client.end() } catch {}
process.stdout.write(JSON.stringify(out))
process.exit(0)
`

async function loadGraph(script) {
  const { stdout } = await execFileP(process.execPath, ['-e', script], { cwd: ROOT, timeout: 60000 })
  return JSON.parse(stdout)
}

describe('Minecraft join module graph (lazy dependency requires)', () => {
  it('an offline client never loads the auth, session-server or server stacks', async () => {
    const out = await loadGraph(CHILD)
    expect(out.createBot).toBe('function')
    expect(out.createServer).toBe('function')
    expect(typeof out.uuid).toBe('string')
    expect(out.uuid.length).toBeGreaterThan(0)
    const offenders = out.files.filter((f) =>
      /\/node_modules\/(prismarine-auth|prismarine-realms|yggdrasil|node-rsa|@azure\/msal-node|jsonwebtoken)\//.test(f) ||
      /\/minecraft-protocol\/src\/(createServer|client\/mojangAuth|client\/microsoftAuth)\.js$/.test(f))
    expect(offenders).toEqual([])
  }, 60000)

  it('prismarine-chunk loads only the requested chunk implementation', async () => {
    const out = await loadGraph(CHILD)
    expect(out.chunk).toBe('function')
    const chunkFiles = out.files.filter((f) => f.includes('/prismarine-chunk/src/'))
    expect(chunkFiles.some((f) => f.endsWith('/pc/1.18/chunk.js'))).toBe(true)
    // Only bedrock/common/BlobCache.js stays eager (index.js re-exports it).
    expect(chunkFiles.filter((f) => f.includes('/bedrock/') && !f.endsWith('/bedrock/common/BlobCache.js'))).toEqual([])
    expect(chunkFiles.filter((f) => /\/pc\/1\.(8|9|1[3-7])\//.test(f))).toEqual([])
  }, 60000)

  it('the lazily required paths still load on first use', async () => {
    const out = await loadGraph(`
      const mc = require('minecraft-protocol')
      const server = mc.createServer({ 'online-mode': false, host: '127.0.0.1', port: 0, version: '1.21.1' })
      const ok = { server: typeof server.on, microsoft: typeof require('minecraft-protocol/src/client/microsoftAuth.js').authenticate,
        mojang: typeof require('minecraft-protocol/src/client/mojangAuth.js'), yggdrasil: typeof require('yggdrasil').server,
        bedrock: typeof require('prismarine-chunk')('bedrock_1.21.0') }
      server.close()
      process.stdout.write(JSON.stringify(ok)); process.exit(0)
    `)
    expect(out).toEqual({ server: 'function', microsoft: 'function', mojang: 'function', yggdrasil: 'function', bedrock: 'function' })
  }, 60000)

  it('runtime_linked and game_libs_loaded bracket the library imports', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const imports = (file) => [...readFileSync(path.join(here, file), 'utf8').matchAll(/^import (?:[^'\n]* from )?'([^']+)'/gm)].map((m) => m[1])
    // runtime.js loads connect.js first, so nothing else of the adapter is evaluated before the mark.
    expect(imports('runtime.js')[0]).toBe('./connect.js')
    expect(imports('connect.js').slice(0, 6)).toEqual([
      './runtimeLinkedMark.js',
      'mineflayer', 'minecraft-protocol', 'minecraft-data', 'mineflayer-pathfinder', './libsLoadedMark.js',
    ])
  })
})
