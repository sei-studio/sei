/** The one event of the parts on the bare town (T904): what was opened, used, or did not work. Never what the player wrote. */
import { sei } from '../../lib/ipcClient';

export type Part = 'call' | 'card' | 'letters' | 'labels' | 'tour' | 'hint' | 'level' | 'home' | 'bars' | 'quests';

export function trackPart(part: Part, step: 'opened' | 'used' | 'closed' | 'failed', props: Record<string, string | number | boolean> = {}): void {
  try {
    sei.track('island_part', { part, step, ...props });
  } catch {
    /* analytics must never disrupt the flow */
  }
}
