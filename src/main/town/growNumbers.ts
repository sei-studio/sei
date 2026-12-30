/**
 * What the numbers get to know about the island's growth (T845). Names of
 * parts and lands are our own; who it was, and what a wish was about, stay here.
 */
import { LAND_STAGES, type Action, type Code, type Growth, type News } from '../../shared/grow';

export type Event = [name: string, props: Record<string, unknown>];

/** `was` null: the island did not exist before. `a` missing: time went by, nobody did anything. */
export function numbersOf(was: Growth | null, now: Growth, news: readonly News[], a?: Action, code?: Code): Event[] {
  const day = now.clock.age;
  const out: Event[] = [];
  if (a && a.do !== 'seen') out.push(['growth_action', { action: a.do, outcome: code, ok: code === 'ok', day }]);
  if (!was) out.push(['growth_started', { coins: now.coins, companions: Object.keys(now.homes).length }]);
  // All that was ever earned was still there.
  if (was && a && was.coins === was.earned && now.coins < was.coins) out.push(['growth_first_purchase', { what: a.do, coins: was.coins - now.coins, day }]);
  for (const n of news) {
    if (n.kind === 'quest') {
      const q = now.board.find((b) => b?.id === n.id);
      out.push(['growth_request_done', { type: q?.type ?? 'unknown', ...(q?.kind ? { kind: q.kind } : {}), day }]);
    } else if (n.kind === 'land') {
      out.push(['growth_land', { land: n.land.split(' ')[0], number: now.lands + (n.stage < LAND_STAGES ? 1 : 0), stage: n.stage, finished: n.stage >= LAND_STAGES, day }]);
    } else if (n.kind === 'home' && was) {
      out.push(['growth_decorated', { slot: n.slot, ...(n.part ? { part: n.part } : {}), ...(n.find ? { made_of: n.find } : {}), day }]);
    }
  }
  return out;
}
