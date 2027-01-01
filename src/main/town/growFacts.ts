/**
 * What the player did with their companions, for the island's growth (T845),
 * read from the rows the app writes into each companion's transcript anyway.
 * Nothing new is written down and nothing leaves the computer; the island only
 * gets who, what kind, when, how long, and how many lines the player said.
 *
 * Where the rows come from: calls and Minecraft, Stardew and DST sessions from
 * index.ts (emitCallSession, emitPlaySession), chess from chessService.ts,
 * Draw! from drawService.ts, a shared screen from backseatService.ts, Four in
 * a Row from connect4Service.ts, Fleet Battle from battleshipService.ts.
 */
import type { ChatMessage } from '../../shared/ipc';
import { dateOf, type Fact, type Kind } from '../../shared/grow';
import { fleetDone, fourDone } from '../../shared/quests/boards';

const GAMES: Record<string, Kind> = { minecraft: 'world', stardew: 'farm', dontstarve: 'wild', Chess: 'chess', 'Draw!': 'draw', 'Four in a Row': 'four', 'Fleet Battle': 'fleet' };
/** Any other name in a play row is what was on the shared screen. */
export const kindOfGame = (game: string): Kind => (Object.hasOwn(GAMES, game) ? GAMES[game] : 'watch');

/** The same for the two that keep their moves. Without them, or with moves that are none: not finished, so it counts for nothing. */
function boardOf(kind: 'four' | 'fleet', e: { four?: unknown; fleet?: unknown }): Pick<Fact, 'finished' | 'won' | 'moves' | 'gaveUp'> {
  const four = kind === 'four' ? fourDone(e.four) : null, fleet = kind === 'fleet' ? fleetDone(e.fleet) : null;
  const d = four ?? fleet;
  return { finished: !!d && d.left !== 'abandoned', won: d?.won === true, moves: four?.discs ?? fleet?.turns ?? 0, ...(d?.left === 'resign' ? { gaveUp: true } : {}) };
}

const good = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** How many of these, in order, lie before `at`. */
function countBefore(times: readonly number[], at: number): number {
  let a = 0, b = times.length;
  while (a < b) {
    const mid = (a + b) >> 1;
    if (times[mid] < at) a = mid + 1;
    else b = mid;
  }
  return a;
}

/**
 * `since`: rows before it are left out, whole days of typed lines are not. The rows are gone through twice, a piece at a time, so whoever
 * asks for years of them can let the rest of the app have its turn in between.
 */
function* reading(who: string, rows: readonly ChatMessage[], since: number, tz: number, piece: number): Generator<void, Fact[]> {
  const out: Fact[] = [];
  const typed = new Map<string, Fact>();
  const from = since - 86_400_000;
  // When something was said in a call, in order: a call looks up its own part, so a thousand calls do not read everything a thousand times.
  const spoken: number[] = [];
  let sorted = true;
  for (let i = 0; i < rows.length; i++) {
    if (i % piece === piece - 1) yield;
    const m = rows[i];
    if (m.role !== 'user' || !m.voice || !good(m.ts) || m.ts < from) continue;
    if (spoken.length && m.ts < spoken[spoken.length - 1]) sorted = false;
    spoken.push(m.ts);
  }
  if (!sorted) spoken.sort((a, b) => a - b);
  for (let i = 0; i < rows.length; i++) {
    if (i % piece === piece - 1) yield;
    const m = rows[i];
    if (!good(m.ts) || m.ts < from) continue;
    if (m.role === 'user' && (!m.voice || m.typed)) {
      const date = dateOf(m.ts, tz);
      const f = typed.get(date);
      if (f) {
        f.at = Math.max(f.at, m.ts);
        f.lines! += 1;
      } else typed.set(date, { id: `chat:${who}:${date}`, who, kind: 'chat', at: m.ts, ms: 0, lines: 1 });
      continue;
    }
    const e = m.role === 'system' ? m.event : undefined;
    if (!e || m.ts < since || !good(e.durationMs)) continue;
    const base = { id: m.id || `${who}:${m.ts}`, who, at: m.ts, ms: e.durationMs };
    if (e.kind === 'call') {
      out.push({ ...base, kind: 'call', lines: countBefore(spoken, m.ts + 1) - countBefore(spoken, m.ts - e.durationMs - 60_000) });
    } else if (e.kind === 'play') {
      const kind = kindOfGame(String(e.game));
      const c = kind === 'chess' ? e.chess : undefined;
      out.push({
        ...base, kind,
        // A row from before games were kept has no board: that it was played is all there is to say.
        ...(kind === 'chess' ? { finished: !!c?.result && c.result.reason !== 'abandoned', won: !!c && c.result?.winner === c.playerColor, moves: Math.ceil((c?.moves?.length ?? 0) / 2) } : {}),
        ...(kind === 'four' || kind === 'fleet' ? boardOf(kind, e) : {}),
      });
    }
  }
  return [...out, ...[...typed.values()].filter((f) => f.at >= since)];
}

export function factsOf(who: string, rows: readonly ChatMessage[], since: number, tz: number): Fact[] {
  return reading(who, rows, since, tz, Infinity).next().value as Fact[];
}
/** The same, and everything else in the app goes on meanwhile. */
export async function factsInPieces(who: string, rows: readonly ChatMessage[], since: number, tz: number, piece = 5000): Promise<Fact[]> {
  const it = reading(who, rows, since, tz, piece);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    await new Promise((done) => setImmediate(done));
  }
}
