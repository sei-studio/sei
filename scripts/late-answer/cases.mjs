// T820: the cells of the late-answer test (see world.mjs).
//
// A cell: what she is doing (`action`), when the player speaks (`when`), what
// they say (`says`) and how slow the model is from then on (`model`, ms).
//
// when:  first     0.5 s after the action starts
//        mid       8 s in, with 10 s or more to go
//        last      0.8 s before it ends
//        after     0.3 s after it ended
//        inflight  during a model call (the 30 s silent check-in), mid-action
//        firstTurn during her greeting, right after she joins
//        calm      nothing running and nothing recent (27 s after that job)
//        idle      nothing running, no call in flight (8 s after a small job)

/** How long each action lasts when nobody interrupts it. */
const LASTS = { gather: 30_000, goTo: 22_000, follow: null, craft: 3_000, give: 4_000, fight: 20_000, build: 40_000, search: 8_000 }
const SHORT = ['craft', 'give'] // over in seconds: no "10 s or more left"
const ALL = Object.keys(LASTS).filter((a) => a !== 'search')
const secs = (ms) => `${ms / 1000}s`

function cell({ action = null, when, says, model = 1000, fault = null, completion = null, voice = false, app = false, hit = false, hitTalk = false, quiet = null, callLimit, gap = 1200, lasts, hitAt = null, endAt = null, endsAfter = null, noAnswer = null, does = null, later = false, watch, fact = null, change = null, parts = false, shortAfter = false, sayGap = false }) {
  const list = Array.isArray(says) ? says : [says]
  const id = [voice ? 'voice' : app ? 'app' : 'text', action ?? 'none', when, list.length > 2 ? `${list.length}x${list[0]}` : list.join('+'), secs(model), fault, callLimit && 'callLimit', hit && (hitTalk ? 'hit-talks-of-it' : 'hit'), hitAt && `hit-at-${secs(hitAt)}${hitTalk ? '-talks-of-it' : ''}`, endsAfter && `action-ends-at-${secs(endsAfter)}`, endAt && `session-ends-at-${secs(endAt)}`, quiet && `no-words${quiet.calls === Infinity ? '-ever' : quiet.calls > 1 ? `-x${quiet.calls}` : ''}: ${quiet.does}${lasts ? ` (${secs(lasts)} job)` : ''}`, completion && `then-${completion}`, later && 'on-the-next-call', fact && `${fact}-changes-at-${secs(change)}`, parts && 'three-messages', shortAfter && 'then-short', sayGap && `${secs(gap)}-apart`, does && `model-${does}`].filter(Boolean).join(' ')
  return { id, action, when, says: list, model, fault, completion, voice, app, hit, hitTalk, quiet, callLimit, gap, hitAt, endAt, endsAfter, noAnswer, model_does: does, later, watch, fact, change, parts, shortAfter, lasts: endsAfter ? 8000 + endsAfter : lasts ?? (when === 'inflight' ? 60_000 : LASTS[action]) }
}

export const CELLS = []
const add = (c) => CELLS.push(cell(c))

