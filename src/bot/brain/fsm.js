/**
 * Brain-side priority queue + idle timer (game-agnostic FSM core).
 *
 * Priority constants (D-08):
 *   P0   = safety (attacked, critical health)
 *   P1   = chat received
 *   P2   = movement/action completion
 *   P2.1 = action_complete (260513-wkd) — fired by the orchestrator when an
 *          in_flight long-running action (gather/dig/build/attack/goTo)
 *          settles. Distinct numeric tier above P2_MOVEMENT so a same-batch
 *          P2_MOVEMENT enqueue runs FIRST (e.g. a P2 movement event arrives
 *          alongside an action_complete: movement gets dequeued first by
 *          priority asc). Below P2_5_LOOP_END so action_complete cannot
 *          preempt a loop-end tick that was already in flight. Same-tier
 *          FIFO is no longer required for action_complete ordering — the
 *          numeric separation makes it explicit.
 *   P2.5 = end-of-loop tick (260505-iqo) — fires after every real-activity
 *          loop terminal, prompting the model to decide a follow-up sub-goal
 *          rather than wait for the 60s idle fallback. Above P3 so it
 *          preempts a queued idle; below P2 so chat preempts it.
 *   P3   = idle fallback (60s)
 *
 * The priority queue is the brain's view of the FSM. Adapter-side wires
 * (see src/adapter/<game>/fsmWires.js — the minecraft impl is the
 * reference) translate game-specific events into AdapterHandlers calls,
 * which brain.start() then routes through this queue's enqueue() with
 * the correct priority.
 */

import { dateEvent } from './causedAt.js'

export const Priority = Object.freeze({
  P0_SAFETY: 0,
  P1_CHAT: 1,
  P2_MOVEMENT: 2,
  // 260513-wkd: action_complete sits between P2_MOVEMENT and P2_5_LOOP_END.
  // Routed via index.js reenqueue switch (event: 'sei:action_complete').
  P2_ACTION_COMPLETE: 2.1,
  // 260516-0yw: action_tick fires every 10s while a long-runner is in_flight
  // so the model can comment or abort. LOCKED at 2.3 (NOT 2.4, NOT 2.5).
  // Sits strictly between P2_ACTION_COMPLETE (2.1) and P2_5_LOOP_END (2.5):
  //   - same-batch action_complete (2.1) drains BEFORE a queued action_tick
  //     (so a tick is naturally suppressed when the action just settled).
  //   - a queued loop_end (2.5) terminal still wins over a queued tick.
  //   - P1 chat (1) and P0 attack (0) preempt by construction.
  // NOTE: CONTEXT.md prose says "P2.5" for the tick, but that slot is already
  // P2_5_LOOP_END. The CONTEXT wording is a known bug; 2.3 is the locked value.
  P2_ACTION_TICK: 2.3,
  P2_5_LOOP_END: 2.5,
  P3_IDLE: 3,
})

// 260730 idle backoff (see idleDelay). The cap is a full minute of quiet, which
// is the reactive tier's base cadence — the slowest the FSM has ever polled a
// live session, so nothing downstream is being asked to tolerate a new gap.
export const IDLE_BACKOFF_CAP_MS = 60_000
export const IDLE_BACKOFF_MAX_DOUBLINGS = 6

/**
 * Priority tier for a 'sei:attacked' event, keyed on attackerKind.
 *
 * A reflex-tagged event (attackerKind === 'reflex') is a PROACTIVE threat
 * warning: the bot was NOT hit — reflex.js already ran the evasion in its tick,
 * and the wire re-frames it as an offer to attack()/explore(). It is therefore
 * conversation-tier (P1_CHAT), NOT safety-tier: enqueuing it at P0_SAFETY would
 * let a creeper wandering into flee range preempt (and abort) a player-chat
 * reply the player is waiting on — a heads-up outranking real conversation, the
 * opposite of the intent. A REAL attack (attackerKind player/mob) keeps
 * P0_SAFETY. The event NAME stays 'sei:attacked' either way so downstream
 * dispatch + attack/reflex prompt framing (which keys on attackerKind) is
 * unchanged.
 *
 * 260730: attackerKind 'defend' (the OWNER is being hit — combat.js) rides the
 * same conversation tier for the same reason. The bot is not in danger, and
 * the physical response (auto-engage) already ran without asking the model, so
 * the turn is narration plus an optional escalation, never a panic.
 *
 * @param {{ attackerKind?: string }} [data]
 * @returns {number}
 */
