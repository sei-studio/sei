/** From the rows of a transcript to what the quests need (T904). What counts at all is the island's own rule (shared/grow `judge`), so there is one. */
import { judge, LEAST_MOVES, type Fact } from '../../shared/grow';
import type { ChatMessage } from '../../shared/ipc';
import { chessDone, drawDone, fleetDone, fourDone, type Facts, type Sit } from '../../shared/quests';
import { classifyWatched } from '../backseat/watchedGame';
import { factsInPieces } from '../town/growFacts';
import { clearlyWon } from './chessWon';

/** Between a saved moment and the end of the session it was in, which is written down later. */
const LATE = 5 * 60_000;
/** No time after this is one, and no session is longer. */
const LAST = 8.64e15 - 864e5, LONGEST = 7 * 864e5;
/** A file can hold anything: what is read from here on is a row with a time. */
const isRow = (m: ChatMessage | null): boolean => m !== null && typeof m === 'object' && Number.isFinite(m.ts) && m.ts > 0 && m.ts < LAST;

const givenUp = (e: ChatMessage['event']): boolean => e?.kind === 'play' && e.chess?.result?.reason === 'forfeit';

/** `bad`: a row that is not what it should be. It is left out, and the others count. */
export async function questFacts(who: string, all: readonly ChatMessage[], date: (ms: number) => string, bad: () => void = () => {}): Promise<Facts> {
  const rows = all.filter(isRow);
  if (rows.length < all.length) bad();
  const byId = new Map(rows.filter((m) => m.role === 'system' && m.event).map((m) => [m.id || `${who}:${m.ts}`, m]));
  const clips = rows.filter((m) => m.clip).map((m) => m.ts);
  const sits: Sit[] = [];
  const one = (f: Fact): void => {
    if (f.kind === 'chat') return;
    const s: Sit = { who, kind: f.kind, from: f.at - Math.min(LONGEST, Math.max(0, f.ms)), at: f.at, counts: judge(f).counts };
    const e = byId.get(f.id)?.event;
    if (e?.kind === 'play') {
      if (e.chess && f.kind === 'chess') {
        const c = e.chess, moves = Array.isArray(c.moves) ? c.moves : [];
        // Given up by the companion: on the board's word only, and never in a game too short to count without a winner.
        s.chess = chessDone(c, givenUp(e) && (f.moves ?? 0) >= LEAST_MOVES && clearlyWon(moves, c.playerColor)) ?? undefined;
        if (!s.chess) bad();
        s.counts = judge({ ...f, won: s.chess?.won === true }).counts;
      }
      if (e.draw && f.kind === 'draw') {
        s.draw = drawDone(e.draw) ?? undefined;
        if (!s.draw) bad();
      }
      if (e.four && f.kind === 'four') {
        s.four = fourDone(e.four) ?? undefined;
        if (!s.four) bad();
      }
      if (e.fleet && f.kind === 'fleet') {
        s.fleet = fleetDone(e.fleet) ?? undefined;
        if (!s.fleet) bad();
      }
      if (f.kind === 'watch') {
        // Before T904 the row has only the name of the game's tile, and nothing when the player just shared a window.
        const w = e.watched ?? (e.game === 'Backseat' ? { kind: 'unknown' } : classifyWatched(e.game));
        if (w.kind === 'game' && typeof w.game === 'string' && w.game.length <= 64) s.game = w.game;
        if (w.kind === 'video') s.video = true;
        if (clips.some((at) => at >= s.from && at <= s.at + LATE)) s.clip = true;
      }
    }
    sits.push(s);
  };
  for (const f of await factsInPieces(who, rows, 0, 0)) {
    try {
      // Such a game is played again from its first move: many of them in one go would hold up the whole app.
      if (givenUp(byId.get(f.id)?.event)) await new Promise((r) => setImmediate(r));
      one(f);
    } catch {
      bad();
    }
  }
  const typed = new Map<string, number[]>();
  for (const m of rows) {
    if (m.role !== 'user' || (m.voice && !m.typed)) continue;
    const day = date(m.ts), times = typed.get(day);
    if (times) times.push(m.ts);
    else typed.set(day, [m.ts]);
  }
  return { sits, typed: [...typed].map(([d, times]) => ({ who, date: d, times })) };
}