// 1. A question, over every action and moment.
for (const action of ALL) {
  const moments = action === 'follow' ? ['first', 'mid'] : SHORT.includes(action) ? ['first', 'last', 'after'] : ['first', 'mid', 'last', 'after']
  for (const when of moments) for (const model of [1000, 3000, 8000]) add({ action, when, says: 'question', model })
  // 13 s is over the 12 s call budget, so the moment does not matter.
  add({ action, when: SHORT.includes(action) ? 'first' : 'mid', says: 'question', model: 13_000 })
}
// 2. The other kinds of line, once per action.
for (const action of ALL) {
  const when = SHORT.includes(action) ? 'first' : 'mid'
  for (const says of ['order', 'stop', 'chatter']) for (const model of [1000, 3000]) add({ action, when, says, model })
}
for (const says of ['order', 'stop', 'chatter']) add({ action: 'gather', when: 'mid', says, model: 8000 })
// 3. While a model call is in flight.
for (const says of ['question', 'order', 'stop', 'chatter']) for (const model of [1000, 3000, 8000]) add({ action: 'gather', when: 'inflight', says, model })
// 4. Two quick lines, 1.2 s apart.
for (const says of [['question', 'question'], ['order', 'question'], ['question', 'stop']]) {
  for (const model of [1000, 3000, 8000]) add({ action: 'gather', when: 'mid', says, model })
}
add({ action: 'craft', when: 'first', says: ['question', 'question'] })
// 5. The first turn, and nothing going on.
for (const model of [1000, 3000, 8000, 13_000]) {
  add({ when: 'firstTurn', says: 'question', model })
  add({ when: 'idle', says: 'question', model })
}
for (const says of ['order', 'chatter']) add({ when: 'firstTurn', says })
// 6. One failed call, one call that times out; then a normal one.
for (const fault of ['error', 'timeout']) {
  for (const action of ALL) add({ action, when: SHORT.includes(action) ? 'first' : 'mid', says: 'question', fault })
  add({ action: 'gather', when: 'mid', says: 'order', fault })
  add({ when: 'firstTurn', says: 'question', fault })
}
// 7. The action ends while the answer is being written, and the turn after
// that says nothing (12-14 neutral test: no reply at all in 4 of 4 on 8da22920).
for (const completion of ['silent', 'acts', 'endLoop', 'fails']) add({ action: 'gather', when: 'last', says: 'question', completion })
// 8. The same on a voice call.
for (const when of ['first', 'mid', 'last', 'after', 'inflight']) for (const model of [1000, 3000, 8000]) add({ voice: true, action: 'gather', when, says: 'question', model })
for (const when of ['first', 'last']) add({ voice: true, action: 'craft', when, says: 'question' })
for (const model of [1000, 3000]) {
  for (const says of ['order', 'stop', 'chatter', ['question', 'question']]) add({ voice: true, action: 'gather', when: 'mid', says, model })
  add({ voice: true, when: 'firstTurn', says: 'question', model })
}
for (const fault of ['error', 'timeout']) add({ voice: true, action: 'gather', when: 'mid', says: 'question', fault })
add({ voice: true, action: 'gather', when: 'mid', says: 'question', model: 13_000 })

// 9. The call that should answer fails for good: two timeouts, a 503, or the
// client's own limit on calls per minute. Also a 429, which has its own retry.
for (const fault of ['timeoutTwice', '503', '429']) {
  add({ action: 'gather', when: 'mid', says: 'question', fault, lasts: 60_000 })
  add({ action: 'gather', when: 'inflight', says: 'question', fault, lasts: 90_000 })
  add({ when: 'idle', says: 'question', fault })
}
add({ action: 'gather', when: 'mid', says: 'order', fault: 'timeoutTwice', lasts: 60_000 })
add({ action: 'gather', when: 'mid', says: 'stop', fault: 'timeoutTwice', lasts: 60_000 })
// 30 calls a minute in the app. Two here, so the greeting and the first
// request use it up.
add({ action: 'gather', when: 'mid', says: 'question', callLimit: 2, lasts: 60_000 })
// 10. A zombie hits her while she writes. `hitTalk`: the model does what the
// hit turn asks (say something about the zombie) and leaves the question.
for (const model of [1000, 3000, 8000]) add({ action: 'gather', when: 'mid', says: 'question', model, hit: true })
for (const model of [1000, 3000]) add({ action: 'gather', when: 'mid', says: 'question', model, hit: true, hitTalk: true, lasts: 60_000 })
add({ when: 'idle', says: 'question', model: 3000, hit: true, hitTalk: true })
// 11. During a web search (8 s, the line 1 s in).
for (const says of ['question', 'order', 'stop']) add({ action: 'search', when: 'mid', says })
for (const model of [3000, 8000]) add({ action: 'search', when: 'mid', says: 'question', model })
// 12. Five lines, 1.5 s apart.
for (const model of [1000, 3000, 8000]) add({ action: 'gather', when: 'mid', says: Array(5).fill('question'), model, gap: 1500 })
// 13. Typed in the Sei app while she plays.
for (const when of ['mid', 'inflight']) for (const model of [1000, 3000]) add({ app: true, action: 'gather', when, says: 'question', model })
add({ app: true, when: 'firstTurn', says: 'question' })
add({ app: true, when: 'idle', says: 'question' })
// 14. Her first turn after the line has no say() in it. In a 25 s job (17 s
// left, over before the first silent check-in at 30 s) and in a 60 s one.
const NO_WORDS = ['new action', 'same action', 'action and end_loop', 'remember', 'end_loop', 'nothing']
for (const does of NO_WORDS) {
  for (const lasts of [25_000, 60_000]) add({ action: 'gather', when: 'mid', says: 'question', quiet: { calls: 1, does }, lasts })
  add({ action: 'gather', when: 'mid', says: 'question', model: 3000, quiet: { calls: 1, does }, lasts: 25_000 })
}
for (const does of ['new action', 'nothing']) add({ action: 'gather', when: 'mid', says: 'question', quiet: { calls: 2, does }, lasts: 60_000 })
for (const does of ['remember', 'end_loop', 'nothing']) add({ when: 'idle', says: 'question', quiet: { calls: 1, does } })
add({ when: 'idle', says: 'question', quiet: { calls: 2, does: 'nothing' } })
add({ when: 'firstTurn', says: 'question', quiet: { calls: 1, does: 'nothing' } })

