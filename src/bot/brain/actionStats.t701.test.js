// 261216 (T701): field metrics for the Minecraft repeat complaint classes:
// the strict reply rule + line shape/addressing (class 1), player tasks
// (class 2) and result checks (class 3). Counts and enums only.
import { describe, it, expect } from 'vitest'
import { createActionStats, UNANSWERED_MS, TASK_NO_ACTION_MS } from './actionStats.js'

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}
function withSink() {
  const c = clock()
  const s = createActionStats({ now: c.now })
  const out = []
  s.setLatencySink((x) => out.push(x))
  return { c, s, out }
}
/** The brain picks the line up and one model call comes back. */
function pickUp(s, c, ms = 500) {
  s.noteLineDispatched()
  const r = s.noteLlmCallStart()
  c.advance(ms)
  s.noteLlmCallEnd(r)
  return r
}
const counters = (s) => s.snapshot().counters

describe('class 1: the strict reply rule', () => {
  it('a world action from the response that picked the line up is action_same_turn', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat({ addressed: 'named', shape: 'other' })
    pickUp(s, c)
    s.noteActionStarted()
    expect(out[0]).toMatchObject({ outcome: 'replied', via: 'action', reply_kind: 'action_same_turn' })
    expect(counters(s)).toMatchObject({ replied: 1, replied_strict: 1, unanswered_strict: 0, pending_strict: 0 })
  })

  it('an action from a later response is action_later: old rule replied, strict rule unanswered', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat()
    pickUp(s, c) // the line's response: say nothing, end the turn
    c.advance(2000)
    const idle = s.noteLlmCallStart() // her own next turn
    c.advance(400)
    s.noteLlmCallEnd(idle)
    s.noteActionStarted()
    expect(out[0]).toMatchObject({ outcome: 'replied', via: 'action', reply_kind: 'action_later' })
    expect(counters(s)).toMatchObject({ replied: 1, replied_strict: 0, pending_strict: 1 })
    c.advance(UNANSWERED_MS)
    expect(counters(s)).toMatchObject({ replied: 1, unanswered: 0, unanswered_strict: 1, pending_strict: 0 })
    expect(out).toHaveLength(1)
  })

  it('a queued action that starts before the line is picked up does not answer it; a later say does', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat()
    c.advance(100)
    s.noteActionStarted() // the next tool of a running batch
    expect(out[0]).toMatchObject({ reply_kind: 'action_later', ms: 100 })
    pickUp(s, c)
    c.advance(50)
    s.noteReply()
    expect(out).toHaveLength(1) // the sample went out with the old answer
    expect(counters(s)).toMatchObject({ replied: 1, replied_strict: 1, unanswered_strict: 0, pending_strict: 0 })
  })

  it('a line an earlier action counted can still be picked up and answered by an action', () => {
    const { c, s } = withSink()
    s.notePlayerChat()
    s.noteActionStarted()
    pickUp(s, c)
    s.noteActionStarted()
    expect(counters(s)).toMatchObject({ replied: 1, replied_strict: 1 })
  })

  it('an aborted or failed call does not pick the line up; the restarted one does', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat()
    s.noteLineDispatched()
    const a = s.noteLlmCallStart()
    c.advance(300)
    s.noteLlmCallEnd(a, { aborted: true })
    const b = s.noteLlmCallStart()
    c.advance(300)
    s.noteLlmCallEnd(b, { failed: true })
    const ok = s.noteLlmCallStart()
    c.advance(300)
    s.noteLlmCallEnd(ok)
    s.noteActionStarted()
    expect(out[0].reply_kind).toBe('action_same_turn')
  })

  it('a call already in flight when the line came in is not its pickup', () => {
    const { c, s, out } = withSink()
    const parked = s.noteLlmCallStart()
    c.advance(100)
    s.notePlayerChat()
    s.noteLineDispatched()
    c.advance(100)
    s.noteLlmCallEnd(parked) // came back without a preempt: chosen before the line
    s.noteActionStarted()
    expect(out[0].reply_kind).toBe('action_later')
  })

  it('a say() held back as a repeat is a reply under the old rule only', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat()
    c.advance(800)
    s.noteReply({ sent: false })
    expect(out[0]).toMatchObject({ outcome: 'replied', via: 'say', reply_kind: 'say_suppressed', ms: 800 })
    c.advance(UNANSWERED_MS)
    expect(counters(s)).toMatchObject({ replied: 1, unanswered: 0, replied_strict: 0, unanswered_strict: 1 })
  })

  it('a real say() after a held-back one answers the line inside the window', () => {
    const { c, s } = withSink()
    s.notePlayerChat()
    s.noteReply({ sent: false })
    c.advance(3000)
    s.noteReply()
    c.advance(UNANSWERED_MS)
    expect(counters(s)).toMatchObject({ replied: 1, replied_strict: 1, unanswered_strict: 0 })
  })

  it('a strict reply after the window does not rescue the line', () => {
    const { c, s } = withSink()
    s.notePlayerChat()
    s.noteReply({ sent: false })
    c.advance(UNANSWERED_MS + 1)
    s.noteReply()
    expect(counters(s)).toMatchObject({ replied_strict: 0, unanswered_strict: 1 })
  })

  it('a silent line counts as unanswered under both rules, with no reply_kind', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat({ addressed: 'named', shape: 'question' })
    c.advance(UNANSWERED_MS)
    expect(counters(s)).toMatchObject({ unanswered: 1, unanswered_strict: 1, unanswered_core: 1, unanswered_strict_core: 1 })
    expect(out[0]).toMatchObject({ outcome: 'silent', addressed: 'named', line_shape: 'question' })
    expect(out[0]).not.toHaveProperty('reply_kind')
  })

  it('counts every line of a batch: one say() answers all of them', () => {
    const { c, s } = withSink()
    s.notePlayerChat()
    s.notePlayerChat()
    s.notePlayerChat({ origin: 'app' })
    c.advance(100)
    s.noteReply()
    expect(counters(s)).toMatchObject({ replied: 1, replied_strict: 3, player_msgs: 3 })
  })

  it('lines still waiting at the end are pending, not unanswered', () => {
    const { c, s } = withSink()
    s.notePlayerChat()
    s.noteActionStarted() // action_later: strict-waiting
    s.notePlayerChat() // nothing yet
    c.advance(1000)
    s.abandonPending()
    expect(counters(s)).toMatchObject({ pending_chats: 1, pending_strict: 2, unanswered_strict: 0 })
  })
})