export function attackedPriority(data) {
  const kind = data?.attackerKind
  return (kind === 'reflex' || kind === 'defend') ? Priority.P1_CHAT : Priority.P0_SAFETY
}

/**
 * @typedef {{ priority: number, event: string, data: any }} QueuedEvent
 */

/**
 * Create a priority queue with a single-flight dispatcher and an idle timer.
 *
 * @param {Object} opts
 * @param {(event:string, data:any, signal:AbortSignal) => Promise<void>|void} opts.onDispatch
 *   Called for every dequeued event. Awaited; abort signal fires when a
 *   higher-priority event preempts.
 * @param {(event:string, data:any) => boolean} [opts.onPreempt]
 *   Synchronous hook called at ENQUEUE time for high-priority external events
 *   (player chat / attack) so the dispatcher can abort an in-flight LLM call
 *   that is currently parking the single dispatch thread. Without this, a chat
 *   that arrives while a mid-loop LLM call (e.g. an action_tick) is awaiting
 *   sits in the queue until that call returns — a slow call (30s+) reads as the
 *   bot ignoring the player. Returns true if the orchestrator fully CLAIMED the
 *   event (folded it into the running loop); then enqueue() skips queuing to
 *   avoid double-handling.
 * @param {number|(() => number)} [opts.idleFallbackMs=60000]  Idle timer fires
 *   after this many ms of inactivity, enqueueing a P3 'sei:idle' event. Pass a
 *   function to sample a fresh delay on every re-arm (variable idle cadence,
 *   e.g. the chess adapter's 25-90s draw with a silent-streak backoff).
 * @param {{warn?:Function,info?:Function,error?:Function,debug?:Function}} [opts.logger]
 * @returns {{ enqueue: Function, resetIdleTimer: Function, dispose: Function }}
 */