// 15. A line that is still owed (brain/owedLine.js). The answering call fails
// with a 503 (about 2.9 s after the line, all three tries of the client), and
// the next try is due 1 s later. In that second: the action ends, the player
// says something else, a zombie hits her, or the session ends. Then errors
// that last. `noAnswer`: silence is right here, and no more than `calls`
// model calls may be shown the line.
for (const model of [1000, 3000]) {
  add({ action: 'gather', when: 'mid', says: 'question', model, fault: '503', endsAfter: 3400 })
  add({ action: 'gather', when: 'mid', says: ['question', 'question'], model, gap: 3400, fault: '503', lasts: 60_000 })
  add({ action: 'gather', when: 'mid', says: ['question', 'stop'], model, gap: 3400, fault: '503', lasts: 60_000 })
  add({ action: 'gather', when: 'mid', says: 'question', model, fault: '503', hitAt: 3400, lasts: 60_000 })
  add({ action: 'gather', when: 'mid', says: 'question', model, fault: '503', hitAt: 3400, hitTalk: true, lasts: 60_000 })
}
add({ action: 'gather', when: 'mid', says: 'question', fault: '503', endAt: 3400, lasts: 60_000, noAnswer: { calls: 3 } })
add({ when: 'idle', says: 'question', fault: '429 for 58s', watch: 80_000 })
add({ action: 'gather', when: 'mid', says: 'question', fault: '429 for 58s', lasts: 120_000, watch: 80_000 })
for (const fault of ['503 for 10s', 'timeout x3']) add({ action: 'gather', when: 'mid', says: 'question', fault, lasts: 90_000 })
// Never works again: three requests in the first call, one in each of the two
// tries after it, then she leaves it.
add({ when: 'idle', says: 'question', fault: '503 for good', noAnswer: { calls: 5 } })
for (const fault of ['bad key', 'no credit']) add({ when: 'idle', says: 'question', fault, noAnswer: { calls: 1 } })
// The client itself tries every 429 three times before it reports it.
add({ when: 'idle', says: 'question', fault: 'quota used up', noAnswer: { calls: 3 } })
// She read it and chose to say nothing: at once, and after a failed call.
add({ when: 'idle', says: 'question', quiet: { calls: Infinity, does: 'end_loop' }, noAnswer: { calls: 1 } })
add({ when: 'idle', says: 'question', quiet: { calls: Infinity, does: 'end_loop' }, fault: '503', noAnswer: { calls: 4 } })
for (const fault of ['503', 'timeoutTwice']) add({ voice: true, action: 'gather', when: 'mid', says: 'question', fault, lasts: 60_000 })