describe('class 1: who the line was for and its shape', () => {
  it('carries addressed / other_humans / line_shape on the sample, enums only', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat({ addressed: 'only_companion', otherHumans: true, shape: 'short_ack' })
    c.advance(10)
    s.noteReply()
    expect(out[0]).toMatchObject({ addressed: 'only_companion', other_humans: true, line_shape: 'short_ack', reply_kind: 'say' })
  })

  it('drops values outside the enums (nothing free-form gets through)', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat({ addressed: 'Steve said hi', otherHumans: 'yes', shape: 'get me wood' })
    c.advance(10)
    s.noteReply()
    expect(out[0]).not.toHaveProperty('addressed')
    expect(out[0]).not.toHaveProperty('other_humans')
    expect(out[0]).not.toHaveProperty('line_shape')
    const json = JSON.stringify(s.snapshot())
    expect(json).not.toContain('Steve')
    expect(json).not.toContain('wood')
  })

  it('a routed app chat is direct; voice lines are never counted', () => {
    const { c, s, out } = withSink()
    s.notePlayerChat({ origin: 'app', addressed: 'no', otherHumans: true, shape: 'other' })
    s.notePlayerChat({ voice: true, shape: 'question' })
    c.advance(10)
    s.noteReply()
    expect(out[0]).toMatchObject({ origin: 'app', addressed: 'direct', line_shape: 'other' })
    expect(out[0]).not.toHaveProperty('other_humans')
    expect(counters(s)).toMatchObject({ msgs_core: 1, msgs_question: 0, msgs_unaddressed: 0 })
  })

  it('core lines leave out bare acks, unaddressed lines and unnamed lines while another human is online', () => {
    const { c, s } = withSink()
    s.notePlayerChat({ addressed: 'named', shape: 'other' }) // core
    s.notePlayerChat({ addressed: 'only_companion', otherHumans: false, shape: 'question' }) // core
    s.notePlayerChat({ addressed: 'only_companion', otherHumans: false, shape: 'yes_no' }) // core
    s.notePlayerChat({ addressed: 'named', shape: 'short_ack' }) // ack
    s.notePlayerChat({ addressed: 'only_companion', otherHumans: true, shape: 'other' }) // humans talking
    s.notePlayerChat({ addressed: 'named', otherHumans: true, shape: 'other' }) // named: core
    s.notePlayerChat({ addressed: 'no', shape: 'other' }) // another companion near
    s.notePlayerChat({ shape: 'other' }) // other games: unknown addressing counts
    c.advance(UNANSWERED_MS)
    expect(counters(s)).toMatchObject({
      player_msgs: 8,
      msgs_core: 5,
      msgs_short_ack: 1,
      msgs_question: 1,
      msgs_yes_no: 1,
      msgs_unaddressed: 1,
      msgs_other_humans: 2,
      unanswered: 8,
      unanswered_core: 5,
      unanswered_strict_core: 5,
    })
  })

  it('a multiplayer line between humans that she ignores does not count against the core rate', () => {
    const { c, s } = withSink()
    s.notePlayerChat({ addressed: 'only_companion', otherHumans: true, shape: 'other' })
    s.notePlayerChat({ addressed: 'named', shape: 'question' })
    pickUp(s, c)
    s.noteReply()
    s.notePlayerChat({ addressed: 'only_companion', otherHumans: true, shape: 'other' })
    c.advance(UNANSWERED_MS)
    const k = counters(s)
    expect(k.unanswered).toBe(1)
    expect(k.unanswered_core).toBe(0)
    expect(k.msgs_core).toBe(1)
  })
})

