/**
 * T820: does a line the player says get an answer that is on time and still
 * true? Real queue, orchestrator and client; stubbed model and game; fake
 * clock. Free and exact: the same code gives the same milliseconds.
 *
 * Every cell runs with realistic typing on (the product default) and off.
 * Cells that fail today are listed with their cause in
 * scripts/late-answer/known.mjs. The suite is green while they fail in just
 * that way, and red when one is fixed (take it off the list), gets worse, or
 * a new one fails.
 *
 * The table of measured times:
 *   LATE_ANSWER_TABLE=1 npx vitest run src/bot/brain/lateAnswer.test.js
 * The same for another typing policy (typingPolicy.js): add
 *   LATE_ANSWER_POLICY=shorter   or   LATE_ANSWER_POLICY=never
 * One cell, with a second by second log:
 *   LATE_ANSWER_TABLE=1 LATE_ANSWER_ONLY='text gather mid question 8s' npx vitest run ...
 */
import { describe, it, expect, vi, afterAll } from 'vitest'

vi.mock('@anthropic-ai/sdk', async () => ({
  default: (await import('../../../scripts/late-answer/world.mjs')).StubAnthropic,
}))
// LATE_ANSWER_POLICY=shorter|never: the table for the other two choices.
vi.mock('./typingPolicy.js', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, TYPING_POLICY: process.env.LATE_ANSWER_POLICY || real.TYPING_POLICY }
})
vi.mock('./log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  logHaikuQuery: () => {}, logHaikuResponse: () => {}, logHaikuError: () => {}, logChatOut: () => {}, logActionResult: () => {},
}))
vi.mock('../web/webTools.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createWebSession: () => webStub(),
}))

import path from 'node:path'
import fs from 'node:fs'
import { start } from './index.js'
import { ConfigSchema } from '../config.js'
import { CELLS } from '../../../scripts/late-answer/cases.mjs'
import { KNOWN, knownCodes } from '../../../scripts/late-answer/known.mjs'
import { playCell, webStub } from '../../../scripts/late-answer/world.mjs'
import { renderTable } from '../../../scripts/late-answer/table.mjs'

const { LATE_ANSWER_TABLE: TABLE, LATE_ANSWER_ONLY: ONLY, LATE_ANSWER_JSON: JSON_OUT, LATE_ANSWER_POLICY: OTHER_POLICY } = process.env
const cells = CELLS.filter((c) => !ONLY || c.id === ONLY)
const results = []

/** The app's own defaults, apart from what a cell sets. */
const config = ({ dir, typing, rpm, web }) => ConfigSchema.parse({
  player_username: 'newb', player_display_name: 'newb', realistic_typing: typing,
  persona: { name: 'Lyra', expanded: 'You are a soft-spoken companion.', proactiveness: 2 },
  anthropic: { cloudMode: { baseURL: 'https://stub.invalid', authToken: 'stub' } },
  memory: Object.fromEntries(['player_md', 'memory_md', 'heartbeat_md', 'worlds_json'].map((k) => [`${k}_path`, path.join(dir, k)])),
  web: { enabled: web },
  ...(rpm ? { llm: { rate_limit_per_min: rpm } } : {}),
  adapter: { kind: 'minecraft', minecraft: { host: '127.0.0.1', port: 1, username: 'Lyra', auth: 'offline' } },
})

for (const typing of [true, false]) {
  describe(`answers, realistic typing ${typing ? 'on' : 'off'}`, () => {
    for (const cell of cells) {
      const { codes: known, reason } = knownCodes(cell.id, typing)
      it(`${cell.id}${known.length ? ` [known: ${known}]` : ''}`, async () => {
        const r = await playCell({ vi, start, config, cell, typing })
        results.push({ cell, typing, ...r })
        // A line of hers the stub did not write means the harness is wrong.
        expect(r.unknownLines).toEqual([])
        // known.mjs is about the policy that ships.
        if (OTHER_POLICY) return
        const hint = !known.length ? ''
          : r.codes.length ? `\nIt fails in another way than listed (${reason}).`
            : `\nIt passes now. Take it off scripts/late-answer/known.mjs (${reason}).`
        expect(r.codes, `${r.trace.join('\n')}${hint}`).toEqual(known)
      }, 30_000)
    }
  })
}

it('lists only cells that exist', () => {
  const ids = new Set(CELLS.map((c) => c.id))
  const listed = KNOWN.flatMap((k) => [k.both, k.on, k.off].flatMap((m) => Object.keys(m ?? {})))
  expect(listed.filter((id) => !ids.has(id))).toEqual([])
  expect(ids.size).toBe(CELLS.length)
})

afterAll(() => {
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, results.map((r) => JSON.stringify({ ...r, trace: undefined })).join('\n'))
  if (TABLE) process.stderr.write(`${renderTable(results, { trace: !!ONLY })}\n`)
})
