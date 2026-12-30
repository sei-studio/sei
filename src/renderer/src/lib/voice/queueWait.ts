// Types only, in their own file: replyClock.ts is also read by main's tests,
// which cannot load the audio code (audioQueue.ts).

/**
 * 261228 (T843): what had the playhead when a clip's audio was ready:
 * 'answer' = the same companion answering the player (or her opening line),
 * 'comment' = a line she said on her own, 'other' = anything else (another
 * companion, an untracked clip).
 */
export type QueueBlocker = 'answer' | 'comment' | 'other';
/** How long a clip waited ready: 0 and no `behind` = it did not. */
export interface QueueWait {
  ms: number;
  behind?: QueueBlocker;
}
