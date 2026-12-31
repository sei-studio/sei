/** From the rows of a transcript to what the quests need (T904). What counts at all is the island's own rule (shared/grow `judge`), so there is one. */
import { judge } from '../../shared/grow';
import type { ChatMessage } from '../../shared/ipc';
import { chessDone, type Facts, type Sit } from '../../shared/quests';
import { classifyWatched } from '../backseat/watchedGame';
import { factsInPieces } from '../town/growFacts';

/** Between a saved moment and the end of the session it was in, which is written down later. */
const LATE = 5 * 60_000;

export async function questFacts(who: string, rows: readonly ChatMessage[], date: (ms: number) => string): Promise<Facts> {
  const byId = new Map(rows.filter((m) => m.role === 'system' && m.event).map((m) => [m.id || `${who}:${m.ts}`, m]));
  const clips = rows.filter((m) => m.clip).map((m) => m.ts);
  const sits: Sit[] = [];
  for (const f of await factsInPieces(who, rows, 0, 0)) {
    if (f.kind === 'chat') continue;
    const s: Sit = { who, kind: f.kind, from: f.at - Math.max(0, f.ms), at: f.at, counts: judge(f).counts };
    const e = byId.get(f.id)?.event;
    if (e?.kind === 'play') {
      if (e.chess) s.chess = chessDone(e.chess);
      if (e.draw && f.kind === 'draw') s.draw = e.draw;
      if (f.kind === 'watch') {
        // Before T904 the row has only the name of the game's tile, and nothing when the player just shared a window.
        const w = e.watched ?? (e.game === 'Backseat' ? { kind: 'unknown' } : classifyWatched(e.game));
        if (w.kind === 'game' && w.game) s.game = w.game;
        if (w.kind === 'video') s.video = true;
        if (clips.some((at) => at >= s.from && at <= s.at + LATE)) s.clip = true;
      }
    }
    sits.push(s);
  }
  const typed = new Map<string, number[]>();
  for (const m of rows) {
    if (m.role !== 'user' || (m.voice && !m.typed) || !Number.isFinite(m.ts)) continue;
    const day = date(m.ts), times = typed.get(day);
    if (times) times.push(m.ts);
    else typed.set(day, [m.ts]);
  }
  return { sits, typed: [...typed].map(([d, times]) => ({ who, date: d, times })) };
}
