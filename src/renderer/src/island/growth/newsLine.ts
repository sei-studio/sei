/**
 * The one line over the town when something is new (T845), pure. However long the player was away, it stays one line of at most two short
 * sentences: who came, then what changed.
 *
 * Only what can be seen is told: the town, and the ideas of the guild in the quest book. Coins (`welcome`, `basket`), new parts and presents (a part for the player) are in
 * the file and not here, because no page shows them yet; the town puts them away with the rest (`seen`). A page that shows them brings
 * their line back; the words are still in the dictionaries.
 */
import type { GrowLook } from '@shared/ipc';
import type { News } from '@shared/grow';

type T = (key: string, vars?: Record<string, string | number>) => string;

const PROBLEM: Record<string, string> = {
  newer: 'This island was saved by a newer version of Sei. Update Sei to see it.',
  unreadable: "Sei can't read the island's file right now. Nothing in it was changed.",
  restored: 'The island was restored from an earlier day, so the newest things may be missing.',
  broken: "The island's file was damaged, so it starts anew. The old file was kept.",
};
export const problemLine = (p: GrowLook['problem'], t: T): string | null => (p && PROBLEM[p] ? t(PROBLEM[p]) : null);

/** `nameOf`: null for somebody who is not here any more. */
export function newsLine(news: readonly News[], nameOf: (id: string) => string | null, t: T): string | null {
  const of = <K extends News['kind']>(kind: K): Extract<News, { kind: K }>[] => news.filter((n): n is Extract<News, { kind: K }> => n.kind === kind);
  const names = (list: readonly { who: string }[]): string[] => [...new Set(list.map((n) => n.who))].flatMap((id) => nameOf(id) ?? []);
  const came = names(of('moved_in')), built = names(of('home')).filter((n) => !came.includes(n));
  const done = new Set(of('quest').map((n) => n.id)).size;
  const all = [
    came.length === 1 ? t('{name} moved in.', { name: came[0] }) : came.length ? t('{n} companions moved in.', { n: came.length }) : '',
    of('land').some((n) => n.stage > 1) ? t('There is new land by the island.') : '',
    built.length === 1 ? t('{name} changed their house.', { name: built[0] })
      : built.length === 2 ? t('{a} and {b} changed their houses.', { a: built[0], b: built[1] })
        : built.length ? t('{name} and {n} others changed their houses.', { name: built[0], n: built.length - 1 }) : '',
    done === 1 ? t("One of the guild's ideas is done.") : done ? t("{n} of the guild's ideas are done.", { n: done }) : '',
    of('grown').length ? t('The plants have grown.') : '',
  ].filter(Boolean);
  return all.length ? all.slice(0, 2).join(' ') : null;
}
