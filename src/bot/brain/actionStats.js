// src/bot/brain/actionStats.js — per-session action outcome counters (261011).
//
// Why: two paying users cancelled calling the Minecraft companion "too stupid",
// and nothing told us WHICH actions failed: bot logs stay on the user's PC and
// PostHog only saw a session-end reason. This module keeps privacy-safe
// aggregate counters for the life of one bot process (= one summon) and hands
// a compact snapshot up the port to main, which ships ONE `mc_session_actions`
// event when the play session closes (src/main/mcActionTelemetry.ts).
//
// Privacy contract: only counts, durations and short closed enums are stored.
// No chat text, player names, coordinates, item/block names or persona text
// ever enter this module's state. Action NAMES are registry identifiers
// (gather, goTo, ...), never model-supplied strings, and main re-validates them
// against a strict charset before anything leaves the machine.
//
// Process-level singleton (`sessionActionStats`): the runtime may rebuild the
// brain per connection (reconnects), but the session is the process.

import { isModelUnavailableError } from './llm/modelRefusal.js'

/** Closed failure classes. Anything unrecognised falls to 'error'. */
export const FAIL_REASONS = Object.freeze([
  'no_path',
  'timeout',
  'missing_materials',
  'target_not_found',
  'aborted_by_preempt',
  'partial',
  'refused',
  'bad_args',
  'error',
])

/** Closed LLM error classes. */
export const LLM_ERROR_CLASSES = Object.freeze(['429', '401', '402', '5xx', 'timeout', 'model', 'refusal', 'other'])
/** 261111: connection drop classes (adapter/minecraft/connect.js dropClassFor). */
export const DROP_CLASSES = Object.freeze(['kick', 'keepalive', 'socket', 'reset', 'other'])

/** A player line with no say() and no world action within this window counts as unanswered. */
export const UNANSWERED_MS = 20_000

/**
 * 261216 (T701): what answered a replied line, on its reply_latency sample.
 *   say               a say() that reached chat or the call
 *   action_same_turn  a world action started from the first model response
 *                     that came back after the brain picked the line up
 *   action_later      any other world action (her own next step, a queued
 *                     batch, a later turn)
 *   say_suppressed    a say() held back (a repeat of her last line, or the
 *                     idle-chatter floor), so nothing reached the player
 * Only `say` and `action_same_turn` are a reply under the strict rule.
 */
export const REPLY_KINDS = Object.freeze(['say', 'action_same_turn', 'action_later', 'say_suppressed'])
/**
 * 261224 (T789): when a say() reply went out. 'stream' = at its tool block's
 * close in the streamed response (early say), 'response' = after the whole
 * response (a provider without streaming, a declined early line, a farewell).
 */
export const SAY_EMITS = Object.freeze(['stream', 'response'])
/**
 * 261224 (T789): why a say() that was ready mid-stream was NOT sent early
 * (it went out after the response instead): she died meanwhile, a say() or
 * search() line came before it, no usable text, the action it was written
 * about settled meanwhile (pass 84), a fight tool before it was stale.
 */
export const SAY_EARLY_SKIPS = Object.freeze(['death', 'line_before', 'no_text', 'settled', 'stale'])
/**
 * 261227 (T820): how a line with no answer in the window ended (`owed_end`,
 * on silent / error / aborted samples only; brain/owedLine.js).
 *   declined      a whole turn ran on it and she said nothing
 *   acted         she did something about it without a word, and the call that
 *                 should have added the word failed
 *   replaced      the player said something newer first
 *   attempts      every try failed
 *   expired       too old to try again
 *   refused       the provider refused the answer, the second try included
 *   terminal      an error no later try can change (key, credit, quota)
 *   stopped       the session ended or the game was paused
 *   still_trying  a call for it failed and another try was due when the
 *                 sample went out, so she may have answered later
 */
export const OWED_ENDS = Object.freeze(['declined', 'acted', 'replaced', 'attempts', 'expired', 'refused', 'terminal', 'stopped', 'still_trying'])
/** 261216: who a typed line was for (see notePlayerChat). */
export const ADDRESSED_KINDS = Object.freeze(['named', 'direct', 'only_companion', 'no'])
/** 261216: closed line shapes (brain/lineShape.js). */
export const LINE_SHAPE_VALUES = Object.freeze(['question', 'short_ack', 'yes_no', 'other'])
/** 261216: a player task with no world action this long after it was set. */
export const TASK_NO_ACTION_MS = 60_000
/** 261216: action kinds whose reported result is checked against the bag. */
export const RESULT_CHECK_KINDS = Object.freeze(['place', 'craft', 'give'])
/** Backstop on player tasks tracked at once (a session sets a handful). */
const MAX_OPEN_TASKS = 64

/**
 * 261231 (T891): numbers about a model that runs on the player's computer
 * (llm/ollamaProvider.js, llm/unfinishedLine.js), sent as `ollama` in the
 * snapshot, only when there are any. Sizes, times and closed enums; main keeps
 * its own list (mcActionTelemetry.ts).
 */
export const OLLAMA_COUNTS = Object.freeze(['ctx_grows', 'ctx_over', 'late_replies', 'unfinished'])

const ACTION_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/
/** Hard bound on distinct action names held (registry has ~30; this is a backstop). */
const MAX_ACTION_NAMES = 64

/**
 * Classify a returned result STRING. Returns a FAIL_REASONS member, or null
 * when the text reads as a success. Behaviors report most outcomes as plain
 * strings (see behaviors/*.js), so this is a pattern map over those strings,
 * not a contract; unknown shapes count as success rather than inventing a
 * failure.
 */