describe('class 2: player tasks', () => {
  it('counts set, the 60 s checks once, and open at end', () => {
    const { c, s } = withSink()
    const id = s.notePlayerTaskSet()
    expect(typeof id).toBe('number')
    c.advance(TASK_NO_ACTION_MS - 1)
    expect(counters(s)).toMatchObject({ player_tasks_set: 1, player_tasks_no_action_60s: 0, player_tasks_open_at_end: 1 })
    c.advance(1)
    expect(counters(s)).toMatchObject({ player_tasks_no_action_60s: 1, player_tasks_not_started_60s: 1 })
    c.advance(TASK_NO_ACTION_MS)
    expect(counters(s)).toMatchObject({ player_tasks_no_action_60s: 1, player_tasks_not_started_60s: 1, player_tasks_open_at_end: 1 })
  })

  it('a linked action inside 60 s starts it; another action is only a world action', () => {
    const { c, s } = withSink()
    const logs = s.notePlayerTaskSet()
    const coal = s.notePlayerTaskSet()
    c.advance(10_000)
    s.notePlayerTaskWork({ linked: [logs] }) // gather oak_log: also a world action for coal
    c.advance(TASK_NO_ACTION_MS)
    expect(counters(s)).toMatchObject({ player_tasks_no_action_60s: 0, player_tasks_not_started_60s: 1 })
    s.notePlayerTaskEnded(logs)
    s.notePlayerTaskEnded(coal)
    expect(counters(s)).toMatchObject({ player_tasks_done: 1, player_tasks_dropped: 1, player_tasks_open_at_end: 0 })
  })

  it('an action after 60 s does not undo the 60 s count, but still makes it done', () => {
    const { c, s } = withSink()
    const id = s.notePlayerTaskSet()
    c.advance(TASK_NO_ACTION_MS + 5000)
    s.notePlayerTaskWork({ linked: [id] })
    s.notePlayerTaskEnded(id)
    expect(counters(s)).toMatchObject({ player_tasks_no_action_60s: 1, player_tasks_not_started_60s: 1, player_tasks_done: 1 })
  })

  it('an action that started since the asking line counts for a task set after it', () => {
    const { c, s } = withSink()
    const askedAt = c.now()
    c.advance(200)
    s.notePlayerTaskWork({ linked: [] }) // goTo, same batch, before setGoal ran
    c.advance(300)
    const id = s.notePlayerTaskSet({ at: askedAt, linkedAt: askedAt + 200 })
    c.advance(TASK_NO_ACTION_MS)
    expect(counters(s)).toMatchObject({ player_tasks_no_action_60s: 0, player_tasks_not_started_60s: 0 })
    s.notePlayerTaskEnded(id)
    expect(counters(s).player_tasks_done).toBe(1)
  })

  it('an older action, from before the asking line, does not count', () => {
    const { c, s } = withSink()
    s.notePlayerTaskWork()
    c.advance(1000)
    s.notePlayerTaskSet({ at: c.now(), linkedAt: c.now() - 500 })
    c.advance(TASK_NO_ACTION_MS)
    expect(counters(s)).toMatchObject({ player_tasks_no_action_60s: 1, player_tasks_not_started_60s: 1 })
  })

  it('called off on a player line before any action = cancelled, and no 60 s count when it ended first', () => {
    const { c, s } = withSink()
    const id = s.notePlayerTaskSet()
    c.advance(5000)
    s.notePlayerTaskEnded(id, { onPlayerLine: true })
    c.advance(TASK_NO_ACTION_MS)
    expect(counters(s)).toMatchObject({ player_tasks_cancelled: 1, player_tasks_dropped: 0, player_tasks_no_action_60s: 0 })
  })

  it('replaced by her own goal: superseded once, then dropped when she clears it', () => {
    const { c, s } = withSink()
    const id = s.notePlayerTaskSet()
    const started = s.notePlayerTaskSet()
    s.notePlayerTaskWork({ linked: [started] })
    s.notePlayerTaskOwnGoal()
    s.notePlayerTaskOwnGoal()
    expect(counters(s).player_tasks_superseded).toBe(1)
    c.advance(1000)
    s.notePlayerTaskEnded(id)
    expect(counters(s)).toMatchObject({ player_tasks_dropped: 1, player_tasks_open_at_end: 1 })
    s.notePlayerTaskEnded(id) // already ended: ignored
    expect(counters(s).player_tasks_dropped).toBe(1)
  })
})

describe('class 3: result checks', () => {
  it('counts checks and mismatches per kind, ignores unknown kinds', () => {
    const { s } = withSink()
    s.noteResultCheck('place', true)
    s.noteResultCheck('place', false)
    s.noteResultCheck('give', false)
    s.noteResultCheck('dig', true)
    s.noteResultCheck('__proto__', true)
    expect(counters(s)).toMatchObject({
      action_result_checked_place: 2,
      action_result_mismatch_place: 1,
      action_result_checked_give: 1,
      action_result_mismatch_give: 0,
      action_result_checked_craft: 0,
    })
    expect(Object.keys(counters(s)).some((k) => k.includes('dig'))).toBe(false)
  })
})
