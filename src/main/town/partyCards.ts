/**
 * The companions on this computer as the town needs them (T845), a few words
 * each. Every turn of the town asks who is in the party, and with a hundred
 * companions reading all their files takes longer than everything else in it.
 * So a file is read again only when it changed: a look at the date and the
 * size of each is enough, whoever wrote it.
 *
 * What cannot be read is not gone (a virus scanner or a backup holds it for a
 * moment): the card from before stays and the file is tried again next time.
 * `unread` says who is on the disk without being known, so nobody takes them
 * for deleted.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Character } from '../../shared/characterSchema';

export type PartyCard = Pick<Character, 'id' | 'name' | 'created' | 'owner' | 'is_default' | 'kind'> & {
  /** The first words of the description: a companion's taste on the island comes from it. */
  about: string;
};
const MOST_ABOUT = 4000;

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

export function partyCards(o: { dir(): string; read(id: string): Promise<Character | null> }): (() => Promise<PartyCard[]>) & { unread(): readonly string[] } {
  let dir = '';
  /** `mark` null: read it again. `card` null: there is a file, and nobody knows who it is. */
  let known = new Map<string, { mark: string | null; card: PartyCard | null }>();
  const look = async (): Promise<PartyCard[]> => {
    const at = o.dir();
    // Another account has its own folder.
    if (at !== dir) [dir, known] = [at, new Map()];
    const old = known;
    const files = await readdir(at).catch((err: unknown) => {
      // No folder yet: no companions. A folder that cannot be read says nothing.
      if (codeOf(err) === 'ENOENT') return [] as string[];
      if (old.size === 0) throw err;
      return [...old.keys()].map((id) => `${id}.json`);
    });
    const ids = files.filter((f) => f.endsWith('.json') && f !== 'index.json' && !f.startsWith('.')).map((f) => f.slice(0, -'.json'.length));
    const rows = await Promise.all(
      ids.map(async (id) => {
        const was = old.get(id);
        const later = { mark: null, card: was?.card ?? null };
        const s = await stat(path.join(at, `${id}.json`)).catch((err: unknown) => (codeOf(err) === 'ENOENT' ? null : undefined));
        if (s === null) return null;
        if (!s) return [id, later] as const;
        const mark = `${s.mtimeMs} ${s.size} ${s.ino}`;
        if (was?.mark === mark) return [id, was] as const;
        const c = await o.read(id).catch((err: unknown) => ({ failed: codeOf(err) !== undefined }));
        // Held by somebody: again next time. Damaged: again when it changed.
        if (c && 'failed' in c) return [id, c.failed ? later : { ...later, mark }] as const;
        // Deleted between the two looks.
        if (!c) return null;
        return [id, { mark, card: { id: c.id, name: c.name, created: c.created, owner: c.owner, is_default: c.is_default, kind: c.kind, about: (c.persona?.source ?? '').slice(0, MOST_ABOUT) } }] as const;
      }),
    );
    const next = new Map(rows.filter((r) => r !== null));
    if (at === dir) known = next;
    return [...next.values()].flatMap((r) => (r.card ? [r.card] : []));
  };
  return Object.assign(look, { unread: () => [...known].flatMap(([id, r]) => (r.card ? [] : [id])) });
}
