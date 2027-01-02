/** Calls `ask` every 10 seconds, at most for three minutes. Returns the stop. */
export function pollFor(ask: () => void, everyMs = 10_000, times = 18): () => void {
  let left = times;
  const timer = setInterval(() => {
    if (--left <= 0) clearInterval(timer);
    ask();
  }, everyMs);
  return () => clearInterval(timer);
}
