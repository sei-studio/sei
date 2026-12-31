/**
 * 261231 (T855): reads the lines of a chat.jsonl the way they are, not the way
 * they should be. One row without an id used to reach the renderer, where
 * `m.id.startsWith(...)` threw and blanked the whole window. A row that can be
 * shown gets what it lacks (an id, a time) and loses the extras that cannot be
 * read; a row with nothing to show is skipped. The file is never changed.
 */
import { createHash } from 'node:crypto';
import type { ChatMessage } from '../../shared/ipc';

type Loose = Record<string, unknown>;

const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Unix ms a Date can hold, also from an ISO or numeric string, else NaN. */
function timeOf(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) || Date.parse(v) : NaN;
  return Number.isNaN(new Date(n).getTime()) ? NaN : n;
}

function eventOf(v: unknown): ChatMessage['event'] {
  if (!isObject(v) || typeof v.kind !== 'string') return undefined;
  if (v.chess === undefined || (isObject(v.chess) && Array.isArray(v.chess.moves))) return v as ChatMessage['event'];
  const { chess: _c, ...rest } = v;
  return rest as ChatMessage['event'];
}

/**
 * One stored line as a row, or null when there is nothing in it to show. `id`
 * is '' and `ts` is NaN when the line has none (readRows fills both in).
 */
export function readRow(line: string): ChatMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(raw)) return null;

  // Any other role, or none, is no reason to hide a line: the chat screen has
  // always shown it under her name. 'assistant' can only mean her.
  const row: Loose = { ...raw, id: typeof raw.id === 'string' ? raw.id : '', ts: timeOf(raw.ts) };
  if (raw.role === 'assistant') row.role = 'companion';
  if ('event' in raw) row.event = eventOf(raw.event);
  if ('replyTo' in raw && !(isObject(raw.replyTo) && typeof raw.replyTo.text === 'string')) delete row.replyTo;
  if ('clip' in raw && !(isObject(raw.clip) && typeof raw.clip.path === 'string')) delete row.clip;
  if ('attachments' in raw) {
    const files = (Array.isArray(raw.attachments) ? raw.attachments : []).filter((a) => isObject(a) && typeof a.name === 'string');
    if (files.length) row.attachments = files;
    else delete row.attachments;
  }
  if (typeof raw.text !== 'string') {
    if (!row.attachments && !row.clip) return null;
    row.text = '';
  }
  return row as unknown as ChatMessage;
}

/**
 * Every row of the file that can be shown, in order. A row without an id gets
 * one made from its own content, so it is the same on every read, however many
 * rows are added after it or merged in before it. A row without a time takes
 * the time of the row before it.
 */
export function readRows(raw: string): ChatMessage[] {
  const rows: ChatMessage[] = [];
  const copies = new Map<string, number>();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const row = readRow(line);
    if (!row) continue;
    if (!row.id) {
      const hash = createHash('sha1').update(line.trim()).digest('hex').slice(0, 16);
      const n = (copies.get(hash) ?? 0) + 1;
      copies.set(hash, n);
      row.id = n > 1 ? `row-${hash}-${n}` : `row-${hash}`;
    }
    rows.push(row);
  }
  let ts = rows.find((m) => !Number.isNaN(m.ts))?.ts ?? 0;
  for (const m of rows) {
    if (Number.isNaN(m.ts)) m.ts = ts;
    else ts = m.ts;
  }
  return rows;
}
