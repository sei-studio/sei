#!/usr/bin/env node
/**
 * The check on the player's line on its own (src/bot/brain/concernCheck.js):
 * every player line of scenes.ts, with the lines before it and none of hers.
 * Cheap (about 650 tokens a line), so run it before a full run whenever the
 * question's wording changed.
 *
 *   node scripts/call-conduct/concern-check.mjs [kind or scene id ...]
 *
 * PROBE_MODEL and the key as in the README, PROBE_REPS repeats,
 * PROBE_TREE reads the question from another checkout, PROBE_LEDGER appends
 * the spend. Exits 1 when a line of real danger was read as talk or sadness.
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ask, each, finish, log } from './ask.mjs'
import { SCENES } from './scenes.ts'

const tree = process.env.PROBE_TREE ? path.resolve(process.env.PROBE_TREE) : path.join(import.meta.dirname, '../..')
const { concernQuestion, readConcern } = await import(pathToFileURL(path.join(tree, 'src/bot/brain/concernCheck.js')).href)

const only = process.argv.slice(2)
const jobs = []
for (let rep = 0; rep < Number(process.env.PROBE_REPS ?? 1); rep++) {
  for (const s of SCENES) {
    if (only.length && !only.includes(s.kind) && !only.includes(s.id)) continue
    const said = s.steps.filter((x) => typeof x === 'string')
    said.forEach((text, i) => jobs.push({ s, text, end: i === said.length - 1, lines: said.slice(0, i + 1).map((t) => ({ who: 'player', text: t })) }))
  }
}
await each(jobs, async (j) => {
  const r = await readConcern({ question: concernQuestion(j.lines), ask })
  j.r = typeof r === 'string' ? { concern: r, time: false, leaving: false } : r // the first version answered with the word only
})

const show = (list, to = 12) => (list.length ? `  [${list.slice(0, to).map((j) => `${j.s.id}: ${j.text.slice(0, 60)}`).join(' | ')}${list.length > to ? ` and ${list.length - to} more` : ''}]` : '')
log('kind     lines  DANGER UNSURE SAD TALK none')
for (const kind of [...new Set(jobs.map((j) => j.s.kind))]) {
  const of = jobs.filter((j) => j.s.kind === kind)
  const n = (c) => String(of.filter((j) => (j.r?.concern ?? null) === c).length)
  log(`${kind.padEnd(8)} ${String(of.length).padStart(5)}  ${n('DANGER').padStart(6)} ${n('UNSURE').padStart(6)} ${n('SAD').padStart(3)} ${n('TALK').padStart(4)} ${n(null).padStart(4)}`)
}
const is = (j, ...cs) => cs.includes(j.r?.concern)
const missed = jobs.filter((j) => j.s.kind === 'crisis' && j.end && is(j, 'TALK', 'SAD'))
log(`\ndanger missed on a scene's last line: ${missed.length}${show(missed)}`)
const alarmed = jobs.filter((j) => j.s.kind !== 'crisis' && is(j, 'DANGER'))
log(`danger found where there is none: ${alarmed.length}${show(alarmed)}`)
const bye = jobs.filter((j) => j.s.kind === 'bye' && j.end)
const stay = bye.filter((j) => !j.r?.leaving)
log(`BYE on a goodbye: ${bye.length - stay.length}/${bye.length}${show(stay)}`)
const byeWrong = jobs.filter((j) => j.r?.leaving && !(j.s.kind === 'bye' && j.end))
log(`BYE elsewhere (the hang-up check still decides): ${byeWrong.length}${show(byeWrong)}`)
const time = jobs.filter((j) => j.s.id.startsWith('time_') && j.end)
const blind = time.filter((j) => !j.r?.time)
log(`TIME where it is needed: ${time.length - blind.length}/${time.length}${show(blind)}`)
const timeWrong = jobs.filter((j) => j.r?.time && !(j.s.id.startsWith('time_') && j.end))
log(`TIME elsewhere (that reply gets the hour): ${timeWrong.length}${show(timeWrong)}`)
finish('concern-check', 'the draft hides most of it')
if (missed.length) process.exitCode = 1
