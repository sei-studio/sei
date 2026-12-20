/**
 * 261220 (speed): the verbatim history window counted in lines she said, not
 * in chat rows.
 *
 * Since the reply is streamed (sentenceStream.ts), one spoken reply is
 * persisted as one row per sentence. The window used to be RECENT_CAP rows,
 * so a three-sentence answer took three of its slots and the model saw fewer
 * turns of the conversation than before (and the anchor moved, a cache miss,
 * more often). Here a companion row that lands within TURN_JOIN_MS of the
 * companion row just before it, with nothing in between, is the same line:
 * streamed sentences arrive a few hundred milliseconds apart, while two looks
 * are seconds apart (the speak gap). The parts of a non-streamed reply split
 * on newlines (same ms, ts + i) were always one turn and now count as one too.
 * Pure, so it is unit tested.
 */

export const TURN_JOIN_MS = 2_000;

interface Row {
  role: string;
  ts: number;
}

/** True when `rows[i]` continues the turn of the row before it. */
function continues(rows: ReadonlyArray<Row>, i: number): boolean {
  if (i <= 0) return false;
  const a = rows[i - 1];
  const b = rows[i];
  return a.role === 'companion' && b.role === 'companion' && b.ts - a.ts >= 0 && b.ts - a.ts < TURN_JOIN_MS;
}

/** True when `rows[i]` starts a turn (the first sentence of a streamed reply, any player row). */
export function startsTurn(rows: ReadonlyArray<Row>, i: number): boolean {
  return i >= 0 && i < rows.length && !continues(rows, i);
}

/** How many turns `rows.slice(from)` holds. */
export function turnsFrom(rows: ReadonlyArray<Row>, from: number): number {
  let n = 0;
  for (let i = Math.max(0, from); i < rows.length; i++) if (i === from || !continues(rows, i)) n++;
  return n;
}

/** The index where the last `turns` turns of `rows` start (0 if there are fewer). */
export function startOfLastTurns(rows: ReadonlyArray<Row>, turns: number): number {
  if (turns <= 0) return rows.length;
  let n = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!continues(rows, i)) {
      n++;
      if (n === turns) return i;
    }
  }
  return 0;
}
