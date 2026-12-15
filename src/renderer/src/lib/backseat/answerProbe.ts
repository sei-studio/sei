/**
 * 261215 (backseat QA8): how the capture controller asks the call's audio
 * queue how long her answer to the player still has to play
 * (AudioQueue.answerLeftMs, answerHold.ts). The voice store owns the queue
 * and registers the probe; the capture side never imports the store. With
 * no call (no probe, or no queue) there is no answer playing.
 */
let probe: ((characterId: string) => number | null) | null = null;

export function setAnswerProbe(fn: ((characterId: string) => number | null) | null): void {
  probe = fn;
}

export function answerLeftMs(characterId: string): number | null {
  try {
    return probe?.(characterId) ?? null;
  } catch {
    return null;
  }
}
