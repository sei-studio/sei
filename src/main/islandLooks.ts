/**
 * The figures of the player's companions in the island's town (T845), as they were first shown: UserConfig.island_looks, per profile, on
 * this computer only. The renderer works them out (island/looks) and hands over the new ones; what is inside a look is its business, here
 * only the size and whose it is are checked.
 */
import { z } from 'zod';
import { access } from 'node:fs/promises';
import { loadConfig, updateConfig } from './configStore';
import { listCharacters } from './characterStore';
import { getActiveScope, paths } from './paths';

/** A look is about 500 characters. */
const MOST_CHARS = 2000;
const Row = z.object({ look: z.record(z.string(), z.unknown()), portrait: z.string().max(64) }).strict();
const Rows = z.record(z.string().max(64), z.unknown());

/** Adds or replaces the given rows, and drops those of companions who are not here any more. Rows that make no sense are left out. */
export async function keepIslandLooks(raw: unknown): Promise<void> {
  const given = Rows.safeParse(raw);
  if (!given.success) return;
  const scope = getActiveScope();
  const here = new Set((await listCharacters()).map((c) => c.id));
  // Only who has no file any more is gone: one that cannot be read just now keeps their look.
  const gone = new Set<string>();
  for (const id of Object.keys((await loadConfig()).island_looks ?? {})) {
    if (here.has(id)) continue;
    await access(paths.characterPath(id)).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') gone.add(id); });
  }
  if (getActiveScope() !== scope) return;
  const good = Object.entries(given.data).flatMap(([id, row]): [string, unknown][] => {
    const ok = here.has(id) ? Row.safeParse(row) : null;
    return ok?.success && JSON.stringify(ok.data).length <= MOST_CHARS ? [[id, ok.data]] : [];
  });
  if (!good.length) return;
  await updateConfig(
    (cfg) => ({ ...cfg, island_looks: Object.fromEntries([...Object.entries(cfg.island_looks ?? {}).filter(([id]) => !gone.has(id)), ...good]) }),
    { scope },
  );
}

/** The companion is gone, and so is their figure. Never throws: a delete goes on without it. */
export async function forgetIslandLook(id: string): Promise<void> {
  try {
    await updateConfig((cfg) => {
      if (!cfg.island_looks || !(id in cfg.island_looks)) return cfg;
      const { [id]: _gone, ...rest } = cfg.island_looks;
      return { ...cfg, island_looks: Object.keys(rest).length ? rest : undefined };
    });
  } catch (err) {
    console.warn(`[sei] island look of ${id}: ${(err as Error).message}`);
  }
}
