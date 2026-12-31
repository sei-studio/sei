/**
 * The island's book and inbox on disk (T845): <profileRoot>/island/, one per account on this computer. Read and written whole every time,
 * so nothing of one account is ever held in memory while another one is signed in.
 */
import { copyFile, mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../../bot/brain/storage/fileLock.js';
import { BOOK_VERSION, bookVersion, emptyBook, isId, readAnswer, readBook, readLetter, type Answer, type Book, type LetterRow } from '../../shared/islandAccount';
import { emptyLocal, readLocal, type Local } from '../../shared/quests/local';
import { writeFileDurable } from '../durableWrite';
import { trackScopedWrite } from '../profile/scopeBarrier';

/** What the account had when it was asked last: its revision, and a mark of the content. */
export interface Known {
  rev: number;
  mark: string;
}
export interface Saved {
  book: Book;
  known: { book: Known; growth: Known; picture: Known };
  /** Marks of the name, the figure and the picture in the settings when they were read last: another one now was chosen on this computer. */
  seen: { name?: string; look?: string; picture?: string };
  /** What the quests keep on this computer only (shared/quests/local.ts). */
  quests: Local;
}
export interface Inbox {
  letters: LetterRow[];
  answers: Answer[];
}
/** A picture as the account keeps it. */
export interface Picture {
  id: string;
  mime: string;
  data: string;
}

const FILES = { saved: 'account.json', inbox: 'inbox.json', picture: 'picture.json' } as const;
type What = keyof typeof FILES;
const MAX_BYTES = 2 * 1024 * 1024;

const nothing = (): Known => ({ rev: 0, mark: '' });
export const emptySaved = (): Saved => ({ book: emptyBook(), known: { book: nothing(), growth: nothing(), picture: nothing() }, seen: {}, quests: emptyLocal() });

/** `undefined`: there is none, or it was broken and was put aside. Throws when it is there and cannot be read now. */
async function read(dir: string, what: What): Promise<unknown> {
  const file = path.join(dir, FILES[what]);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    if (text.length <= MAX_BYTES) return JSON.parse(text) as unknown;
  } catch {
    /* below */
  }
  await copyFile(file, file.replace(/\.json$/, '.broken.json'));
  return undefined;
}
function write(dir: string, what: What, v: unknown): Promise<void> {
  const file = path.join(dir, FILES[what]);
  return trackScopedWrite(
    withFileLock(file, async () => {
      await mkdir(dir, { recursive: true });
      await writeFileDurable(file, JSON.stringify(v));
    }) as Promise<void>,
  );
}

const knownOf = (v: unknown): Known => {
  const k = (v ?? {}) as Record<string, unknown>;
  return typeof k.rev === 'number' && k.rev > 0 ? { rev: Math.floor(k.rev), mark: typeof k.mark === 'string' ? k.mark : '' } : nothing();
};
/** Null: a newer Sei wrote it. Hands off. */
export async function readSaved(dir: string): Promise<Saved | null> {
  const raw = (await read(dir, 'saved')) as Record<string, unknown> | undefined;
  if (bookVersion(raw?.book) > BOOK_VERSION) return null;
  const known = (raw?.known ?? {}) as Record<string, unknown>, seen = (raw?.seen ?? {}) as Record<string, unknown>;
  const book = readBook(raw?.book);
  if (!book) return emptySaved();
  return {
    book,
    known: { book: knownOf(known.book), growth: knownOf(known.growth), picture: knownOf(known.picture) },
    seen: Object.fromEntries((['name', 'look', 'picture'] as const).flatMap((k) => (typeof seen[k] === 'string' ? [[k, seen[k]]] : []))),
    quests: readLocal(raw?.quests),
  };
}
export const writeSaved = (dir: string, s: Saved): Promise<void> => write(dir, 'saved', s);

export async function readInbox(dir: string): Promise<Inbox> {
  const raw = (await read(dir, 'inbox')) as Record<string, unknown> | undefined;
  const rows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return {
    letters: rows(raw?.letters).flatMap((x) => readLetter(x) ?? []),
    answers: rows(raw?.answers).flatMap((x) => readAnswer(x) ?? []),
  };
}
export const writeInbox = (dir: string, i: Inbox): Promise<void> => write(dir, 'inbox', i);

export function pictureOf(raw: unknown): Picture | null {
  const p = (raw ?? {}) as Record<string, unknown>;
  return isId(p.id) && typeof p.data === 'string' && p.data.length > 0 && typeof p.mime === 'string' && /^image\/(png|jpeg|webp)$/.test(p.mime) ? { id: p.id, mime: p.mime, data: p.data } : null;
}
export const readPicture = async (dir: string): Promise<Picture | null> => pictureOf(await read(dir, 'picture'));
export const writePicture = (dir: string, p: Picture): Promise<void> => write(dir, 'picture', p);

/** False: one of them is still there, held by something else. */
export async function removeAll(files: readonly string[]): Promise<boolean> {
  let gone = true;
  for (const f of files) await unlink(f).catch((err: NodeJS.ErrnoException) => void (gone &&= err.code === 'ENOENT'));
  return gone;
}
const asideName = (name: string): string => name.replace(/\.json$/, '.broken.json');
/** Everything of one account's island in this folder. `aside`: what was put aside too. */
export const removeFiles = (dir: string, aside = true): Promise<boolean> =>
  removeAll(Object.values(FILES).flatMap((name) => (aside ? [name, asideName(name)] : [name])).map((f) => path.join(dir, f)));
/** A copy of each file under another name. False: one cannot be copied now. */
export async function copyAside(files: readonly string[]): Promise<boolean> {
  let all = true;
  for (const f of files) await copyFile(f, asideName(f)).catch((err: NodeJS.ErrnoException) => void (all &&= err.code === 'ENOENT'));
  return all;
}
/** The book is kept as a copy that nothing reads. The picture is in the settings as well. */
export const putAside = (dir: string): Promise<boolean> => copyAside([path.join(dir, FILES.saved)]);

/**
 * In the local profile only: whose its island is, from the moment it is taken over. `done`: all of it is in that account, and what is
 * still here is only waiting to be deleted. So it never gets into a second account, also when a file could not be deleted.
 */
export interface Owner {
  to: string;
  done: boolean;
  /** The growth is deleted already. */
  town?: boolean;
  /** Not known whose it is: the file cannot be read `now`, or is broken and says it to nobody any more. */
  lost?: 'now' | 'forever';
}
const OWNER = 'owner.json';
export async function readOwner(dir: string): Promise<Owner | null> {
  let text: string;
  try {
    text = await readFile(path.join(dir, OWNER), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : { to: '', done: false, lost: 'now' };
  }
  try {
    const o = JSON.parse(text) as Partial<Owner> | null;
    if (typeof o?.to === 'string' && o.to) return { to: o.to, done: o.done === true, ...(o.town === true ? { town: true } : {}) };
  } catch {
    /* below */
  }
  return { to: '', done: false, lost: 'forever' };
}
export async function writeOwner(dir: string, o: Owner): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFileDurable(path.join(dir, OWNER), JSON.stringify(o));
}
export const removeOwner = (dir: string): Promise<boolean> => removeAll([path.join(dir, OWNER)]);
