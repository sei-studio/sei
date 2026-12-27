// The helper mod's own specs (native/dst-mod/spec): they load the real
// seibrain.lua and reflexes.lua in a plain Lua 5.1 and check what the body
// does next. Skipped where no Lua is installed.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../native/dst-mod')
const lua = ['lua5.1', 'luajit', 'lua'].find((bin) => {
  const r = spawnSync(bin, ['-e', 'io.write(_VERSION)'], { encoding: 'utf8' })
  return r.status === 0 && r.stdout === 'Lua 5.1'
})

describe.skipIf(!lua)('helper mod Lua specs', () => {
  for (const spec of readdirSync(path.join(MOD, 'spec')).filter((f) => f.endsWith('_spec.lua'))) {
    it(spec, () => {
      const r = spawnSync(lua, [`spec/${spec}`], {
        cwd: MOD, encoding: 'utf8', timeout: 20_000,
        env: { ...process.env, LUA_PATH: 'sei/scripts/?.lua;spec/?.lua' },
      })
      const bad = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => l && !l.startsWith('ok ') && !/ specs, 0 failed$/.test(l))
      expect(bad).toEqual([])
      expect(r.status).toBe(0)
    })
  }
})
