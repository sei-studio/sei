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
    reason: 'A timed-out call costs its full 12 s before the one retry. (goTo with typing on: the answer is true when written, then waits for realistic typing while the walk ends.)',
    both: {
      'text gather mid question 1s timeout': 'late',
      'text follow mid question 1s timeout': 'late',
      'text craft first question 1s timeout': 'late',
      'text give first question 1s timeout': 'late',
      'text fight mid question 1s timeout': 'after,late',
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
    reason: 'The turn after a held line calls only end_loop: the held line is said after all, and it describes the action that just ended.',
    both: {
      'text gather last question 1s then-endLoop': 'stale',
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
    cause: 'overBudget', fault: 'slow',
    reason: 'A 13 s model gets its answer out (261227, before that it was cut at 12 s twice and dropped), but 13 s alone is over the 10 s limit. With an action that ends meanwhile the answer is written twice (heldTwice). goTo with typing on: true when written, then typed until after the walk ended.',
    both: {
      'text gather mid question 13s': 'late',
      'text follow mid question 13s': 'late',
      'text craft first question 13s': 'late20',
      'text give first question 13s': 'late20',
      'text fight mid question 13s': 'after,late20',
      'text build mid question 13s': 'late',
      'text none firstTurn question 13s': 'late',
      'text none idle question 13s': 'late',
      'voice gather mid question 13s': 'late',
    },
    on: { 'text goTo mid question 13s': 'after,late,stale' },
    off: { 'text goTo mid question 13s': 'late' },
  },
  {
    cause: 'failedLong', fault: 'slow',
    reason: 'The line is tried again until a call gets through (261227, owedLine.js), but what failed before took too long: 12 s for each stuck call, the wait for the local call limit to refill, a service that is down for 10 s, a limit on calls per minute that has 58 s left.',
    both: {
      'text gather mid question 1s timeoutTwice': 'late20',
      'text gather inflight question 1s timeoutTwice': 'late20',
      'text none idle question 1s timeoutTwice': 'late20',
      'voice gather mid question 1s timeoutTwice': 'late20',
      'text gather mid order 1s timeoutTwice': 'late20',
      'text gather mid stop 1s timeoutTwice': 'late20,lateStop',
      'text gather mid question 1s callLimit': 'late',
      'text gather mid question 1s 503 for 10s': 'late',
      'text gather mid question 1s 429 for 58s': 'late20',
      'text none idle question 1s 429 for 58s': 'late20',
    },
  },
  {
    cause: 'givenUp', fault: 'failedCall',
    reason: 'Three failed calls in a row (12 s each) end it: a fourth would answer a line that is over 45 s old and add calls to a service that is down (OWED_FAILED_WAITS_MS, OWED_MAX_AGE_MS).',
    both: { 'text gather mid question 1s timeout x3': 'silent' },
  },
  {
    cause: 'ignoresNote', fault: 'other',
    reason: 'A hit cut the answer, the hit turn answered the line all the same, and the retry tells her that she has spoken since and may end there. A model that ignores that answers again. Whether the line in between was the answer or only about the hit, the code cannot tell, so the retry is not dropped.',
    both: Object.fromEntries(['question', 'order', 'orderGive'].flatMap((says) => [`text none idle ${says}`, `text gather mid ${says}`]).map((id) => [`${id} 1s hit model-ignores`, 'double'])),
  },
  {
    cause: 'actsAfterHit', fault: 'noWords',
    reason: 'She spoke about the hit, then takes the retry (which leaves it to her whether that was the answer) only to do something. There is no nudge after that retry, so a question waits for whatever comes next. Before 261227 there was no retry at all, with the same result.',
    both: {
      'text none idle question 1s hit-talks-of-it on-the-next-call model-acts': 'byChance',
      'text gather mid question 1s hit-talks-of-it on-the-next-call model-acts': 'byChance',
    },
    on: {
      'text none idle question 1s hit-talks-of-it model-acts': 'silent',
      'text gather mid question 1s hit-talks-of-it model-acts': 'silent',
    },
    off: {
      'text none idle question 1s hit-talks-of-it model-acts': 'byChance',
      'text gather mid question 1s hit-talks-of-it model-acts': 'byChance',
    },
  },
  {
    cause: 'typingAfterFailure', fault: 'typing',
    reason: 'A failed or cut call, then a 3 s model, then realistic typing: just over 10 s together. In time with typing off (the "stop" is not: it waits for a whole 3 s call).',
    on: {
      'text gather mid question 3s 503 action-ends-at-3.4s': 'late',
      'text gather mid question+question 3s 503': 'late',
      'text gather mid question+stop 3s 503': 'late,lateStop',
      'text gather mid question 3s 503 hit-at-3.4s': 'late',
      'text gather mid question 3s 503 hit-at-3.4s-talks-of-it': 'late',
      'text gather mid question 3s hit-talks-of-it': 'late',
      'text none idle question 3s hit-talks-of-it': 'late',
    },
    off: { 'text gather mid question+stop 3s 503': 'lateStop' },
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
