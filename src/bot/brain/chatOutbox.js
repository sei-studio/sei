// Her lines on their way to the in-game chat, strictly in the order she said
// them. One line is one or more messages (splitChatMessages), sent a little
// apart so they read as separate texts.
//
// Before 261227 each message had a timer of its own: a short line overtook a
// long one that was still being "typed", and nothing could hurry a line up
// once it was waiting. Now there is one queue and one timer.

/** Between two messages of hers. */
export const MESSAGE_GAP_MS = 550
/** How often a line in its typing wait looks whether things got busy. */
export const BUSY_CHECK_MS = 250

/**
 * @param {object} a
 * @param {(text: string) => void} a.send
 * @param {() => boolean} [a.isBusy]  asked while a line waits; true = let it go
 */
export function createChatOutbox({ send, isBusy = () => false }) {
  /** @type {Array<{ text: string, due: number, held: boolean, onDue: ((at: number) => void)|null }>} */
  let queue = []
  let timer = null
  let lastSentAt = 0
  let lastDue = 0
  // The last message shown after a typing wait. A line right behind it keeps
  // the normal distance. With the wait switched off nothing is ever held up.
  let lastHeldAt = 0

  function setDue(m, due) {
    m.due = due
    lastDue = due
    try { m.onDue?.(due) } catch {}
  }

  function pump() {
    clearTimeout(timer)
    timer = null
    while (queue.length && queue[0].due <= Date.now()) {
      const m = queue.shift()
      lastSentAt = Date.now()
      if (m.held) lastHeldAt = lastSentAt
      try { send(m.text) } catch {}
    }
    if (!queue.length) return
    const wait = queue[0].due - Date.now()
    timer = setTimeout(() => {
      timer = null
      let busy = true
      try { busy = isBusy() } catch {}
      if (busy) release()
      else pump()
    }, Math.min(wait, BUSY_CHECK_MS))
  }

  /**
   * Queue one line. It never goes ahead of an older one.
   * @param {Array<{ text: string, onDue?: (at: number) => void }>} messages
   *   onDue: told when the message will be shown, and again if that changes.
   * @param {number} [leadMs]  typing wait before the first message
   */
  function push(messages, leadMs = 0) {
    let due = Math.max(Date.now() + Math.max(0, leadMs), lastHeldAt + MESSAGE_GAP_MS)
    if (queue.length) due = Math.max(due, queue[queue.length - 1].due + MESSAGE_GAP_MS)
    for (const { text, onDue = null } of messages) {
      const m = { text, due, held: leadMs > 0, onDue }
      queue.push(m)
      setDue(m, due)
      due += MESSAGE_GAP_MS
    }
    pump()
  }

  /** Skip the typing wait of everything queued: the first message now, the
   *  rest at the normal distance. Never makes one later than it was. */
  function release() {
    let next = Math.max(Date.now(), lastSentAt + MESSAGE_GAP_MS)
    for (const m of queue) {
      if (next < m.due) setDue(m, next)
      next = m.due + MESSAGE_GAP_MS
    }
    pump()
  }

  return {
    push,
    release,
    /** When the last message so far is (or was) shown; 0 before the first. */
    deadline: () => lastDue,
    get size() { return queue.length },
  }
}
