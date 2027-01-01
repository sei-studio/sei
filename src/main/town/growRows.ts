/**
 * The newest rows of a transcript (T845), read from its end. A long friendship
 * has tens of thousands of lines, and the island asks every time it opens: it
 * gets the days it does not know yet, not the whole file. Only the first time,
 * with `from` 0, everything is read, a piece at a time, so nothing else in the
 * app has to wait for it.
 */
import { open } from 'node:fs/promises';
import type { ChatMessage } from '../../shared/ipc';

const PIECE = 256 * 1024;
const LF = 10;
/** The island counts what the player and the app wrote. Quotes inside a text are escaped, so this is never part of one. */
const HERS = '"role":"companion"';
/** Except a line that a saved moment belongs to (the quest book). */
const CLIP = '"clip":{';

function parse(line: string, all: boolean): ChatMessage | null {
  // The first time, half of the file is what the companion said: not worth taking apart.
  if (!line.trim() || (all && line.slice(0, 160).includes(HERS) && !line.includes(CLIP))) return null;
  try {
    return JSON.parse(line) as ChatMessage;
  } catch {
    return null;
  }
}

/** Rows not older than `from`, oldest first; a few older ones may come along. A missing file has none. */
export async function rowsSince(file: string, from: number): Promise<ChatMessage[]> {
  const f = await open(file, 'r').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (!f) return [];
  try {
    const parts: ChatMessage[][] = [];
    let end = (await f.stat()).size;
    // The beginning of the line that the piece after this one started in the middle of.
    let rest: Buffer[] = [];
    while (end > 0) {
      const n = Math.min(PIECE, end);
      const buf = Buffer.allocUnsafe(n);
      let got = 0;
      while (got < n) {
        const { bytesRead } = await f.read(buf, got, n - got, end - n + got);
        // Somebody cut it off meanwhile.
        if (!bytesRead) return parts.reverse().flat();
        got += bytesRead;
      }
      end -= n;
      const cut = end > 0 ? buf.indexOf(LF) : -1;
      if (end > 0 && cut < 0) {
        rest.unshift(buf);
        continue;
      }
      const text = Buffer.concat([buf.subarray(cut + 1), ...rest]).toString('utf8');
      rest = [buf.subarray(0, cut + 1)];
      const rows = text.split('\n').flatMap((l) => parse(l, from <= 0) ?? []);
      parts.push(rows);
      // Rows lie in the order they were written. A whole piece without a newer one: the rest is older still.
      if (from > 0 && rows.length && rows.every((m) => !(m.ts >= from))) break;
      await new Promise((r) => setImmediate(r));
    }
    return parts.reverse().flat();
  } finally {
    await f.close().catch(() => {});
  }
}
