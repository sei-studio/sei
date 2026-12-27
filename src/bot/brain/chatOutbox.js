// Her lines on their way to the in-game chat, in the order she said them. One
// line is one or more messages (splitChatMessages), sent a little apart so
// they read as separate texts.
//
// Before 261227 each message had a timer of its own: a short line overtook a
// long one that was still being "typed", and nothing could hurry a line up
// once it was waiting. Now there is one queue and one timer.
//
// Two exceptions to the order, both decided by the caller, never by wording:
// an `urgent` line (a turn about a hit or a death) goes ahead of what is still
// unsent, and with realistic typing off every line is `independent`: each
// message keeps its own time, exactly as before.
//
// Waits run on a monotonic clock. The wall clock can jump (after sleep, or set
// by hand), and a jump back would mute her for its length. Only what is
// recorded for others (onDue, deadline) is wall time.

/** Between two messages of hers. */
export const MESSAGE_GAP_MS = 550
/** How often a line in its typing wait looks whether things got busy. */
export const BUSY_CHECK_MS = 250

/**
 * @typedef {{ waitMs: number, released: string|null }} Shown
 *   waitMs: from push to the send. released: the reason, if it went out before
 *   its time.
 *
 * @param {object} a
 * @param {(text: string) => void} a.send
 * @param {() => string|null} [a.isBusy]  asked while a line waits; a reason = let it go
 * @param {() => number} [a.now]  monotonic ms
 */
export function createChatOutbox({ send, isBusy = () => null, now = () => performance.now() }) {
  /**
   * @type {Array<{ text: string, due: number, held: boolean, urgent: boolean, released: string|null,
   *   onDue: ((wallAt: number) => void)|null, onShown: ((s: Shown) => void)|null, pushedAt: number }>}
   */
  let queue = []
  let timer = null
  let lastSentAt = -Infinity
  // The last message shown after a typing wait. A line right behind it keeps
  // the normal distance. With the wait switched off nothing is ever held up.
  let lastHeldAt = -Infinity

  const toWall = (at) => Math.round(Date.now() + (at - now()))

  function setDue(m, due) {
    m.due = due
    try { m.onDue?.(toWall(due)) } catch {}
  }

  function pump() {
    clearTimeout(timer)
    timer = null
    while (queue.length && queue[0].due <= now()) {
      const m = queue.shift()
      lastSentAt = now()
      if (m.held) lastHeldAt = lastSentAt
      // The wall clock may have moved since this was planned.
      setDue(m, lastSentAt)
      try { send(m.text) } catch {}
      try { m.onShown?.({ waitMs: Math.round(lastSentAt - m.pushedAt), released: m.released }) } catch {}
    }
    if (!queue.length) return
    const wait = Math.max(0, Math.ceil(queue[0].due - now()))
    timer = setTimeout(() => {
      timer = null
      let busy = 'unknown'
      try { busy = isBusy() } catch {}
      if (busy) release(busy)
      else pump()
    }, queue[0].held ? Math.min(wait, BUSY_CHECK_MS) : wait)
  }

  /**
   * Queue one line.
   * @param {Array<{ text: string, onDue?: (wallAt: number) => void }>} messages
   *   onDue: told when the message will be shown, and again if that changes.
   * @param {number} [leadMs]  typing wait before the first message
   * @param {object} [o]
   * @param {boolean} [o.urgent]  ahead of whatever is unsent, except the rest
   *   of an earlier urgent line; what it passes follows right behind it
   * @param {boolean} [o.independent]  every message at its own time, whatever
   *   else is queued
   * @param {(s: Shown) => void} [o.onShown]  once, when the first message is sent
   */
  function push(messages, leadMs = 0, { urgent = false, independent = false, onShown = null } = {}) {
    if (!messages.length) {
      try { onShown?.({ waitMs: 0, released: null }) } catch {}
      return
    }
    const t = now()
    let due = t + Math.max(0, leadMs)
    let at = queue.length
    if (urgent && !independent) {
      const later = queue.findIndex((m) => !m.urgent && m.due > due)
      at = Math.max(later < 0 ? queue.length : later, queue.findLastIndex((m) => m.urgent) + 1)
    } else if (!independent) {
      due = Math.max(due, lastHeldAt + MESSAGE_GAP_MS)
    }
    if (at > 0 && !independent) due = Math.max(due, queue[at - 1].due + MESSAGE_GAP_MS)
    messages.forEach(({ text, onDue = null }, i) => {
      const m = { text, due, held: leadMs > 0, urgent, released: null, onDue, onShown: i === 0 ? onShown : null, pushedAt: t }
      if (independent) {
        const next = queue.findIndex((q) => q.due > due)
        at = next < 0 ? queue.length : next
      }
      queue.splice(at, 0, m)
      at += 1
      setDue(m, due)
      due += MESSAGE_GAP_MS
    })
    // What an urgent line passed keeps its distance behind it.
    if (!independent) {
      for (const m of queue.slice(at)) {
        if (m.due < due) setDue(m, due)
        due = m.due + MESSAGE_GAP_MS
      }
    }
    pump()
  }

  /** Skip the typing wait of everything queued: the first message now, the
   *  rest at the normal distance. Never makes one later than it was. */
  function release(reason = 'unknown') {
    let next = Math.max(now(), lastSentAt + MESSAGE_GAP_MS)
    for (const m of queue) {
      if (next < m.due) {
        m.released ??= reason
        setDue(m, next)
      }
      next = m.due + MESSAGE_GAP_MS
    }
    pump()
  }

  return {
    push,
    release,
    /** Wall time at which the last message is (or was) shown; 0 before the first. */
    deadline: () => {
      const last = queue.length ? queue[queue.length - 1].due : lastSentAt
      return Number.isFinite(last) ? toWall(last) : 0
    },
    get size() { return queue.length },
  }
}