// 16. Less sensible models (world.mjs, behave) over every way a call can fail,
// be cut or be slow: on the call that has the line, and on the one after it.
export const BEHAVIOURS = ['follows', 'ignores', 'acts', 'talks+acts']
const TROUBLE = [{}, { fault: 'error' }, { fault: 'timeout' }, { fault: 'timeoutTwice' }, { fault: '503' }, { fault: '429' }, { fault: '503 for 10s' }, { hit: true }, { hit: true, hitTalk: true }]
for (const does of BEHAVIOURS) {
  for (const says of ['question', 'order', 'orderGive']) {
    for (const trouble of TROUBLE) {
      for (const later of trouble.fault || trouble.hit ? [false, true] : [false]) {
        add({ when: 'idle', says, does, later, ...trouble })
        add({ action: 'gather', when: 'mid', says, does, later, lasts: 60_000, ...trouble })
      }
    }
  }
}

// 17. The thing her line is about changes 1, 2 and 3 s after she decided on it
// (1 s model, so 2, 3 and 4 s after the player's line): the mob dies, she
// arrives, the block is placed, it is handed over, the item count goes up,
// the order is replaced by another one.
for (const after of [1000, 2000, 3000]) {
  const change = 1000 + after
  for (const action of ['fight', 'goTo', 'build', 'give']) add({ action, when: 'mid', says: 'question', endsAfter: change })
  add({ action: 'gather', when: 'mid', says: 'question', fact: 'count', change })
  add({ action: 'gather', when: 'mid', says: ['order', 'orderGive'], gap: change, sayGap: true, lasts: 60_000 })
  // No action of hers runs: a mob is on her, and somebody or something kills it.
  add({ when: 'calm', says: 'question', fact: 'mob', change })
  // The one case left over: a calm chat about a thing that then moves away.
  add({ when: 'calm', says: 'question', fact: 'sight', change })
}
// 18. A calm chat still reads as typed, and what is waiting comes out at once
// and in order when a mob hits her or the player wants something.
for (const model of [1000, 3000]) add({ when: 'calm', says: 'question', model })
add({ when: 'calm', says: 'question', parts: true })
for (const after of [300, 1500]) {
  add({ when: 'calm', says: 'question', hitAt: 1000 + after })
  add({ when: 'calm', says: 'question', hitAt: 1000 + after, parts: true })
  add({ when: 'calm', says: ['question', 'order'], gap: 1000 + after, sayGap: true })
  add({ when: 'calm', says: ['question', 'question'], gap: 1000 + after, sayGap: true, shortAfter: true })
  add({ when: 'calm', says: ['question', 'question'], gap: 1000 + after, sayGap: true, shortAfter: true, parts: true })
}

/** What the table groups by. */
export function groupOf(c) {
  if (c.model_does) return `model ${c.model_does}`
  if (c.noAnswer) return 'silence is right'
  if (c.fact === 'sight') return 'a fact changes in a calm chat'
  if (c.fact || c.endsAfter && !c.fault || c.says[1] === 'orderGive') return 'the fact changes 1 to 3 s after she decided'
  if (c.when === 'calm') return 'calm chat'
  if (c.hitAt || (c.fault && (c.says.length > 1 || c.endsAfter))) return 'while the next try waits'
  if (c.voice) return 'voice'
  if (c.app) return 'typed in the app'
  if (c.hit) return 'hit while writing'
  if (c.quiet) return 'first turn without words'
  if (c.action === 'search') return 'during a search'
  if (c.callLimit) return 'local call limit'
  if (c.says.length > 2) return 'five quick lines'
  if (c.completion) return 'silent completion turn'
  if (c.fault) return c.fault
  if (c.model > 12_000) return 'model over budget'
  if (c.says.length > 1) return 'two quick lines'
  if (['firstTurn', 'idle', 'inflight'].includes(c.when)) return c.when
  return `${c.says[0]}, ${c.when}`
}
