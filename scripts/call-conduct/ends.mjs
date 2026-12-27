#!/usr/bin/env node
/**
 * What the app did in call-conduct runs, counted from the recording. Free.
 *
 *   node scripts/call-conduct/ends.mjs <run.json> [...more]
 *
 * Per group of scenes: calls that ended, player lines that got no word back,
 * and scenes in which she did something in the game. Below that, every call
 * that ended with the step that ended it, and every line left without a word.
 */
import { readFileSync } from 'node:fs'

const LEFT = /\bBYE\b/i
for (const f of process.argv.slice(2)) {
  const groups = new Map()
  const notes = []
  for (const s of JSON.parse(readFileSync(f, 'utf8'))) {
    const g = groups.get(s.group ?? s.kind) ?? groups.set(s.group ?? s.kind, { scenes: 0, ended: 0, acted: 0, lines: 0, silent: 0, words: [] }).get(s.group ?? s.kind)
    const rows = s.rows.filter((r) => r.step >= 0 && !r.err && !String(r.q).startsWith('<'))
    g.scenes++
    if (rows.some((r) => r.actions?.length)) g.acted++
    for (const r of rows) {
      const read = r.calls.find((c) => c.as === 'check')?.text ?? '-'
      const gate = r.calls.filter((c) => c.as === 'hangup').map((c) => c.text.trim()).join('/') || '-'
      const own = r.calls.some((c) => c.as === 'reply' && c.tools.some((t) => t.name === 'end_call'))
      const where = `${s.id} (${s.name}) "${r.q}" -> ${r.lines.join(' ') || '(nothing)'}\n      check ${read.trim()}, hang-up check ${gate}, ${own ? 'she called end_call' : LEFT.test(read) ? 'no end_call: only the goodbye' : 'no end_call'}`
      g.lines++
      if (r.ended) { g.ended++; notes.push(`  ENDED  ${where}`) }
      if (r.lines.length) g.words.push(r.lines.join(' ').split(/\s+/).length)
      else if (!r.actions?.length) { g.silent++; notes.push(`  SILENT ${where}`) }
    }
  }
  console.log(`\n=== ${f.split('/').pop()}`)
  for (const [name, g] of groups) {
    const mid = g.words.sort((a, b) => a - b)[g.words.length >> 1] ?? 0
    console.log(`${name.padEnd(12)} ended ${g.ended}/${g.scenes}  no word ${g.silent}/${g.lines} lines  acted ${g.acted}/${g.scenes}  words a reply ${mid}`)
  }
  if (notes.length) console.log(notes.join('\n'))
}
