/**
 * T888: when what a turn answers happened.
 *
 * The interrupt button on a call quiets what was already under way when it was
 * pressed. In the app that is one chat turn. A game session has no such turn:
 * a line of hers can come from a hit, a finished action or the player's words,
 * and it can wait in the queue, in a model call or in the voice pipeline
 * meanwhile. So each event keeps the time it first came in, also when it is
 * sent again later, and a line for the call carries the time of the event it
 * answers (orchestrator loop._causedAt). The app leaves out a line whose event
 * is older than the press; the session itself is not told and changes nothing.
 */
const dates = new WeakMap()

/** The event came in (kept if it has a date), or `at`: it stands for something from then. */
export function dateEvent(data, at) {
  if (!data || typeof data !== 'object') return
  if (at !== undefined) dates.set(data, at)
  else if (!dates.has(data)) dates.set(data, Date.now())
}

/** When the event came in; one without a date is new. */
export function causedAt(data) {
  return (data && typeof data === 'object' ? dates.get(data) : undefined) ?? Date.now()
}
