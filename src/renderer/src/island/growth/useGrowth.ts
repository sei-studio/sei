/**
 * The growth of the island while it is open (T845). The rules run in the main process; this asks for them when the island opens and at
 * moments when something may be new, hands what it hears to the scene, and says one line about it over the bare town.
 *
 * The answer lives in a store of its own, so a page over the town sees the same coins and can act (`growAct`).
 */
import { useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import type { Action } from '@shared/grow';
import type { GrowDone, GrowLook } from '@shared/ipc';
import { useT } from '../../lib/i18n';
import { sei } from '../../lib/ipcClient';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { OWN_FIGURES } from '../people';
import { housesOf, type TownMember } from '@shared/town';
import type { IslandScene } from '../sceneFactory';
import { newsLine, problemLine } from './newsLine';
import { growthView } from './view';

/** Their looks are read from pictures, and a house is made in the colours of a look. After this long it goes without. */
const LOOKS_MS = 8000;
/** The town is on the screen first. */
const AFTER_OPEN_MS = 400;
/** A call or a game that just ended is written down by then. */
const AFTER_CHANGE_MS = 1500;
/** What could not be read or put away is tried again, this often and no more. */
const RETRY_MS = 120_000;
/** Coming back to the town sooner than this asks nothing. */
const AGAIN_MS = 60_000;

const api = (): typeof sei.town | undefined => sei.town as typeof sei.town | undefined;
const EMPTY: GrowLook = { growth: null, problem: null, held: false, news: [] };
export const useGrowthStore = create<GrowLook>(() => EMPTY);

/** Keeps an answer unless somebody else signed in meanwhile. */
async function take<T extends GrowLook>(ask: () => Promise<T | null> | undefined): Promise<T | null> {
  const { scope } = useIslandStore.getState();
  const a = await ask()?.catch(() => null);
  if (!a || useIslandStore.getState().scope !== scope) return null;
  // A refusal that has nothing to show leaves what is there, and so does a file that cannot be read just now.
  const growth = a.growth ?? (a.problem === 'unreadable' ? useGrowthStore.getState().growth : null);
  useGrowthStore.setState(growth || a.problem ? { growth, problem: a.problem, held: a.held, news: growth?.news ?? [] } : {});
  return a;
}
export const growLook = (): Promise<GrowLook | null> => take(() => api()?.growLook?.());
export const growAct = (a: Action): Promise<GrowDone | null> => take(() => api()?.growAct?.(a));

const untilMidnight = (now = new Date()): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5).getTime() - now.getTime();

export interface GrowthOpts {
  scene: IslandScene | null;
  /** The figures are placed. */
  ready: boolean;
  party: readonly TownMember[];
  /** Whose looks are known. */
  looks: ReadonlyMap<string, unknown>;
  /** Changes when a game, a share or a call starts or ends. */
  doing: string;
  /** The town is on the screen, and nothing lies over it. */
  shown: boolean;
  bare: boolean;
  say(line: string | null): void;
}

export function useGrowth({ scene, ready, party, looks, doing, shown, bare, say }: GrowthOpts): void {
  const t = useT();
  const { growth, problem } = useGrowthStore();
  const scope = useIslandStore((s) => s.scope);
  const last = useRef(0);
  const said = useRef<readonly string[]>([]);
  const homes = useMemo(() => housesOf(party), [party]);
  const known = party.length > 0 && [...homes.values()].every((c) => OWN_FIGURES[c.id] || looks.has(c.id));
  const open = scene !== null && ready;

  const look = useRef(() => {
    last.current = Date.now();
    void growLook();
  }).current;

  // Another account: nothing of the one before is shown for a moment.
  useEffect(() => {
    last.current = 0;
    said.current = [];
    useGrowthStore.setState(EMPTY);
  }, [scope]);

  useEffect(() => {
    if (!open || last.current) return;
    const timer = window.setTimeout(look, known ? AFTER_OPEN_MS : LOOKS_MS);
    return () => window.clearTimeout(timer);
  }, [open, known, scope, look]);

  const was = useRef(doing);
  useEffect(() => {
    if (was.current === doing) return;
    was.current = doing;
    if (!open || !last.current) return;
    const timer = window.setTimeout(look, AFTER_CHANGE_MS);
    return () => window.clearTimeout(timer);
  }, [doing, open, look]);

  useEffect(() => {
    if (open && shown && bare && last.current && Date.now() - last.current > AGAIN_MS) look();
  }, [open, shown, bare, look]);

  // A new day while it is open.
  useEffect(() => {
    if (!open) return;
    let timer = 0;
    const wait = (): void => {
      timer = window.setTimeout(() => {
        if (last.current) look();
        wait();
      }, untilMidnight());
    };
    wait();
    return () => window.clearTimeout(timer);
  }, [open, look]);

  const view = useMemo(() => JSON.stringify(growthView(growth, homes)), [growth, homes]);
  useEffect(() => {
    if (scene && ready) void scene.setGrowth(JSON.parse(view));
  }, [scene, ready, view]);

  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !shown || !bare || !problem || told.current === problem) return;
    told.current = problem;
    say(problemLine(problem, t));
  }, [open, shown, bare, problem, say, t]);
  useEffect(() => {
    if (!open || problem !== 'unreadable') return;
    const timer = window.setInterval(look, RETRY_MS);
    return () => window.clearInterval(timer);
  }, [open, problem, look]);

  // One line, once: what was said is put away. Not while something lies over the town, where nobody would read it. What was said is known
  // here too, because putting it away can fail (a full disk): then the same news comes back with every answer.
  const news = growth?.news;
  const key = news ? JSON.stringify(news) : null;
  useEffect(() => {
    if (key === '[]') said.current = [];
    // One line at a time: a word about the file comes first, and the news with the next answer.
    if (!open || !shown || !bare || problem || !news?.length) return;
    const all = news.map((n) => JSON.stringify(n)), fresh = news.filter((_, i) => !said.current.includes(all[i]));
    said.current = all;
    if (fresh.length) say(newsLine(fresh, (id) => party.find((c) => c.id === id)?.name ?? null, t));
    const away = (): void => void growAct({ do: 'seen' });
    if (fresh.length) away();
    const timer = window.setInterval(away, RETRY_MS);
    return () => window.clearInterval(timer);
    // The news is what counts; a new name in the party says nothing twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown, bare, problem, key]);
}
