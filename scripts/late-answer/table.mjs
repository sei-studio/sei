// T820: the late-answer results as text. The faults are counted apart.
import { BEHAVIOURS, groupOf } from './cases.mjs'
import { causeOf } from './known.mjs'

/**
 * Which of the faults a failed cell is. `twin` is the same cell with typing
 * the other way round.
 *   typing      the words were ready in time and true; the typing wait broke it
 *   noWords     her first turn after the line had no say() in it
 *   failedCall  never answered: the call that should answer failed or was cut
 *   slow        late or out of date with no typing wait either (slow model,
 *               calls thrown away and started again, a stop that waits)
 *   other       answered in the wrong chat, answered or done twice, action
 *               broken off
 */
export const FAULTS = {
  typing: 'held by the typing delay',
  noWords: 'first turn without words',
  failedCall: 'never answered, call failed or cut',
  slow: 'late without the typing delay too',
  other: 'wrong chat, twice, broken off',
}
export function faultOf(r, twin) {
  if (!r?.codes.length) return ''
  if (r.probes.some((p) => p.noWords)) return 'noWords'
  if (r.codes.some((c) => c === 'silent' || c === 'byChance')) return 'failedCall'
  if (r.codes.every((c) => ['wrongPlace', 'double', 'broken', 'repeated', 'notTyped'].includes(c))) return 'other'
  return r.typing && twin && !twin.codes.length ? 'typing' : 'slow'
}
const CODES = ['late', 'late20', 'lateStop', 'after', 'stale', 'staleAck', 'silent', 'byChance', 'wrongPlace', 'double', 'broken', 'repeated', 'spoke', 'hammered', 'afterEnd', 'swapped', 'held', 'notTyped']
const s = (ms) => (ms == null ? '-' : (ms / 1000).toFixed(1))

/** "4.3 (1.0)": seconds to the line she sent, and to when it was ready. */
function times(r) {
  if (!r) return ''
  return r.probes.map((p) => {
    if (!p.type) return ''
    if (p.lineMs == null && p.didMs == null) return p.type === 'chatter' || r.cell.noAnswer ? 'quiet' : 'never'
    const line = `${s(p.lineMs)} (${s(p.readyMs)})${p.chance ? ` by ${p.why}` : ''}`
    return p.didMs != null ? `${line} acts ${s(p.didMs)}` : line
  }).join(', ')
}

export function renderTable(results, { trace = false } = {}) {
  const byId = new Map()
  for (const r of results) byId.set(r.cell.id, { ...byId.get(r.cell.id), cell: r.cell, [r.typing ? 'on' : 'off']: r })
  const groups = new Map()
  for (const row of byId.values()) {
    const g = groupOf(row.cell)
    groups.set(g, [...(groups.get(g) ?? []), row])
  }
  const out = ['', 'Seconds from the player\'s line to her line reaching the chat, and in brackets to when it was written.', '']
  const pad = (a, widths) => a.map((x, i) => String(x).padEnd(widths[i])).join('  ').trimEnd()
  const W = [68, 34, 16, 34, 16, 0]
  for (const [name, rows] of groups) {
    out.push(`== ${name}`, pad(['cell', 'typing on', '', 'typing off', '', 'fault, cause'], W))
    for (const { cell, on, off } of rows) {
      out.push(pad([cell.id, times(on), on?.codes.join(',') || 'ok', times(off), off?.codes.join(',') || 'ok', [faultOf(on, off) || faultOf(off, on), causeOf(cell.id)].filter(Boolean).join(', ')], W))
    }
    const quiet = rows.flatMap(({ on, off }) => [on, off]).filter((r) => r?.probes[0].noWords)
    if (quiet.length) {
      out.push('', '-- after a first turn without words: what set off her next call, and when the words came')
      for (const r of quiet) { const p = r.probes[0]; out.push(pad([r.cell.id, r.typing ? 'typing on' : 'typing off', p.nextWhy ? `next call: ${p.nextWhy}, ${s(p.nextMs)} s after the silent one` : 'no next call', `words at ${s(p.lineMs)}`, r.codes.join(',') || 'ok'], [68, 12, 58, 16, 0])) }
    }
    out.push('')
  }
  const count = (typing, f) => results.filter((r) => r.typing === typing && f(r)).length
  const SW = [40, 12, 12]
  const line = (label, f) => out.push(pad([label, count(true, f), count(false, f)], SW))
  out.push(pad(['TOTALS (cells)', 'typing on', 'typing off'], SW))
  line('played', () => true)
  line('fail', (r) => r.codes.length > 0)
  for (const [f, label] of Object.entries(FAULTS)) {
    const n = (typing) => [...byId.values()].filter(({ on, off }) => (typing ? faultOf(on, off) : faultOf(off, on)) === f).length
    out.push(pad([`  ${label}`, n(true), n(false)], SW))
  }
  line('older line landed first (no fail)', (r) => r.probes.some((p) => p.crossed))
  out.push('')
  for (const code of CODES) line(`  ${code}`, (r) => r.codes.includes(code))
  const sum = (typing, f) => results.filter((r) => r.typing === typing).reduce((n, r) => n + f(r), 0)
  const waits = (typing) => results.filter((r) => r.typing === typing).flatMap((r) => r.waits).sort((a, b) => a - b)
  out.push('')
  for (const [label, f] of [['model calls', (r) => r.calls], ['  of those, her own quiet check-ins', (r) => r.ownCalls], ['lines of hers', (r) => r.lines], ['two lines within 1 s', (r) => r.bursts]]) out.push(pad([label, sum(true, f), sum(false, f)], SW))
  for (const [label, q] of [['wait before a line is shown, median s', 0.5], ['  the same, 90th percentile', 0.9]]) out.push(pad([label, ...[true, false].map((x) => { const w = waits(x); return s(w[Math.floor(w.length * q)] ?? null) })], SW))
  // The less sensible models: runs, and how many of them go wrong each way.
  const bad = results.filter((r) => r.cell.model_does)
  if (bad.length) {
    const BW = [14, 34, 6, 16, 16, 16]
    out.push('', pad(['MODEL', 'trouble', 'runs', 'never answered', 'answered twice', 'done twice'], BW))
    for (const does of BEHAVIOURS) {
      const kinds = new Map()
      for (const r of bad.filter((x) => x.cell.model_does === does)) {
        const k = [r.cell.fault ?? (r.cell.hit ? (r.cell.hitTalk ? 'hit, talks of it' : 'hit, answers too') : 'none'), r.cell.later && 'next call'].filter(Boolean).join(', ')
        kinds.set(k, [...(kinds.get(k) ?? []), r])
      }
      for (const [k, rs] of kinds) {
        const n = (...cs) => rs.filter((r) => cs.some((c) => r.codes.includes(c))).length
        out.push(pad([does, k, rs.length, n('silent', 'byChance'), n('double'), n('repeated')], BW))
      }
    }
  }
  if (trace) for (const r of results) out.push('', `-- ${r.cell.id}, typing ${r.typing ? 'on' : 'off'}`, ...r.trace)
  return out.join('\n')
}
