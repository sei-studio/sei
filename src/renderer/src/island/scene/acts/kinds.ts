/**
 * How an activity looks when it is played, where its list (shared/townActs.data.json) leaves it open: where its things stand, who of a group
 * has them, and which way everybody looks. Pure.
 */
import type { ActPose, StepPose, TownPlay } from '../../../../../shared/townActs';
import { THINGS } from './things';

/** Ground things: beside them, in front of them (they look at it), before their feet, under them, on the water, before the cart's shafts. */
export type Stands = 'side' | 'face' | 'feet' | 'under' | 'water' | 'pushed';
const STANDS: Record<string, Stands> = {
  'easel': 'face', 'telescope': 'face', 'pot of soup': 'face', 'chess board': 'face', 'tower of cards': 'face', 'crates': 'face', 'plank': 'face', 'frog': 'face', 'two birds': 'face', 'flower pot': 'face', 'bluebells': 'face',
  'jigsaw puzzle': 'feet', 'shells': 'feet', 'smooth stones': 'feet', 'old coins': 'feet', 'pieces of ore': 'feet', 'bowl of potatoes': 'feet', 'chalk squares': 'under', 'puddle': 'under',
  'toy boat': 'water', 'cart': 'pushed',
};
export const standsAt = (what: string): Stands => STANDS[what] ?? 'side';
/** Nothing to draw: these are there already, at a house, by the fire or at the Arcade, and the string is in the kite's picture. */
export const THERE: ReadonlySet<string> = new Set(['mailbox', 'cat', 'string', 'kettle', 'game table']);
/** In a group everybody has one of these. Of other things on the ground, and of these activities, there is only one. */
const EACH = new Set(['easel', 'fishing rod', 'ball of wool']);
const ONE = new Set(['thing_show', 'photo_together', 'portrait_draw', 'map_together']);
export const hasIt = (p: TownPlay, at: string, what: string): boolean => p.role === 0 || (what !== 'long plank' && !ONE.has(p.id) && (at !== 'ground' || EACH.has(what)));

/** Groups that look at something together. The others look at each other. */
const WATCH = new Set(['quest_together', 'water_together', 'stars_together', 'terminal_together', 'house_show', 'walk_together', 'fish_together', 'hide_seek', 'follow_leader', 'dance_together']);
export const watches = (id: string): boolean => WATCH.has(id);
/** Room between two of a group, in tiles. */
export const roomOf = (id: string): number => (id === 'easel_two' ? 1.9 : id === 'fish_together' || id === 'dance_together' ? 1.05 : id === 'chess_setup' || id === 'card_tower' || id === 'picnic_together' ? 1.15 : 0.88);

/** Hands that are busy, not only holding. */
const BUSY = new Set([
  'easel', 'easel_two', 'door_paint', 'soup_stir', 'polish', 'oil_joints', 'fur_brush', 'yoyo', 'knit', 'knit_teach', 'carve', 'tinker', 'fold_paper', 'handheld', 'jigsaw', 'beads', 'flower_crown', 'sort_finds', 'ore_sort', 'net_mend', 'vegetables_peel',
  'stone_paint', 'sketch', 'notebook', 'portrait_draw', 'terminal_type', 'flute', 'fish_feed', 'birds_feed',
]);
export const isBusy = (id: string): boolean => BUSY.has(id);
export const isWatering = (id: string): boolean => id === 'water_flowers' || id === 'water_plant';

const thing = (p: TownPlay, at: string): string | undefined => p.things.find((t) => t.at === at)?.what;
export const isFishing = (p: TownPlay): boolean => p.things.some((t) => t.what === 'fishing rod');
/** Something for both arms, that is put down when it has arrived. */
export const isBig = (p: TownPlay): boolean => { const h = thing(p, 'hand'); return !!h && !!THINGS[h]?.big; };
/** With a cart in front of them. */
export const pushes = (p: TownPlay): boolean => thing(p, 'ground') === 'cart';

/** The pose that is drawn: nobody lets go of a cup for the few seconds of a step that says only `sit`. */
export function poseIn(p: TownPlay, pose: StepPose): ActPose | 'hop' | 'spin' {
  const has = (at: string): boolean => p.things.some((t) => t.at === at && hasIt(p, at, t.what)), all = p.steps.map((s) => s.pose);
  if (ONE.has(p.id) && p.role > 0) return pose === 'hands' || pose === 'hold' ? 'stand' : pose === 'sithold' ? 'sit' : pose;
  if (isBig(p) || pushes(p)) return pose;
  if (pose === 'sit' && (has('lap') || all.includes('sithold') || isFishing(p))) return 'sithold';
  if ((pose === 'stand' || pose === 'walk') && p.things.some((t) => t.at === 'hand')) return all.includes('hold') ? 'hold' : all.includes('hands') ? 'hands' : pose;
  return pose;
}
/** Do they sit down there, before they go on? Then a log at the fire is theirs from the start. */
export function sitsThere(p: TownPlay, step: number): boolean {
  // Round the logs is no room for a thing: with one they sit in the grass beside.
  if (p.things.some((t) => (t.at === 'ground' && !THERE.has(t.what)) || t.what === 'basket of apples')) return false;
  let from = step, to = step + 1;
  while (from > 0 && !p.steps[from].to) from--;
  while (to < p.steps.length && !p.steps[to].to) to++;
  return p.steps.slice(from, to).some((s) => s.pose === 'sit' || s.pose === 'sithold');
}
/** Has this one carried it already, in this round or one before? */
export function carriedBy(p: TownPlay, step: number, round: number): boolean {
  if (round > 0) return true;
  return p.steps.slice(0, step + 1).some((s) => s.pose === 'hands' || s.pose === 'carry');
}
