/**
 * 261227 (T820): our own time limit cut the call. Marked like anthropicClient
 * and the Ollama adapter do, so runIterations tries the turn again and the
 * error is counted. Unmarked, it looked like a player preempt: the turn ended
 * without a word and without a trace in telemetry.
 */
export function callTimeoutError(kind, ms) {
  const e = new Error(`${kind} call exceeded ${ms}ms budget`)
  e.name = 'AbortError'
  // @ts-ignore  same mark as anthropicClient
  e.isTimeout = true
  return e
}
