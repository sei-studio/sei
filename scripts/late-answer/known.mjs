// T820: the late-answer cells that fail on dev today, by cause, each with the
// codes it fails with (the codes are explained in world.mjs, measure()).
// `both` fails the same with realistic typing on and off; `on` and `off` list
// one of the two. When a fix lands, the cells it fixes turn red: delete them
// here. Do not add a cell to make a red one green without a cause for it.
//
// `fault` is one of FAULTS in table.mjs. They have different causes and need
// different fixes.

export const KNOWN = [
  {
    cause: 'typing', fault: 'typing',
    reason: 'The line is ready in time, and true when written, then waits about 4 s (2 to 7) for realistic typing. Nothing looks at it again before it is sent (emitChatMessages). Passes with typing off.',
    on: {
      'text gather first question 8s': 'late',
      'text gather mid question 8s': 'late',
      'text gather last question 3s': 'late',
      'text gather after question 8s': 'late',
      'text goTo first question 8s': 'late',
      'text goTo mid question 8s': 'late',
      'text goTo last question 3s': 'late',
      'text goTo after question 8s': 'late',
      'text follow first question 8s': 'late',
      'text follow mid question 8s': 'late',
      'text craft first question 1s': 'stale',
      'text craft after question 8s': 'late',
      'text give first question 1s': 'stale',
      'text give first question 3s': 'stale',
      'text give after question 8s': 'late',
      'text fight first question 8s': 'late',
      'text fight mid question 8s': 'after,late',
      'text fight after question 8s': 'late',
      'text build first question 8s': 'late',
      'text build mid question 8s': 'late',
      'text build after question 8s': 'late',
      'text craft first order 1s': 'staleAck',
      'text craft first stop 1s': 'staleAck',
      'text give first order 1s': 'staleAck',
      'text give first stop 1s': 'staleAck',
      'text gather inflight question 8s': 'late',
      'text gather mid question+question 8s': 'late',
      'text gather mid order+question 8s': 'late',
      'text gather mid question+stop 1s': 'stale',
      'text craft first question+question 1s': 'stale',
      'text none firstTurn question 8s': 'late',
      'text none idle question 8s': 'late',
      'text craft first question 1s error': 'stale',
      'text give first question 1s error': 'stale',
      'text search mid question 1s': 'late',
      'text search mid stop 1s': 'late',
      'text gather mid 5xquestion 3s': 'late',
    },
  },
  {
    cause: 'timeoutOnce', fault: 'slow',
    reason: 'A timed-out call costs its full 12 s before the one retry. The retry sends the old prompt again, so with a job that ended in between the answer is also out of date, and it is not held back.',
    both: {
      'text gather mid question 1s timeout': 'late',
      'text follow mid question 1s timeout': 'late',
      'text craft first question 1s timeout': 'late,stale',
      'text give first question 1s timeout': 'late,stale',
      'text fight mid question 1s timeout': 'after,late,stale',
      'text build mid question 1s timeout': 'late',
      'text gather mid order 1s timeout': 'late',
      'text none firstTurn question 1s timeout': 'late',
      'voice gather mid question 1s timeout': 'late',
    },
    on: {
      'text goTo mid question 1s timeout': 'after,late,stale',
    },
    off: {
      'text goTo mid question 1s timeout': 'late',
    },
  },
  {
    cause: 'heldTwice', fault: 'slow',
    reason: 'The action ended while she wrote, so the answer is dropped and written again: the wait is two model calls.',
    both: {
      'text craft first question 8s': 'late',
      'text craft last question 8s': 'late',
      'text give first question 8s': 'late',
      'text give last question 8s': 'late',
      'text fight last question 8s': 'late',
      'text build last question 8s': 'late',
      'voice gather last question 3s': 'late',
      'voice gather last question 8s': 'late',
    },
    on: {
      'text gather last question 8s': 'late20',
      'text goTo last question 8s': 'late20',
    },
    off: {
      'text gather last question 8s': 'late',
      'text goTo last question 8s': 'late',
    },
  },
  {
    cause: 'restart', fault: 'slow',
    reason: 'Every new line or hit throws the running call away and starts it from zero.',
    both: {
      'text gather mid question 8s hit': 'late',
      'text gather mid 5xquestion 8s': 'late',
    },
  },
  {
    cause: 'search', fault: 'slow',
    reason: 'A line during a web search waits for the search to end, then for one more call that is not shown the line, then for its own.',
    both: {
      'text search mid question 3s': 'late',
      'text search mid question 8s': 'late20',
    },
  },
  {
    cause: 'stop', fault: 'slow',
    reason: '"stop" waits for a whole model call before anything stops; a 3 s model cannot make the 3 s limit.',
    both: {
      'text gather mid stop 3s': 'lateStop',
      'text goTo mid stop 3s': 'lateStop',
      'text follow mid stop 3s': 'lateStop',
      'text give first stop 3s': 'lateStop',
      'text fight mid stop 3s': 'lateStop',
      'text build mid stop 3s': 'lateStop',
      'text gather mid stop 8s': 'lateStop',
      'text gather inflight stop 3s': 'lateStop',
      'text gather inflight stop 8s': 'lateStop',
      'text gather mid question+stop 3s': 'lateStop',
      'voice gather mid stop 3s': 'lateStop',
    },
    on: {
      'text gather mid question+stop 8s': 'late,lateStop',
    },
    off: {
      'text gather mid question+stop 8s': 'lateStop',
    },
  },
  {
    cause: 'heldStale', fault: 'slow',
    reason: 'The turn after a held line calls only end_loop, or its call fails: the held line is said after all, and it describes the action that just ended.',
    both: {
      'text gather last question 1s then-endLoop': 'stale',
      'text gather last question 1s then-fails': 'stale',
    },
  },
  {
    cause: 'voiceSlow', fault: 'slow',
    reason: 'Voice has no typing wait; the model call alone is over the 6 s limit.',
    both: {
      'voice gather first question 8s': 'late',
      'voice gather mid question 8s': 'late',
      'voice gather after question 8s': 'late',
      'voice gather inflight question 8s': 'late',
    },
  },
  {
    cause: 'overBudget', fault: 'failedCall',
    reason: 'A model slower than the 12 s call limit: cut off twice, then the line is dropped.',
    both: {
      'text gather mid question 13s': 'silent',
      'text goTo mid question 13s': 'silent',
      'text follow mid question 13s': 'silent',
      'text craft first question 13s': 'silent',
      'text give first question 13s': 'silent',
      'text fight mid question 13s': 'silent',
      'text build mid question 13s': 'silent',
      'text none firstTurn question 13s': 'silent',
      'text none idle question 13s': 'silent',
      'voice gather mid question 13s': 'silent',
    },
  },
  {
    cause: 'failed', fault: 'failedCall',
    reason: 'The call that should answer fails for good (two timeouts, a 503, the local call limit). Nothing remembers that the line is still open. A later check-in or idle turn may notice it in the chat history.',
    both: {
      'text gather mid question 1s timeoutTwice': 'byChance',
      'text gather inflight question 1s timeoutTwice': 'byChance',
      'text none idle question 1s timeoutTwice': 'byChance',
      'text gather mid question 1s 503': 'byChance',
      'text gather inflight question 1s 503': 'byChance',
      'text none idle question 1s 503': 'byChance',
      'text gather mid order 1s timeoutTwice': 'byChance',
      'text gather mid stop 1s timeoutTwice': 'byChance,lateStop',
      'text gather mid question 1s callLimit': 'byChance',
    },
  },
  {
    cause: 'hitOnly', fault: 'failedCall',
    reason: 'A hit cuts the answering call. The next turn asks for a line about the hit; the question is only in the chat history.',
    both: {
      'text gather mid question 1s hit-talks-of-it': 'byChance',
      'text gather mid question 3s hit-talks-of-it': 'byChance',
      'text none idle question 3s hit-talks-of-it': 'byChance',
    },
  },
  {
    cause: 'endLoop', fault: 'noWords',
    reason: 'Her first turn calls end_loop and says nothing. The unanswered-line nudge skips a turn with end_loop, so the line waits for whatever comes next: the action finishing, a check-in or an idle turn.',
    both: {
      'text gather mid question 1s no-words: end_loop (60s job)': 'byChance',
      'text none idle question 1s no-words: end_loop': 'byChance',
    },
    on: {
      'text gather mid question 1s no-words: end_loop (25s job)': 'after,late20',
      'text gather mid question 3s no-words: end_loop (25s job)': 'after,late20',
    },
    off: {
      'text gather mid question 1s no-words: end_loop (25s job)': 'after,late',
      'text gather mid question 3s no-words: end_loop (25s job)': 'after,late',
    },
  },
  {
    cause: 'silentTwice', fault: 'noWords',
    reason: 'Two turns in a row without words. The nudge runs once per line, so after the second the line waits for whatever comes next.',
    both: {
      'text gather mid question 1s no-words-x2: new action (60s job)': 'late20',
      'text gather mid question 1s no-words-x2: nothing (60s job)': 'byChance',
      'text none idle question 1s no-words-x2: nothing': 'byChance',
    },
  },
  {
    cause: 'twoCalls', fault: 'noWords',
    reason: 'Her first turn acts or thinks and says nothing. The nudge runs at once, but that is a second model call, and with the typing wait on top it is over 10 s.',
    on: {
      'text gather mid question 3s no-words: new action (25s job)': 'late',
      'text gather mid question 3s no-words: same action (25s job)': 'late',
      'text gather mid question 3s no-words: action and end_loop (25s job)': 'late',
      'text gather mid question 3s no-words: remember (25s job)': 'late',
      'text gather mid question 3s no-words: nothing (25s job)': 'late',
    },
  },
  {
    cause: 'app', fault: 'other',
    reason: 'A line typed in the Sei app that lands during a model call is answered in game chat (handlePreempt drops the seiChat mark).',
    both: {
      'app gather inflight question 1s': 'wrongPlace',
      'app gather inflight question 3s': 'wrongPlace',
      'app none firstTurn question 1s': 'wrongPlace',
    },
  },
]

/** The codes this cell is known to fail with ([] = it should pass), and why. */
export function knownCodes(id, typing) {
  for (const k of KNOWN) {
    const codes = k.both?.[id] ?? k[typing ? 'on' : 'off']?.[id]
    if (codes) return { codes: codes.split(','), reason: k.reason }
  }
  return { codes: [], reason: '' }
}

export const causeOf = (id) => KNOWN.find((k) => k.both?.[id] ?? k.on?.[id] ?? k.off?.[id])?.cause ?? ''