export function classifyResultText(text) {
  const s = String(text ?? '').trim().toLowerCase()
  if (!s) return null
  // Free text the bot merely READ (sign contents) must not be pattern-matched.
  if (s.startsWith('sign:')) return null
  // follow keeps trailing after an interrupt: still doing what was asked.
  if (/still trailing/.test(s)) return null

  if (/^aborted\b|\(aborted|aborted after|\binterrupted\b/.test(s)) return 'aborted_by_preempt'

  // gather / dig progress "gathered K/W name": K<W is a short harvest, K=0 nothing.
  const prog = s.match(/^(?:gathered|dug) (\d+)\/(\d+)/)
  if (prog) {
    const got = Number(prog[1]), want = Number(prog[2])
    if (got >= want) return null
    return got === 0 ? 'target_not_found' : 'partial'
  }

  // A build that placed some cells but not all (its reason text names reach).
  if (/cells failed|^built nothing|^build halted|^shelter unfinished/.test(s)) return 'partial'
  if (/\btimeout\b|timed out|ran out of time/.test(s)) return 'timeout'
  // attackEntity (261011): the mob left the entity table without dying, or
  // none was in range. Checked before no_path ("out of range" in the text).
  if (/lost sight of |^no \S.* within \d+ blocks to attack/.test(s)) return 'target_not_found'
  if (/^stuck\b|cant_reach|can't reach|cannot reach|could ?n[o']t reach|unreachable|out of range|out of reach|too far|no path|nopath|no open spot in reach|no reachable/.test(s)) return 'no_path'
  if (/^no \S.* in (your )?inventory|you only have|ran out of|^no \S.* to (smelt|fuel|deposit)|needs a crafting table|no crafting recipe|not enough|holding nothing|no tool that can|drops nothing unless mined with|^cannot hold/.test(s)) return 'missing_materials'
  if (/in loaded chunks|not found|no such|no known ids|target gone|^gone$|^no block|no sign there|no container open|no furnace open|no item named|target changed|nothing smelted|chest empty|^no \S+ in the \S+ \(it holds|^the \S+ is empty$|not a bed|^no_bot$/.test(s)) return 'target_not_found'
  // attackEntity's critical-health stop (261011) refuses or ends the fight.
  if (/^did not attack |, then stopped: you are down to /.test(s)) return 'refused'
  if (/^cannot |^can't |^couldn't |^could not |\bfailed\b|^busy |spar mode is off|food bar full|must specify|no item specified|inventory full/.test(s)) return 'refused'
  return null
}

/**
 * Outcome of one executeAction call. Returns null for success or a
 * FAIL_REASONS member.
 * @param {{ result?: unknown, error?: unknown, aborted?: boolean }} o
 */
export function classifyActionOutcome({ result, error, aborted = false } = {}) {
  if (error) {
    if (aborted || error?.name === 'AbortError') return 'aborted_by_preempt'
    if (error?.name === 'ZodError' || Array.isArray(error?.issues)) return 'bad_args'
    if (/^Unknown action/.test(String(error?.message ?? ''))) return 'bad_args'
    return classifyResultText(error?.message ?? String(error)) ?? 'error'
  }
  if (typeof result === 'string') return classifyResultText(result)
  if (result && typeof result === 'object') {
    if (result.found === false) return classifyResultText(result.reason) ?? 'target_not_found'
    if (result.ok === false) return classifyResultText(result.reason) ?? 'error'
    if (result.skip === true) return null
    if (typeof result.text === 'string') return classifyResultText(result.text)
  }
  return null
}

/** Classify an LLM call error into LLM_ERROR_CLASSES. */
export function classifyLlmError(err) {
  if (!err) return 'other'
  if (err.refused === true) return 'refusal'
  if (err.isTimeout === true || /timed? ?out/i.test(String(err.message ?? ''))) return 'timeout'
  // 261221 (T759): the picked model is missing or retired (Gemini's "no
  // longer available" 404, OpenAI model_not_found). Was 'other'.
  if (isModelUnavailableError(err)) return 'model'
  const status = Number(err.status ?? err.statusCode)
  if (status === 429) return '429'
  if (status === 401) return '401'
  if (status === 402) return '402'
  if (status >= 500 && status < 600) return '5xx'
  return 'other'
}

function emptyAction() {
  return { n: 0, ok: 0, fail: 0, ms: 0, reasons: {} }
}

/**
 * 261106 reply_latency: one sample per timed player turn, handed to the sink
 * set with setLatencySink (bot index.js posts it up the port as
 * {type:'reply-latency'}; main samples and sends it, src/main/replyLatency.ts).
 * Shape only: where the line came from, its 1-based number in the session
 * (per origin), the wait in ms, and how it ended.
 *
 * 261126 (O5, T554): the sample also says where the wait went, so the field
 * can tell our time from the model's. All integer ms from the line's arrival
 * (the same start as `ms`) unless noted, each absent when the turn never got
 * there:
 *   - `dispatch_ms`       the brain picked the line up (FSM dispatch, or a
 *                         preempt folding it into a parked call). Above a few
 *                         ms it waited behind other brain work.
 *   - `llm_request_ms`    the first LLM request after the line went out
 *                         (dispatch + preempt unwind + turn/snapshot build).
 *   - `llm_last_request_ms` the request whose response carried the reply.
 *   - `llm_response_ms`   that response arrived (absent when the reply went
 *                         out mid-stream, an early say()).
 *   - `llm_model_ms`      total time an LLM call was in flight inside the
 *                         wait (calls in flight at the line are counted from
 *                         the line). `ms - llm_model_ms` is client time:
 *                         queueing, turn builds, inline tools, emit.
 *   - `say_ready_ms`      the reply's say() input was complete in the
 *                         streamed response (261224, T789; absent on a
 *                         provider that does not stream). With `say_emit`
 *                         'stream' the line went out right then.
 *   - `llm_calls`         COUNT of LLM requests started after the line, the
 *                         reply's own included (tool rounds, retries).
 *   - `llm_aborted`       COUNT of calls in the wait that ended aborted or
 *                         timed out (preempt restarts, timeout retries).
 *   - `llm_rate_limited`  COUNT of calls the client-side rate limit dropped
 *                         in the wait (no request went out; a dropped turn).
 *   - `ollama_load_ms`, `ollama_prompt_tokens`, `ollama_cached_tokens`,
 *     `ollama_prompt_ms`, `ollama_output_tokens`, `ollama_output_ms` (261231,
 *                         T891): what Ollama says about the call behind the
 *                         reply. Only for a model on the player's computer.
 *   - `typing_sent`, `typing_reason`, `typing_wait_ms` (261227): how the
 *                         answer waited to be "typed" in the in-game chat
 *                         (typingPolicy.js TYPING_SENT, BUSY_REASONS). A
 *                         DURATION, from her decision to the first message in
 *                         chat; it is NOT in `ms`, which ends at the decision.
 *   - `busy_at_line`      closed enum, what the brain was doing when the line
 *                         came in: idle (no turn open), llm (a call in
 *                         flight), action (a world action running, no call),
 *                         turn (a turn open between calls).
 *
 * @typedef {'idle'|'llm'|'action'|'turn'} BusyAtLine
 * @typedef {{ origin: 'game'|'app', turn: number, ms: number,
 *   outcome: 'replied'|'silent'|'error'|'aborted', via?: 'say'|'action',
 *   dispatch_ms?: number, llm_request_ms?: number, llm_last_request_ms?: number,
 *   llm_response_ms?: number, llm_model_ms?: number, llm_calls?: number,
 *   llm_aborted?: number, llm_rate_limited?: number, busy_at_line?: BusyAtLine,
 *   say_ready_ms?: number, say_emit?: 'stream'|'response',
 *   say_early_skip?: 'death'|'line_before'|'no_text'|'settled'|'stale',
 *   attempts?: number, typing_sent?: 'off'|'at_once'|'waited'|'released',
 *   typing_reason?: string, typing_wait_ms?: number,
 *   owed_end?: 'declined'|'replaced'|'attempts'|'expired'|'terminal'|'stopped'|'still_trying',
 *   reply_kind?: 'say'|'action_same_turn'|'action_later'|'say_suppressed',
 *   addressed?: 'named'|'direct'|'only_companion'|'no', other_humans?: boolean,
 *   line_shape?: 'question'|'short_ack'|'yes_no'|'other' }} ReplyLatencySample
 */

/** 261126: closed `busy_at_line` values. */
export const BUSY_AT_LINE = Object.freeze(['idle', 'llm', 'action', 'turn'])
/** Backstop on LLM call records held for reply phases (one turn makes a handful). */
const MAX_LLM_CALL_RECORDS = 64

/**
 * @param {{ now?: () => number, unansweredMs?: number }} [opts]
 */
export function createActionStats({ now = () => Date.now(), unansweredMs = UNANSWERED_MS } = {}) {
  const startedAt = now()
  /** @type {Map<string, {n:number, ok:number, fail:number, ms:number, reasons:Record<string, number>}>} */
  let actions = new Map()
  let counters = {}
  let llmErrors = {}
  // 261230 (T857): the provider's category of the newest refused call.
  let refusalCategory = null
  /**
   * Player lines not yet followed by a reply or action: arrival time, origin
   * ('game' = typed in the game's chat, 'app' = a Sei chat routed in) and the
   * line's turn number for reply_latency.
   * `reported` = its reply_latency sample already went out (abandonPending).
   * 261126: `dispatchAt` = when the brain first picked it up, `busy` = what
   * the brain was doing when it arrived (reply phases).
   * `rateLimited` = personality calls the rate limit dropped while it waited.
   * @type {{ at: number, origin: 'game'|'app', turn: number, reported?: boolean, dispatchAt?: number, busy?: string, rateLimited?: number }[]}
   */
  let pendingChats = []
  /**
   * 261216 (T701): lines the old rule already counted as replied (a world
   * action from a later turn, or a say() that was held back) that can still
   * get a strict reply inside the window. Same entry objects as pendingChats.
   */
  let strictWait = []
  /**
   * 261216: LLM call sequence. `pickCall` on a line = the first call that
   * started after the brain picked it up and came back with a response;
   * `lastOkCall` = the latest call that came back, i.e. the response any
   * world action starting now was chosen by.
   */
  let callSeq = 0
  let lastOkCall = 0
  /**
   * 261216: the player's tasks set this session, by an opaque number the
   * orchestrator holds against its goal key (no text here):
   * { setAt, anyAt?, linkedAt?, checked?, superseded? }.
   * @type {Map<number, {setAt:number, anyAt?:number, linkedAt?:number, checked?:boolean, superseded?:boolean}>}
   */
  let tasks = new Map()
  let taskSeq = 0
  /** 261216: when the last world action started (player-task credit). */
  let lastWorkAt = -Infinity
  /**
   * 261126: LLM calls that may overlap a waiting line, for reply phases.
   * Trimmed to the in-flight ones whenever no line is waiting.
   * @type {{ start: number, end?: number, aborted?: boolean, failed?: boolean }[]}
   */
  let llmCalls = []
  /** Timed player lines so far, per origin (reply_latency turn numbers). */
  let turns = { game: 0, app: 0 }
  /** When the last LLM error happened: an unanswered line after it ended in 'error'. */
  let lastLlmErrorAt = -Infinity
  /** @type {((s: ReplyLatencySample) => void) | null} */
  let latencySink = null
  /**
   * 261227: samples of a reply whose line is not shown yet (noteReply hold).
   * `holding` collects them while noteReply runs.
   * @type {Set<ReplyLatencySample[]>}
   */
  const held = new Set()
  let holding = null
  let meta = {}
  let metaProvider = null
  /** 261231: see OLLAMA_COUNTS. */
  let ollama = {}
  /** 261205: kick code of the latest kicked drop (noteBodyDrop), or null. */
  let dropKickCode = null
  let dirty = false

  function reset() {
    actions = new Map()
    ollama = {}
    counters = {
      llm_turns: 0,
      silent_turns: 0,
      say_turns: 0,
      stuck: 0,
      deaths: 0,
      player_msgs: 0,
      voice_msgs: 0,
      voice_interrupt_msgs: 0,
      voice_interrupt_stops: 0,
      unanswered: 0,
      replied: 0,
      reply_ms_total: 0,
      // 261126: personality calls dropped by the client-side rate limit.
      llm_rate_limited: 0,
      // 261210 (pass 79): loops that ended quiet and held the next idle tick.
      quiet_holds: 0,
      // 261216 (T701): the strict reply rule and the lines that need one.
      replied_strict: 0,
      unanswered_strict: 0,
      msgs_question: 0,
      msgs_short_ack: 0,
      msgs_yes_no: 0,
      msgs_unaddressed: 0,
      msgs_other_humans: 0,
      msgs_core: 0,
      unanswered_core: 0,
      unanswered_strict_core: 0,
      // 261216: what happened to the player's tasks (setGoal for_player).
      player_tasks_set: 0,
      player_tasks_done: 0,
      player_tasks_dropped: 0,
      player_tasks_cancelled: 0,
      player_tasks_superseded: 0,
      player_tasks_no_action_60s: 0,
      player_tasks_not_started_60s: 0,
      // 261216: place/craft/give results checked against the bag.
      action_result_checked_place: 0,
      action_result_checked_craft: 0,
      action_result_checked_give: 0,
      action_result_mismatch_place: 0,
      action_result_mismatch_craft: 0,
      action_result_mismatch_give: 0,
    }
    llmErrors = {}
    refusalCategory = null
    pendingChats = []
    strictWait = []
    callSeq = 0
    lastOkCall = 0
    tasks = new Map()
    taskSeq = 0
    lastWorkAt = -Infinity
    llmCalls = []
    turns = { game: 0, app: 0 }
    lastLlmErrorAt = -Infinity
    dropKickCode = null
    dirty = false
  }
  reset()

  /** Drop finished call records nobody waiting can still need. */
  function trimLlmCalls() {
    if (pendingChats.length === 0) llmCalls = llmCalls.filter((c) => c.end === undefined)
    if (llmCalls.length > MAX_LLM_CALL_RECORDS) llmCalls = llmCalls.slice(-MAX_LLM_CALL_RECORDS)
  }

  /**
   * 261126: where one line's wait went (see ReplyLatencySample). Shape only:
   * offsets and counts.
   */
  function phasesFor(p, t) {
    const out = {}
    const ms = (at) => Math.max(0, Math.round(at - p.at))
    if (Number.isFinite(p.dispatchAt) && p.dispatchAt <= t) out.dispatch_ms = ms(p.dispatchAt)
    if (p.busy && BUSY_AT_LINE.includes(p.busy)) out.busy_at_line = p.busy
    // 261224 (T789): the reply's say() input was complete in the stream.
    if (Number.isFinite(p.sayReadyAt) && p.sayReadyAt >= p.at && p.sayReadyAt <= t) out.say_ready_ms = ms(p.sayReadyAt)
    let modelMs = 0
    let calls = 0
    let aborted = 0
    let first = null
    let last = null
    for (const c of llmCalls) {
      if (c.start > t) continue
      const end = c.end === undefined || c.end > t ? t : c.end
      if (end <= p.at) continue
      modelMs += end - Math.max(c.start, p.at)
      if (c.aborted && c.end !== undefined && c.end <= t) aborted += 1
      if (c.start >= p.at) {
        calls += 1
        if (!first) first = c
        last = c
      }
    }
    if (first) out.llm_request_ms = ms(first.start)
    if (last) {
      out.llm_last_request_ms = ms(last.start)
      if (last.end !== undefined && last.end <= t && !last.aborted && !last.failed) {
        out.llm_response_ms = ms(last.end)
        // 261231 (T891): Ollama's own numbers for that call.
        for (const [k, v] of Object.entries(last.local ?? {})) out[`ollama_${k}`] = v
      }
    }
    if (modelMs > 0 || calls > 0) out.llm_model_ms = Math.max(0, Math.round(modelMs))
    out.llm_calls = calls
    out.llm_aborted = aborted
    out.llm_rate_limited = p.rateLimited ?? 0
    return out
  }

  /** Send one pending line's reply_latency sample (once per line). */
  function report(p, outcome, t, via, emit) {
    if (p.reported) return
    p.reported = true
    if (!latencySink) return
    /** @type {ReplyLatencySample} */
    const sample = { origin: p.origin, turn: p.turn, ms: Math.max(0, t - p.at), outcome }
    if (via) sample.via = via
    try { Object.assign(sample, phasesFor(p, t)) } catch {}
    // 261224 (T789): early-say success/fallback, say() replies only.
    if (via === 'say' && SAY_EMITS.includes(emit)) {
      sample.say_emit = emit
      if (emit !== 'stream' && SAY_EARLY_SKIPS.includes(p.sayEarlySkip)) sample.say_early_skip = p.sayEarlySkip
    }
    // 261216 (T701): shape of the line and what answered it. Enums only.
    if (outcome === 'replied' && p.replyKind) sample.reply_kind = p.replyKind
    if (p.addressed) sample.addressed = p.addressed
    if (typeof p.otherHumans === 'boolean') sample.other_humans = p.otherHumans
    if (p.shape) sample.line_shape = p.shape
    // 261227 (T820): tries at the line, the failed ones and the one that got
    // through, if any.
    const end = outcome === 'replied' ? null : p.owedEnd ?? (p.failedTries ? 'still_trying' : null)
    if (end) sample.owed_end = end
    const gotThrough = outcome === 'replied' || end === 'declined'
    sample.attempts = Math.max(1, (p.failedTries ?? 0) + (gotThrough ? 1 : 0))
    if (holding && outcome === 'replied') { holding.push(sample); return }
    try { latencySink(sample) } catch {}
  }

  /** 261227: the line behind these samples is shown (or the session ends). */
  function sendHeld(samples, typing) {
    if (!held.delete(samples)) return
    for (const s of samples) { try { latencySink?.({ ...s, ...typing }) } catch {} }
  }

  function bump(key, by = 1) {
    counters[key] = (counters[key] ?? 0) + by
    dirty = true
  }

  /** Move player lines older than the window into `unanswered`. */
  function sweep(t = now()) {
    sweepTasks(t)
    if (strictWait.length) {
      const still = []
      for (const p of strictWait) {
        if (t - p.at >= unansweredMs) strictMiss(p)
        else still.push(p)
      }
      strictWait = still
    }
    if (pendingChats.length === 0) return
    const keep = []
    for (const p of pendingChats) {
      if (t - p.at >= unansweredMs) {
        bump('unanswered')
        if (p.core) bump('unanswered_core')
        strictMiss(p)
        report(p, lastLlmErrorAt >= p.at ? 'error' : 'silent', t)
      } else keep.push(p)
    }
    pendingChats = keep
    trimLlmCalls()
  }

  /** 261216: a line's window closed with no strict reply. */
  function strictMiss(p) {
    bump('unanswered_strict')
    if (p.core) bump('unanswered_strict_core')
  }

  /**
   * 261216: does this say/action event answer line `p` under the strict
   * rule? Marks the line either way; returns true when it is answered.
   */
  function strictAnswers(p, via, sent) {
    let kind
    if (via === 'say') kind = sent ? 'say' : 'say_suppressed'
    else kind = p.pickCall !== undefined && p.pickCall === lastOkCall ? 'action_same_turn' : 'action_later'
    if (!p.replyKind) p.replyKind = kind
    if (kind === 'say' || kind === 'action_same_turn') {
      bump('replied_strict')
      return true
    }
    return false
  }

  /**
   * The bot responded (said something, or started a world action).
   * @param {'say'|'action'} via
   */
  function answer(via, t = now(), { sent = true, emit } = {}) {
    sweep(t)
    // 261216: lines the old rule already counted may still get a strict reply.
    if (strictWait.length) strictWait = strictWait.filter((p) => !strictAnswers(p, via, sent))
    if (pendingChats.length === 0) return
    // Latency is measured from the OLDEST waiting line: one reply answers the batch.
    bump('replied')
    bump('reply_ms_total', Math.max(0, t - pendingChats[0].at))
    // 261216: the strict rule, per line (before the samples, which carry reply_kind).
    for (const p of pendingChats) if (!strictAnswers(p, via, sent)) strictWait.push(p)
    // reply_latency: one sample per origin in the batch, from its oldest line.
    for (const origin of ['game', 'app']) {
      const oldest = pendingChats.find((p) => p.origin === origin)
      if (oldest) report(oldest, 'replied', t, via, emit)
    }
    pendingChats = []
    trimLlmCalls()
  }

  /** 261216: the 60 s check of each open player task, once its window closed. */
  function sweepTasks(t) {
    if (tasks.size === 0) return
    for (const task of tasks.values()) checkTask(task, t)
  }
  function checkTask(task, t) {
    if (task.checked) return
    const end = task.setAt + TASK_NO_ACTION_MS
    if (t < end) return
    task.checked = true
    if (!(Number.isFinite(task.anyAt) && task.anyAt <= end)) bump('player_tasks_no_action_60s')
    if (!(Number.isFinite(task.linkedAt) && task.linkedAt <= end)) bump('player_tasks_not_started_60s')
  }

  return {
    /**
     * One executeAction settled.
     * @param {string} name registry action name
     * @param {number} durationMs
     * @param {string|null} failReason null = success, else a FAIL_REASONS member
     */
    recordAction(name, durationMs, failReason = null) {
      if (typeof name !== 'string' || !ACTION_NAME_RE.test(name)) name = 'other'
      let a = actions.get(name)
      if (!a) {
        if (actions.size >= MAX_ACTION_NAMES) name = 'other'
        a = actions.get(name) ?? emptyAction()
        actions.set(name, a)
      }
      a.n += 1
      a.ms += Math.max(0, Math.round(Number(durationMs) || 0))
      if (failReason == null) {
        a.ok += 1
      } else {
        const r = FAIL_REASONS.includes(failReason) ? failReason : 'error'
        a.fail += 1
        a.reasons[r] = (a.reasons[r] ?? 0) + 1
      }
      dirty = true
    },
    /** A world action was dispatched: counts as a response to waiting player lines. */
    noteActionStarted() { answer('action') },
    /** One LLM response arrived; `said` = it carried a say() line. */
    noteLlmTurn({ said = false } = {}) {
      bump('llm_turns')
      bump(said ? 'say_turns' : 'silent_turns')
    },
    /**
     * 261126: an LLM request went out (reply phases). Returns a handle for
     * noteLlmCallEnd. Timestamps only.
     */
    noteLlmCallStart() {
      const rec = { start: now(), seq: ++callSeq }
      llmCalls.push(rec)
      trimLlmCalls()
      return rec
    },
    /**
     * 261126: that request settled. `aborted` = preempted or timed out,
     * `failed` = any other error; neither carried a reply.
     * 261231 (T891): `local` = Ollama's numbers for it (ollamaSession callNumbers).
     */
    noteLlmCallEnd(rec, { aborted = false, failed = false, local = null } = {}) {
      if (!rec || typeof rec !== 'object' || rec.end !== undefined) return
      rec.end = now()
      if (local) rec.local = local
      if (aborted) rec.aborted = true
      else if (failed) rec.failed = true
      else if (Number.isInteger(rec.seq)) {
        // 261216: the response world actions starting now were chosen by, and
        // the first one each picked-up line was in front of.
        lastOkCall = rec.seq
        for (const list of [pendingChats, strictWait]) {
          for (const p of list) {
            if (p.pickCall === undefined && Number.isFinite(p.dispatchAt) && rec.start >= p.dispatchAt) p.pickCall = rec.seq
          }
        }
      }
      trimLlmCalls()
    },
    /**
     * 261126: a personality call was dropped by the client-side rate limit
     * (orchestrator personalityBucket): no request went out. Counted for the
     * session and for every line waiting at the time.
     */
    noteLlmRateLimited() {
      bump('llm_rate_limited')
      for (const p of pendingChats) p.rateLimited = (p.rateLimited ?? 0) + 1
    },
    /**
     * 261126: the brain picked up the waiting player line(s) (FSM dispatch or
     * a preempt fold). Only the first pickup of each line counts.
     */
    noteLineDispatched() {
      const t = now()
      for (const p of pendingChats) if (p.dispatchAt === undefined) p.dispatchAt = t
      // 261216: a line an earlier action already "answered" can still be picked up.
      for (const p of strictWait) if (p.dispatchAt === undefined) p.dispatchAt = t
    },
    noteLlmError(err) {
      lastLlmErrorAt = now()
      const c = classifyLlmError(err)
      if (c === 'refusal') refusalCategory = err.category ?? 'none'
      llmErrors[c] = (llmErrors[c] ?? 0) + 1
      dirty = true
    },
    /** 261210 (pass 79): a loop ended quiet, so the next idle tick waits (QUIET_LOOP_HOLD_MS). */
    noteQuietHold() { bump('quiet_holds') },
    noteStuck() { bump('stuck') },
    /**
     * 261212: the player she follows left her view (follow.js), by how:
     * 'portal' | 'out_of_range' | 'died' | 'vanished'. Counts only.
     */
    noteOwnerLost(kind) {
      bump('owner_lost')
      const k = { portal: 'portal', out_of_range: 'far', died: 'died', vanished: 'vanished' }[kind]
      if (k) bump(`owner_lost_${k}`)
    },
    /**
     * 261212: a catch-up step for that lost player: 'portal', 'walk_last_seen'
     * / 'walk_spawn' (walk), 'teleport', 'no_way' (nothing she can do), or
     * 'found' (back in view after a loss).
     */
    noteTrailStep(step) {
      const k = { portal: 'portal', walk_last_seen: 'walk', walk_spawn: 'walk', teleport: 'teleport', no_way: 'no_way', found: 'found' }[step]
      if (k) bump(`trail_${k}`)
    },
    noteDeath() { bump('deaths') },
    /**
     * 261111: the Minecraft connection dropped after spawn. `cls` is the
     * allowlisted dropClassFor() class; `rejoin` = the world still answered
     * and she is rejoining; `pingFailed` = no status ping answered, so the
     * session ends as world_closed.
     */
    noteBodyDrop({ cls = 'other', rejoin = false, pingFailed = false, pingFail = null, kickCode = null } = {}) {
      bump('body_drops')
      bump(`drop_${DROP_CLASSES.includes(cls) ? cls : 'other'}`)
      if (rejoin) bump('body_rejoins')
      if (pingFailed) bump('drop_ping_failed')
      // 261205: how the dead ping failed (refused = port closed, timeout =
      // host hung) and the kick code of the latest kicked drop (a short
      // allowlisted code from kickReasonCode, never the server's text).
      if (pingFailed && (pingFail === 'refused' || pingFail === 'timeout')) bump(`drop_ping_${pingFail}`)
      if (typeof kickCode === 'string' && /^[a-z0-9_.]{1,40}$/.test(kickCode)) dropKickCode = kickCode
    },
    /**
     * 261205: a rejoin after a post-spawn drop spawned `ms` after the drop
     * (how long the player saw her gone). Total and max for the session.
     */
    noteRejoinSpawn(ms) {
      if (!Number.isFinite(ms) || ms < 0) return
      const v = Math.round(ms)
      bump('rejoin_ms_total', v)
      if (v > (counters.rejoin_ms_max ?? 0)) counters.rejoin_ms_max = v
    },
    /**
     * A player line that should get a response. `voice` lines are counted but
     * not timed (the app's voice clock times calls). `origin` 'app' = a Sei
     * chat message routed into this session (deliverSeiChat).
     * 261112: `interrupted` = a voice line that cut her off mid-line.
     * 261126: `busy` = what the brain was doing when it arrived (BUSY_AT_LINE).
     */
    notePlayerChat({ voice = false, origin = 'game', interrupted = false, busy = null, addressed = null, otherHumans = null, shape = null } = {}) {
      sweep()
      if (voice) {
        bump('voice_msgs')
        if (interrupted) bump('voice_interrupt_msgs')
        return
      }
      bump('player_msgs')
      const o = origin === 'app' ? 'app' : 'game'
      turns[o] += 1
      const entry = { at: now(), origin: o, turn: turns[o] }
      if (typeof busy === 'string' && BUSY_AT_LINE.includes(busy)) entry.busy = busy
      // 261216 (T701): who the line was for and its shape, closed enums
      // computed on the device (chat.js, lineShape.js). A Sei chat routed in
      // is sent to her alone ('direct').
      const addr = o === 'app' ? 'direct' : (ADDRESSED_KINDS.includes(addressed) ? addressed : null)
      if (addr) entry.addressed = addr
      if (o === 'game' && typeof otherHumans === 'boolean') entry.otherHumans = otherHumans
      if (LINE_SHAPE_VALUES.includes(shape)) entry.shape = shape
      if (entry.shape === 'question') bump('msgs_question')
      else if (entry.shape === 'short_ack') bump('msgs_short_ack')
      else if (entry.shape === 'yes_no') bump('msgs_yes_no')
      if (addr === 'no') bump('msgs_unaddressed')
      if (entry.otherHumans === true) bump('msgs_other_humans')
      // A line that wants an answer: not a bare ack, and for her (named, a
      // direct chat, or she is the only companion near and no other human is
      // online). Unknown addressing (other games) counts.
      entry.core = entry.shape !== 'short_ack' &&
        (addr === null || addr === 'named' || addr === 'direct' || (addr === 'only_companion' && entry.otherHumans !== true))
      if (entry.core) bump('msgs_core')
      pendingChats.push(entry)
    },
    /** 261112: she stopped her action (stop or unfollow) in answer to a cut-in line. Once per line. */
    noteInterruptStop() { bump('voice_interrupt_stops') },
    /**
     * The bot spoke (say() reached chat or the call). 261216: `sent: false`
     * = the say() was held back (a repeat of her last line, or the
     * idle-chatter floor): still a reply under the old rule, not the strict one.
     * 261227: `hold: true` = the line may wait to be typed. The reply counts
     * now, its reply_latency samples go out when the returned function is
     * called with the typing fields (once, when the line is shown).
     */
    noteReply({ sent = true, emit = 'response', hold = false } = {}) {
      const samples = []
      if (hold) holding = samples
      try { answer('say', now(), { sent: sent !== false, emit }) } finally { holding = null }
      if (!samples.length) return () => {}
      held.add(samples)
      return (typing = {}) => sendHeld(samples, typing)
    },
    /**
     * 261224 (T789): a say() block's input completed mid-stream (say_ready_ms
     * on the lines waiting now). The latest one counts: it is the line the
     * reply is about to carry. Clears an earlier call's skip reason.
     */
    noteSayReady() {
      const t = now()
      for (const p of pendingChats) { p.sayReadyAt = t; p.sayEarlySkip = undefined }
    },
    /**
     * 261227 (T820), from brain/owedLine.js: a call for the waiting line
     * failed, or the line was given up (OWED_ENDS). `older`: not the newest
     * line, which is the one that replaced it.
     */
    noteLineOwed({ failed = false, end, older = false } = {}) {
      const lines = older ? pendingChats.slice(0, -1) : pendingChats
      for (const p of lines) {
        if (failed) { p.failedTries = (p.failedTries ?? 0) + 1; p.owedEnd = undefined }
        if (OWED_ENDS.includes(end)) p.owedEnd = end
      }
    },
    /** 261224 (T789): that ready line was not sent early (SAY_EARLY_SKIPS). */
    noteSayEarlySkip(reason) {
      if (!SAY_EARLY_SKIPS.includes(reason)) return
      for (const p of pendingChats) p.sayEarlySkip = reason
    },
    /**
     * 261216 (T701): the orchestrator accepted a player task (setGoal
     * for_player). `at` = when the line that asked for it came in (the 60 s
     * window starts there), `linkedAt` = a world action for it that already
     * started since then. Returns an opaque number for the other task calls.
     */
    notePlayerTaskSet({ at, linkedAt } = {}) {
      const t = now()
      const setAt = Number.isFinite(at) && at <= t ? at : t
      sweepTasks(t)
      if (tasks.size >= MAX_OPEN_TASKS) return null
      const id = ++taskSeq
      const task = { setAt }
      if (lastWorkAt >= setAt) task.anyAt = lastWorkAt
      if (Number.isFinite(linkedAt) && linkedAt >= setAt) task.linkedAt = linkedAt
      tasks.set(id, task)
      bump('player_tasks_set')
      return id
    },
    /**
     * 261216: a world action started (orchestrator noteTaskStarted). It is a
     * world action for every open task; `linked` = the task ids it works
     * (its args name the task's things, or it goes to the player).
     */
    notePlayerTaskWork({ linked = [] } = {}) {
      const t = now()
      sweepTasks(t)
      lastWorkAt = t
      for (const task of tasks.values()) if (task.anyAt === undefined) task.anyAt = t
      if (Array.isArray(linked)) {
        for (const id of linked) {
          const task = tasks.get(id)
          if (task && task.linkedAt === undefined) task.linkedAt = t
        }
      }
    },
    /**
     * 261216: she set a goal of her own. Every open player task with no
     * action for it yet counts once as superseded.
     */
    notePlayerTaskOwnGoal() {
      for (const task of tasks.values()) {
        if (task.linkedAt === undefined && !task.superseded) {
          task.superseded = true
          bump('player_tasks_superseded')
        }
      }
    },
    /**
     * 261216: the task left her goal list. done = an action for it had
     * started; cancelled = never started and cleared in answer to a player
     * line; dropped = never started and cleared otherwise (her own call).
     */
    notePlayerTaskEnded(id, { onPlayerLine = false } = {}) {
      const task = tasks.get(id)
      if (!task) return
      checkTask(task, now())
      tasks.delete(id)
      if (task.linkedAt !== undefined) bump('player_tasks_done')
      else if (onPlayerLine) bump('player_tasks_cancelled')
      else bump('player_tasks_dropped')
    },
    /**
     * 261216: a place/craft/give result was checked against the bag
     * (adapter/minecraft/observers/resultCheck.js). Counts only.
     */
    noteResultCheck(kind, mismatch) {
      if (!RESULT_CHECK_KINDS.includes(kind)) return
      bump(`action_result_checked_${kind}`)
      if (mismatch === true) bump(`action_result_mismatch_${kind}`)
    },
    /**
     * The session is ending: lines still waiting (inside the unanswered
     * window) get reply_latency 'aborted'. The counters and the pending list
     * are left alone (the final action-stats snapshot still reads them).
     * An answer still waiting to be typed is sent as replied, without the
     * typing fields.
     */
    abandonPending() {
      for (const samples of [...held]) sendHeld(samples, {})
      const t = now()
      sweep(t)
      for (const p of pendingChats) report(p, 'aborted', t)
    },
    /** @param {((s: ReplyLatencySample) => void) | null} fn */
    setLatencySink(fn) { latencySink = typeof fn === 'function' ? fn : null },
    setMeta(patch) {
      if (patch && typeof patch === 'object') { meta = { ...meta, ...patch }; dirty = true }
    },
    /** 261231 (T891): session facts about a model on the player's computer; undefined ones are skipped. */
    noteOllama(patch) {
      for (const [k, v] of Object.entries(patch ?? {})) if (v !== undefined) ollama[k] = v
      dirty = true
    },
    /** 261231 (T891): one of OLLAMA_COUNTS happened. */
    bumpOllama(key) {
      if (!OLLAMA_COUNTS.includes(key)) return
      ollama[key] = (ollama[key] ?? 0) + 1
      dirty = true
    },
    /** Late-bound meta (model/provider can change mid-session on a backend switch). */
    setMetaProvider(fn) { metaProvider = typeof fn === 'function' ? fn : null },
    isDirty() { sweep(); return dirty },
    /** Plain JSON snapshot; clears the dirty flag. */
    snapshot() {
      const t = now()
      sweep(t)
      let provided = {}
      try { provided = metaProvider?.() ?? {} } catch {}
      dirty = false
      const acts = {}
      for (const [k, v] of actions) acts[k] = { n: v.n, ok: v.ok, fail: v.fail, ms: v.ms, reasons: { ...v.reasons } }
      return {
        v: 1,
        session_ms: Math.max(0, t - startedAt),
        meta: { ...meta, ...provided, ...(dropKickCode ? { drop_kick_code: dropKickCode } : {}) },
        actions: acts,
        counters: {
          ...counters,
          pending_chats: pendingChats.length,
          // 261216: lines still inside the window with no strict reply, and
          // the player's tasks still on her list (the final snapshot's value
          // is the one at the end of the session).
          pending_strict: pendingChats.length + strictWait.length,
          player_tasks_open_at_end: tasks.size,
        },
        llm_errors: { ...llmErrors },
        ...(Object.keys(ollama).length ? { ollama: { ...ollama } } : {}),
        ...(refusalCategory ? { refusal_category: refusalCategory } : {}),
      }
    },
    /** Test seam. */
    _reset: reset,
  }
}

/** The one instance for this bot process (= this summon). */
export const sessionActionStats = createActionStats()

/**
 * Provider kind for analytics: cloud proxy, the user's own key, local Ollama,
 * or the player's ChatGPT plan (261017, issue #46; not BYOK: no key, no Sei
 * credits).
 */
export function llmMetaFromConfig(config) {
  const provider = config?.llm?.provider ?? 'anthropic'
  const cloud = provider === 'anthropic' && !!config?.anthropic?.cloudMode
  const model = provider === 'anthropic'
    ? config?.anthropic?.model
    : config?.llm?.providers?.[provider]?.model
  return {
    provider_kind: cloud ? 'cloud' : provider === 'ollama' ? 'ollama' : provider === 'chatgpt' ? 'chatgpt' : 'byok',
    llm_provider: String(provider),
    model_id: typeof model === 'string' ? model : null,
  }
}
