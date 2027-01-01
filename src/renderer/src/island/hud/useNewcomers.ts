/**
 * A companion who is new here (T904): they step out of the Terminal and walk to their house, and a label over it says so until the player
 * has been with them. Who lived here before the first look at the island is not new, and neither is a whole party that comes from another
 * computer. Without a free house they walk to the guild, as everybody without one does.
 */
import { useEffect, useMemo, useState } from 'react';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { useUiStore } from '../../lib/stores/useUiStore';
import type { PartyMember } from '../people';
import { trackPart } from './track';

/** More than this at once was not made here. */
const MANY = 2;
/** They are seen at the Terminal before they set out. */
const SET_OUT_MS = 1400;
/** The view stays with them this long. */
const WATCH_MS = 9000;

export interface Newcomers {
  /** Their label is up. */
  fresh: readonly string[];
  /** Still at the Terminal. */
  waiting: ReadonlySet<string>;
  /** Whom the view goes along with now. */
  watch: string | null;
}

/** Which of them are new, and what is to be remembered. Pure. */
export function newcomersOf(party: readonly PartyMember[], homes: readonly string[] | undefined): { fresh: string[]; keep: string[] | null } {
  const ids = party.map((c) => c.id);
  if (!ids.length) return { fresh: [], keep: null };
  const fresh = homes ? ids.filter((id) => !homes.includes(id)) : ids;
  if (!homes || fresh.length > MANY) return { fresh: [], keep: [...new Set([...(homes ?? []), ...ids])] };
  return { fresh, keep: null };
}

/** `free`: the player sees the bare town, and nothing else is going on in it. */
export function useNewcomers(party: readonly PartyMember[], free: boolean): Newcomers {
  const seen = useIslandStore((s) => s.seen);
  const noteSeen = useIslandStore((s) => s.noteSeen);
  const box = useIslandStore((s) => (s.box && 'characterId' in s.box ? s.box.characterId : null));
  const page = useUiStore((s) => (s.view.kind === 'character' ? s.view.id : 'characterId' in s.view ? s.view.characterId : null));
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [watch, setWatch] = useState<string | null>(null);
  const key = party.map((c) => c.id).join();
  const known = seen !== null;
  const homes = seen?.homes;
  const { fresh, keep } = useMemo(() => (known ? newcomersOf(party, homes) : { fresh: [], keep: null }), [key, homes, known]);
  useEffect(() => {
    if (keep) noteSeen((was) => ({ ...was, homes: keep }));
  }, [keep, noteSeen]);

  const next = fresh.find((id) => !gone.has(id)) ?? null;
  useEffect(() => {
    if (!free || !next) return;
    setWatch(next);
    const timer = window.setTimeout(() => {
      setGone((was) => new Set([...was, next]));
      trackPart('home', 'opened');
    }, SET_OUT_MS);
    return () => window.clearTimeout(timer);
  }, [free, next]);
  useEffect(() => {
    if (!watch) return;
    const timer = window.setTimeout(() => setWatch(null), free ? WATCH_MS : 0);
    return () => window.clearTimeout(timer);
  }, [watch, free]);

  // Been with them on purpose: a page that opened by itself after they were made does not count, so only from the town.
  const met = [box, page].find((id) => id && gone.has(id) && fresh.includes(id)) ?? null;
  useEffect(() => {
    if (!met) return;
    noteSeen((was) => ({ ...was, homes: [...(was.homes ?? []), met] }));
    trackPart('home', 'used');
  }, [met, noteSeen]);
  return { fresh, waiting: useMemo(() => new Set(fresh.filter((id) => !gone.has(id))), [fresh, gone]), watch };
}
