/**
 * What the player did with their companions, for the island's growth (T845),
 * read from the rows the app writes into each companion's transcript anyway.
 * Nothing new is written down and nothing leaves the computer; the island only
 * gets who, what kind, when, how long, and how many lines the player said.
 *
 * Where the rows come from: calls and Minecraft, Stardew and DST sessions from
 * index.ts (emitCallSession, emitPlaySession), chess from chessService.ts,
 * Draw! from drawService.ts, a shared screen from backseatService.ts.
 */
import type { ChatMessage } from '../../shared/ipc';
import { dateOf, type Fact, type Kind } from '../../shared/grow';

const GAMES: Record<string, Kind> = { minecraft: 'world', stardew: 'farm', dontstarve: 'wild', Chess: 'chess', 'Draw!': 'draw' };
/** Any other name in a play row is what was on the shared screen. */
export const kindOfGame = (game: string): Kind => (Object.hasOwn(GAMES, game) ? GAMES[game] : 'watch');

const good = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** `since`: rows before it are left out, whole days of typed lines are not. */
export function factsOf(who: string, rows: readonly ChatMessage[], since: number, tz: number): Fact[] {
  const out: Fact[] = [];
  const typed = new Map<string, Fact>();
  const from = since - 86_400_000;
  const lines = rows.filter((m) => m.role === 'user' && good(m.ts) && m.ts >= from);
  for (const m of rows) {
    if (!good(m.ts) || m.ts < from) continue;
    if (m.role === 'user' && (!m.voice || m.typed)) {
      const id = `chat:${who}:${dateOf(m.ts, tz)}`;
      const f = typed.get(id);
      if (f) Object.assign(f, { at: Math.max(f.at, m.ts), lines: f.lines! + 1 });
      else typed.set(id, { id, who, kind: 'chat', at: m.ts, ms: 0, lines: 1 });
      continue;
    }
    const e = m.role === 'system' ? m.event : undefined;
    if (!e || m.ts < since || !good(e.durationMs)) continue;
    const base = { id: m.id || `${who}:${m.ts}`, who, at: m.ts, ms: e.durationMs };
    if (e.kind === 'call') {
      out.push({ ...base, kind: 'call', lines: lines.filter((l) => l.voice && l.ts <= m.ts && l.ts >= m.ts - e.durationMs - 60_000).length });
    } else if (e.kind === 'play') {
      const kind = kindOfGame(String(e.game));
      const c = kind === 'chess' ? e.chess : undefined;
      out.push({
        ...base, kind,
        // A row from before games were kept has no board: that it was played is all there is to say.
        ...(kind === 'chess' ? { finished: !!c?.result && c.result.reason !== 'abandoned', won: !!c && c.result?.winner === c.playerColor, moves: Math.ceil((c?.moves?.length ?? 0) / 2) } : {}),
      });
    }
  }
  return [...out, ...[...typed.values()].filter((f) => f.at >= since)];
}
