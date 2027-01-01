/**
 * Where a quest or an idea is done (T904). It opens the page or the game through the same functions as the town's own buildings, so every
 * question before a game (another one is running, no eyes for the screen) is asked here too.
 */
import type { Quest as Idea } from '@shared/grow';
import { MAX_COMPANION_SLOTS } from '@shared/characterSchema';
import type { Chapter } from '@shared/quests';
import { playGame } from '../../lib/gameLaunch';
import { GAMES } from '../../lib/games';
import type { IslandIconName } from '../IslandIcon';
import { closePanel } from '../panelNav';
import { openCallPanel, openChat, openLook, openPlay, openShare, openTerminal } from '../townActions';

export type Target = 'chat' | 'call' | 'share' | 'portal' | 'new' | 'look' | { game: string };
export interface Way {
  target: Target;
  /** The word on the button, for t(). */
  word: string;
  icon: IslandIconName;
  /** It is about one companion, so their faces are there to choose from. */
  faces: boolean;
  /** An id of shared/games.ts, or 'backseat': asks whether the model in use can do it. */
  lock?: string;
}

const CHAPTER_GAME: Partial<Record<Chapter, string>> = { minecraft: 'minecraft', stardew: 'stardew', dst: 'dontstarve', chess: 'chess', draw: 'draw', four: 'CONNECT4', fleet: 'BATTLESHIP' };
const CHAT: Way = { target: 'chat', word: 'Write', icon: 'chat', faces: true };
const CALL: Way = { target: 'call', word: 'Call', icon: 'call', faces: true };
const SHARE: Way = { target: 'share', word: 'Share screen', icon: 'screen', faces: true, lock: 'backseat' };
const PORTAL: Way = { target: 'portal', word: 'Play', icon: 'start', faces: true };
const NEW: Way = { target: 'new', word: 'Awaken a companion', icon: 'meet', faces: false };
const play = (game: string): Way => ({ target: { game }, word: 'Play', icon: 'start', faces: true, lock: game });

const WAYS: Readonly<Record<string, Way>> = {
  'first.write': CHAT, 'first.call': CALL, 'first.play': PORTAL, 'first.backseat': SHARE, 'first.companion': NEW, 'first.house': NEW,
  'first.look': { target: 'look', word: 'Change look', icon: 'clothes', faces: false },
  'company.call': CALL, 'company.world': PORTAL, 'company.met': PORTAL, 'company.backseat': SHARE, 'company.three_a_day': CHAT, 'company.five_people': PORTAL,
};
const KIND_WAY: Partial<Record<NonNullable<Idea['kind']>, Way>> = {
  call: CALL, watch: SHARE, world: play('minecraft'), farm: play('stardew'), wild: play('dontstarve'), chess: play('chess'), draw: play('draw'), four: play('CONNECT4'), fleet: play('BATTLESHIP'),
};

/** How many of a company it takes. */
const SEATS: Readonly<Record<string, number>> = { 'company.call': 2, 'company.world': 2, 'company.met': 2, 'company.backseat': 2, 'company.three_a_day': 3, 'company.full_party': MAX_COMPANION_SLOTS };
/** Null: it comes by itself. `party`: how many companions are here; without enough of them the way leads to the Terminal. */
export function wayOf(quest: { id: string; chapter: Chapter }, party: number): Way | null {
  if (quest.chapter === 'days') return null;
  const game = CHAPTER_GAME[quest.chapter];
  const way = game ? play(game) : quest.chapter === 'backseat' ? SHARE : (WAYS[quest.id] ?? PORTAL);
  return way.faces && party < (SEATS[quest.id] ?? 1) ? NEW : way;
}
export const ideaWay = (q: Idea): Way => (q.type === 'talk' ? CHAT : q.type === 'pair' ? CALL : ((q.kind && KIND_WAY[q.kind]) ?? PORTAL));

/** Opens it. Returns a line to show when that is not possible now. */
export function start(way: Way, who: string | null, partyFull: boolean): string | null {
  const { target } = way;
  if (target === 'look') openLook();
  else if (target === 'new' || !who) openTerminal(partyFull);
  else if (target === 'chat') openChat(who);
  else if (target === 'portal') openPlay(who, 'portal');
  else if (target === 'share') return openShare(who);
  else if (target === 'call') {
    // The small panel before a call stands on the bare town.
    closePanel();
    openCallPanel(who);
  } else {
    const g = GAMES.find((x) => x.id === target.game);
    if (g) playGame(who, g);
  }
  return null;
}
