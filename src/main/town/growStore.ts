/**
 * The island's growth on disk (T845): <profileRoot>/town/growth.json, some
 * tens of KB, one per account on this computer. Losing it would lose what the
 * player collected, so unlike town.json:
 *
 *   - it is written durably, and the last good file of an earlier day is kept
 *     beside it (growth.bak.json);
 *   - a file that cannot be read is put aside (growth.broken.json), never
 *     thrown away, and nothing is written over one that is only held by
 *     somebody else for a moment, nor instead of its copy;
 *   - a file from a newer Sei is left alone: this one shows no growth and
 *     writes nothing, until the app is updated again.
 */
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../../bot/brain/storage/fileLock.js';
import { GROWTH_VERSION, readGrowth, type Growth } from '../../shared/grow';
import { writeFileDurable } from '../durableWrite';
import { trackScopedWrite } from '../profile/scopeBarrier';

const MAX_BYTES = 2 * 1024 * 1024;
const beside = (file: string, what: string): string => file.replace(/\.json$/, '') + `.${what}.json`;

/** `restored`: from the copy of an earlier day. `newer` and `unreadable`: hands off. */
export type GrowthProblem = 'broken' | 'restored' | 'newer' | 'unreadable' | null;
type Read = { growth: Growth | null; problem: 'none' | 'broken' | 'newer' | 'unreadable' | null };

async function readOne(file: string, now: number, tz: number): Promise<Read> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    return { growth: null, problem: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unreadable' };
  }
  try {
    if (text.length > MAX_BYTES) throw new Error('too big');
    const raw = JSON.parse(text) as { v?: unknown } | null;
    if (typeof raw?.v === 'number' && raw.v > GROWTH_VERSION) return { growth: null, problem: 'newer' };
    const growth = readGrowth(raw, now, tz);
    if (growth) return { growth, problem: null };
  } catch {
    /* below */
  }
  return { growth: null, problem: 'broken' };
}

/** The saved growth; null and no problem when there is none yet. `unreadable` also when only the copy could say more: it is asked again. */
export async function readGrowthFile(file: string, now: number, tz: number): Promise<{ growth: Growth | null; problem: GrowthProblem }> {
  const main = await readOne(file, now, tz);
  if (main.growth || main.problem === 'newer' || main.problem === 'unreadable') return { growth: main.growth, problem: main.problem as GrowthProblem };
  const old = await readOne(beside(file, 'bak'), now, tz);
  if (old.growth) return { growth: old.growth, problem: 'restored' };
  if (old.problem === 'newer' || old.problem === 'unreadable') return { growth: null, problem: old.problem };
  return { growth: null, problem: main.problem === 'broken' ? 'broken' : null };
}

const held = (what: string): Error => Object.assign(new Error(`${what} cannot be read`), { code: 'UNREADABLE' });

/** False when a newer Sei has written the file meanwhile. Throws when it cannot be written now, or something would be lost by it. */
export function writeGrowthFile(file: string, g: Growth): Promise<boolean> {
  return trackScopedWrite(
    withFileLock(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const now = await readOne(file, 0, 0);
      if (now.problem === 'newer') return false;
      if (now.problem === 'unreadable') throw held('growth.json');
      const old = await readOne(beside(file, 'bak'), 0, 0);
      if (!now.growth) {
        if (old.problem === 'newer') return false;
        if (old.problem === 'unreadable') throw held('growth.bak.json');
        // Not put aside, not written over.
        if (now.problem === 'broken') await copyFile(file, beside(file, 'broken'));
        if (old.problem === 'broken') await copyFile(beside(file, 'bak'), beside(file, 'bak.broken'));
      } else if (old.problem !== 'newer' && old.problem !== 'unreadable') {
        if (old.growth?.seed !== now.growth.seed || old.growth.clock.days < now.growth.clock.days) await writeFileDurable(beside(file, 'bak'), JSON.stringify(now.growth));
      }
      await writeFileDurable(file, JSON.stringify(g));
      return true;
    }) as Promise<boolean>,
  );
}
