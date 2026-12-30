/**
 * The companions on this computer as the town needs them (T845), a few words
 * each. Every turn of the town asks who is in the party, and with a hundred
 * companions reading all their files takes longer than everything else in it.
 * So a file is read again only when it changed: a look at the date and the
 * size of each is enough, whoever wrote it.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Character } from '../../shared/characterSchema';

export type PartyCard = Pick<Character, 'id' | 'name' | 'created' | 'owner' | 'is_default'> & {
  /** The first words of the description: a companion's taste on the island comes from it. */
  about: string;
};
const MOST_ABOUT = 4000;

export function partyCards(o: { dir(): string; read(id: string): Promise<Character | null> }): () => Promise<PartyCard[]> {
  let dir = '';
  let known = new Map<string, { mark: string; card: PartyCard | null }>();
  return async () => {
    const at = o.dir();
    // Another account has its own folder.
    if (at !== dir) [dir, known] = [at, new Map()];
    const old = known;
    const files = await readdir(at).catch(() => [] as string[]);
    const ids = files.filter((f) => f.endsWith('.json') && f !== 'index.json' && !f.startsWith('.')).map((f) => f.slice(0, -'.json'.length));
    const rows = await Promise.all(
      ids.map(async (id) => {
        const s = await stat(path.join(at, `${id}.json`)).catch(() => null);
        if (!s) return null;
        const mark = `${s.mtimeMs} ${s.size} ${s.ino}`;
        const was = old.get(id);
        if (was?.mark === mark) return [id, was] as const;
        // A file that cannot be read is nobody, as in listCharacters().
        const c = await o.read(id).catch(() => null);
        return [id, { mark, card: c && { id: c.id, name: c.name, created: c.created, owner: c.owner, is_default: c.is_default, about: (c.persona?.source ?? '').slice(0, MOST_ABOUT) } }] as const;
      }),
    );
    const next = new Map(rows.filter((r) => r !== null));
    if (at === dir) known = next;
    return [...next.values()].flatMap((r) => (r.card ? [r.card] : []));
  };
}
