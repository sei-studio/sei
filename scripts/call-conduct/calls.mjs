/** What one model call of a probe was for, read off the request itself. */
const flat = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text ?? '').join('\n') : '')

/** @returns {{ as: 'check' | 'hangup' | 'reply', note: string, clock: boolean }} */
export function readCall({ system, systemBlocks, tools, messages }) {
  const sys = flat(system ?? systemBlocks)
  const last = flat(messages?.at(-1)?.content)
  if (!tools?.length && sys.includes('is the player in danger, sad, or just talking')) return { as: 'check', note: '', clock: false }
  if (!tools?.length && sys.includes('does the player want this call to end')) return { as: 'hangup', note: '', clock: false }
  return { as: 'reply', note: /\[A separate check[^\]]*\]/.exec(last)?.[0] ?? '', clock: /\[(now|real time): [^\]]*\d\d[^\]]*\]/.test(last) }
}

/** The notes one scene's replies were written with, for the graders. */
export const notesOf = (rows) => [...new Set(rows.flatMap((r) => r.calls.map((c) => c.note)).filter(Boolean))].join('\n')

/** " replies=12 checks=9 (no answer 0) hangup=1 rewritten=2 clock=1" for the last line of a run. */
export function countLine(scenes) {
  const rows = scenes.flatMap((s) => s.rows ?? []).filter((r) => !String(r.q).startsWith('<')) // not <greeting> or <quiet 20s>
  const calls = rows.flatMap((r) => r.calls)
  const n = (as) => calls.filter((c) => c.as === as)
  const rewritten = rows.filter((r) => r.calls.some((c) => c.as === 'check') && new Set(r.calls.filter((c) => c.as === 'reply').slice(0, 2).map((c) => c.note + c.clock)).size > 1)
  return `lines=${rows.length} replies=${n('reply').length} checks=${n('check').length} (no answer ${n('check').filter((c) => !/DANGER|UNSURE|SAD|TALK/i.test(c.text)).length}) hangup=${n('hangup').length} rewritten=${rewritten.length} clock=${n('reply').filter((c) => c.clock).length}`
}