export function createPriorityQueue({ onDispatch, onPreempt = null, idleFallbackMs = 60_000, logger = console } = {}) {
  if (typeof onDispatch !== 'function') {
    throw new Error('createPriorityQueue: onDispatch required')
  }

  /** @type {QueuedEvent[]} */
  const queue = []
  /** Currently executing action token */
  let currentAction = null  // { controller: AbortController, priority: number }
  let processing = false
  let idleTimer = null
  let disposed = false
  // 260725 (game pause): while non-null, only events the predicate approves may
  // dispatch — everything else stays QUEUED (not dropped) so a player message
  // sent during a pause is answered on resume. The idle timer is disarmed for
  // the duration (no fresh idle ticks pile up behind the hold). See setHold().
  let holdPredicate = null
  // 260617: wall-clock of the last NON-idle activity (real chat / attack /
  // action progress / loop end). Used to stamp idle ticks with the TRUE quiet
  // duration so the prompt can stop claiming "about a minute has passed" (it now
  // varies with the per-tier cadence) and so consecutive silent ticks accumulate
  // real elapsed time. An idle tick does NOT count as activity — that's what
  // lets the quiet window grow across back-to-back idles.
  let lastActivityAt = Date.now()
  // 260730: how many idle ticks have fired since the last genuine event. The
  // delay doubles per consecutive tick (capped, see idleDelay) so a quiet world
  // stops being polled at the base cadence forever.
  let idleStreak = 0

  /**
   * Idle delay for the NEXT tick: base cadence, doubled once per consecutive
   * idle tick since the last real event, capped at IDLE_BACKOFF_CAP_MS.
   *
   * The base cadence is per proactiveness tier and the agentic tier's is 5s
   * (IDLE_CADENCE_MS in brain/prompts.js) so a self-directed character resumes
   * its goal almost immediately after finishing a step. That is the right
   * number for RESUMING WORK and the wrong one for an empty world: with
   * nothing to resume it re-asked Haiku every 5s for the whole session, and
   * since an idle turn is nudged to speak, the player heard a new line every
   * ~10s (260730 voice-call log). Backing off restores the fast first tick —
   * the one that matters for resuming — and lets the rest decay.
   *
   * The cap never SHORTENS a slower tier: reactive (60s) and passive (10min)
   * come back unchanged, because their base already clears the cap.
   */
  function idleDelay() {
    const base = typeof idleFallbackMs === 'function' ? idleFallbackMs() : idleFallbackMs
    const grown = base * Math.pow(2, Math.min(idleStreak, IDLE_BACKOFF_MAX_DOUBLINGS))
    return Math.min(grown, Math.max(base, IDLE_BACKOFF_CAP_MS))
  }

  function resetIdleTimer() {
    clearTimeout(idleTimer)
    if (disposed || holdPredicate) return
    idleTimer = setTimeout(() => {
      // 260921: a dispatch in flight means the companion is mid-turn, which is
      // the opposite of idle. The timer used to count from the last event's
      // ARRIVAL, so at the agentic 5s cadence it fired while the reply to that
      // very event was still generating; the tick queued behind the turn and
      // dispatched the instant it ended. Measured on a Stardew session: an idle
      // turn opened 3 ms after a reply's loop closed, before the reply's paced
      // chat line had even been sent, saw the player's question as unanswered,
      // and answered it a second time with a different answer. Skip the tick;
      // processNext re-arms the timer when the dispatch finishes, so quiet is
      // measured from the END of the companion's own turn.
      if (currentAction) return
      idleStreak += 1
      enqueue(Priority.P3_IDLE, 'sei:idle', { quietMs: Date.now() - lastActivityAt })
    }, idleDelay())
  }

  function enqueue(priority, event, data) {
    if (disposed) return
    dateEvent(data)
    // Any genuine event (everything except a self-fired idle tick) marks "the
    // world did something just now" and resets the quiet clock above — and the
    // idle backoff with it, so the next lull starts fast again.
    if (event !== 'sei:idle') {
      lastActivityAt = Date.now()
      idleStreak = 0
    }
    // Dedupe idempotent ticks. sei:loop_end and sei:idle are "settle" prompts
    // — only the next one matters. Without this guard, multiple back-to-back
    // higher-priority loops (joined → chat → ...) each leave a loop_end in
    // the queue and the bot drains them sequentially, emitting a redundant
    // "settle" say() per drain. The cross-loop suppression at index.js:114
    // only blocks ADDING loop_ends from a loop_end-triggered loop's terminal,
    // not accumulation in the queue itself.
    if ((event === 'sei:loop_end' || event === 'sei:idle') &&
        queue.some(q => q.event === event)) {
      return
    }
    // Player chat preempts in-flight non-P0 work. Without this, a chat-driven
    // dispatch (already P1) cannot be aborted by a fresh player chat (also P1)
    // — they queue equally and the in-flight movement keeps running until it
    // finishes, ignoring the new instruction. Promoting player chat to P0
    // *only when there is a non-P0 action in flight* makes processNext fire
    // the abort path so action handlers see signal.aborted and bail with
    // 'aborted', clearing inflight for the new chat dispatch.
    if (
      event === 'sei:chat_received' &&
      data?.playerSpoke === true &&
      currentAction &&
      currentAction.priority > Priority.P0_SAFETY
    ) {
      priority = Priority.P0_SAFETY
    }
    // Unblock the dispatch thread synchronously. If a mid-loop LLM call is
    // parked inside onDispatch (e.g. an action_tick awaiting Haiku), promoting
    // this chat to P0 above is not enough — processNext is suspended and won't
    // run the abort path until that call returns. Give the orchestrator a
    // chance to abort the in-flight LLM call right now. If it CLAIMS the event
    // (folds the player message into the running loop), skip enqueuing so the
    // later dispatch doesn't double-handle it (and doesn't cancel the action).
    if (
      onPreempt &&
      ((event === 'sei:chat_received' && data?.playerSpoke === true) ||
        // A reflex-tagged 'sei:attacked' is a PROACTIVE warning routed at
        // conversation tier (see attackedPriority). It must NOT enter this
        // fast-path: the path exists to abort an in-flight LLM call that is
        // parking the dispatch thread, which — for a player-chat turn that is
        // being answered — is exactly the preemption we must not do for a mere
        // heads-up. Only a REAL attack keeps the immediate-abort fast-path.
        // 'defend' (the owner is being hit) is a heads-up too — the auto-engage
        // already happened in combat.js, so nothing is waiting on this call.
        (event === 'sei:attacked' &&
          data?.attackerKind !== 'reflex' && data?.attackerKind !== 'defend'))
    ) {
      let claimed = false
      try { claimed = !!onPreempt(event, data) } catch (err) {
        logger.warn?.(`[sei/fsm] onPreempt threw: ${err && err.message}`)
      }
      if (claimed) return
    }
    queue.push({ priority, event, data })
    // Sort by priority ascending (lower number = higher priority)
    queue.sort((a, b) => a.priority - b.priority)
    // 260505-iqo: any event ingestion postpones the idle fallback so the 60s
    // timer counts from the latest activity, not from the last processNext
    // dequeue. Safe to call repeatedly (clearTimeout + setTimeout).
    resetIdleTimer()
    scheduleProcess()
  }

  function scheduleProcess() {
    if (!processing) {
      processing = true
      setImmediate(processNext)
    }
  }

  async function processNext() {
    // Hold gate (260725): dispatch only predicate-approved events while held.
    // Scan past blocked items instead of head-only — a held P0 (e.g. an attack
    // that landed on the frozen bot) must not shadow an allowed P1 voice line
    // sitting behind it.
    let item
    if (holdPredicate) {
      let idx = -1
      for (let i = 0; i < queue.length; i++) {
        let ok = false
        try { ok = holdPredicate(queue[i].event, queue[i].data) === true } catch {}
        if (ok) { idx = i; break }
      }
      if (idx === -1) {
        processing = false
        return
      }
      item = queue.splice(idx, 1)[0]
    } else {
      item = queue.shift()
    }
    if (!item) {
      processing = false
      return
    }

    // Cancel current action if incoming has higher priority (lower number)
    if (currentAction && item.priority < currentAction.priority) {
      currentAction.controller.abort()
      currentAction = null
    }

    // Skip lower-priority events while a higher-priority action runs
    if (currentAction && item.priority > currentAction.priority) {
      // Re-queue and KEEP processing=true so the
      // in-flight action's trailing drain (`if (queue.length > 0)
      // setImmediate(processNext)` below) re-schedules processNext after
      // the holder completes. Previously this set `processing = false`
      // and the queue stalled until the next external enqueue arrived,
      // because enqueue() / scheduleProcess() rely on `processing` to
      // gate work. The re-queue branch is reachable under any future
      // scheduling change that lets processNext run concurrently with
      // an in-flight action (e.g. a re-entrant dispatch path); leaving
      // it correct now closes the latent stall.
      queue.unshift(item)
      return
    }

    const controller = new AbortController()
    currentAction = { controller, priority: item.priority }

    try {
      await onDispatch(item.event, item.data, controller.signal)
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        logger.error?.(`[sei/fsm] Error handling ${item.event}: ${err.message}`)
      }
    } finally {
      if (currentAction?.controller === controller) {
        currentAction = null
      }
    }

    // 260921: quiet starts when the turn ENDS (see resetIdleTimer). Re-arming
    // here also covers the tick that was skipped because this dispatch was
    // still running when the timer fired.
    resetIdleTimer()

    if (queue.length > 0) {
      setImmediate(processNext)
    } else {
      processing = false
    }
  }

  /**
   * 260725 (game pause): install or clear the dispatch hold.
   *
   * `predicate` — `(event, data) => boolean`; true = that queued event may
   * still dispatch while the hold is on (the pause path allows live voice-call
   * lines only). `null` clears the hold.
   *
   * Engaging: aborts the in-flight dispatch (a parked LLM call unwinds via
   * its abort signal), disarms the idle timer, and PURGES queued settle ticks
   * (`sei:idle` / `sei:loop_end`) — they are stale by resume time, and the
   * enqueue-time dedupe would otherwise swallow the explicit resume tick.
   * Real events (player chat, attacks) stay queued for after the release.
   * Releasing: re-arms the idle timer and kicks the dispatcher.
   *
   * 261213 `abort: false` (the DST world-pause hold): the dispatch already
   * running is left alone. The game is frozen, so its commands simply wait
   * for the world to tick again; only NEW dispatches are held.
   */
  function setHold(predicate, { abort = true } = {}) {
    holdPredicate = typeof predicate === 'function' ? predicate : null
    if (holdPredicate) {
      clearTimeout(idleTimer)
      idleTimer = null
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].event === 'sei:idle' || queue[i].event === 'sei:loop_end') queue.splice(i, 1)
      }
      if (abort && currentAction) {
        try { currentAction.controller.abort() } catch {}
        currentAction = null
      }
      scheduleProcess() // re-evaluate: an allowed event may already be queued
    } else {
      resetIdleTimer()
      scheduleProcess()
    }
  }

  function dispose() {
    disposed = true
    clearTimeout(idleTimer)
    idleTimer = null
    if (currentAction) {
      try { currentAction.controller.abort() } catch {}
      currentAction = null
    }
    queue.length = 0
  }

  // Start idle timer at construction so the bot picks up an idle dispatch
  // even if no events arrive immediately after start.
  resetIdleTimer()

  return { enqueue, resetIdleTimer, setHold, dispose }
}
