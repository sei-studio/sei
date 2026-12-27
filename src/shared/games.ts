/**
 * The games catalog — one list, read by both sides (260730).
 *
 * It used to exist only in the renderer (lib/games.ts, the "Play together"
 * picker tiles), so the character had no idea any of it existed: the only game
 * named anywhere in a chat/voice prompt was Minecraft, via the launch tool and
 * the world-status line. Live, a companion asked to play something else would
 * say Minecraft was all it could do, months after chess and Draw! shipped.
 *
 * So the FACTS live here (id, name, whether it is playable yet, who can start
 * it) and both consumers derive from them: the picker adds tile art plus its
 * localized description, and `renderGamesDirective()` turns the same rows into
 * the prompt block. Adding a game to this list is all it takes for the
 * companion to know about it.
 *
 * The prompt block is TITLES ONLY, deliberately. What a character needs is to
 * know a game exists and who opens it; it knows what chess is, and a sentence
 * describing Draw! to it would be paid for on every cached turn for no gain.
 */

import { BACKSEAT_GAMES } from './backseatGames';

export interface GameCatalogEntry {
  id: string;
  /** Proper name, shown in the picker and spoken by the companion. */
  name: string;
  /** Playable today. False = a coming-soon tile / a game to mention, not offer. */
  available: boolean;
  /**
   * 261227: while this game is not available it does not exist for players: no
   * SOON tile, and the characters are not told about it (isGameHidden). For a
   * finished game that is waiting for a yes; `available: true` brings it back.
   */
  hiddenUntilAvailable?: true;
  /**
   * The companion can start this one ITSELF (the `launch` tool). The player
   * can open every game from the picker regardless; this is only about what
   * she can do unprompted, and the prompt has to say it or she offers to open
   * a chess board she has no tool for.
   */
  selfLaunch?: boolean;
  /**
   * 260929: a BACKSEAT game (src/shared/backseatGames.ts). The companion does
   * not join it; the player plays and shares the window. The picker routes
   * its tile into the share flow instead of a launch.
   */
  backseat?: boolean;
  /** The name the # GAMES prompt line uses, when it differs from the tile's. */
  promptName?: string;
  /**
   * 261109: other names players type for this game (short forms, the name in
   * the UI languages), for the "Suggest a game" form's "already works" hint
   * (knownGame.ts). Matched case and spacing insensitively, as whole words;
   * the tile name is always matched too.
   */
  aliases?: readonly string[];
}

/** Order is the picker's tile order. */
export const GAME_CATALOG: GameCatalogEntry[] = [
  {
    id: 'minecraft',
    name: 'Minecraft',
    available: true,
    selfLaunch: true,
    aliases: ['Minecraft Java', '我的世界', 'マインクラフト', 'マイクラ', 'Майнкрафт'],
  },
  { id: 'chess', name: 'Chess', available: true, aliases: ['国际象棋', 'チェス', 'Шахматы', 'Xadrez', 'Ajedrez'] },
  { id: 'draw', name: 'Draw!', available: true },
  // 260803: no "Backseat" entry. Sharing your screen is not a game and it does
  // not belong in a grid beside chess, so it lives on the call controls' share
  // button instead. The companion still knows it can be shown a screen: that is
  // in the voice primer, where it can say something useful about it.
  // Game adapters (260908): both bot-backed games are live tiles. The
  // companion cannot start them itself (no selfLaunch): each needs a one-time
  // install pass (SMAPI / the DST helper mod) that only the player can run.
  {
    id: 'stardew',
    name: 'Stardew Valley',
    available: true,
    aliases: ['Stardew', '星露谷物语', '星露谷', 'スターデューバレー'],
  },
  {
    id: 'dontstarve',
    name: "Don't Starve Together",
    available: true,
    aliases: ["Don't Starve", 'DST', '饥荒联机版', '饥荒', 'ドントスターブ'],
  },
  // 261115: KTANE expert mode. The player plays the game on their own screen
  // and describes the bomb; the companion reads the manual. No mod, no launch:
  // the tile opens the panel (src/main/ktane/ktaneService.ts).
  {
    id: 'ktane',
    name: 'Keep Talking and Nobody Explodes',
    // Product call 261227: hidden until it is approved. One flip turns it on.
    available: false,
    hiddenUntilAvailable: true,
    aliases: ['KTANE', 'Keep Talking', '完全爆弾解除マニュアル'],
  },
  // 260929: backseat games, derived from their registry so adding one there is
  // all it takes. The 260803 rule above still holds for the share button
  // itself; these tiles are GAMES the player plays while the companion
  // watches, and they are here because players ask for them by name.
  ...BACKSEAT_GAMES.map((g) => ({
    id: g.id,
    name: g.tileName,
    available: true,
    backseat: true,
    promptName: g.promptName,
    // The proper name ("Roblox"), not only the tile's "Roblox (Backseat)".
    aliases: [g.name, ...(g.aliases ?? [])],
  })),
  { id: 'focus', name: 'Focus', available: false },
];

/** Not shown to players and not mentioned to characters (hiddenUntilAvailable). */
export function isGameHidden(g: Pick<GameCatalogEntry, 'available' | 'hiddenUntilAvailable'>): boolean {
  return !g.available && g.hiddenUntilAvailable === true;
}

/**
 * The # GAMES lines (chat + voice), appended to the static surface block.
 *
 * Coming-soon games are named too, deliberately: asked "what else could we
 * do", a companion that knows what is coming can answer the question it is
 * actually being asked. They are marked as not out so it never offers one.
 */
export function renderGamesDirective(catalog: readonly GameCatalogEntry[] = GAME_CATALOG): string {
  const named = (list: readonly GameCatalogEntry[]): string =>
    list.map((g) => g.promptName ?? g.name).join(', ');
  const live = catalog.filter((g) => g.available);
  const soon = catalog.filter((g) => !g.available && !isGameHidden(g));
  const mine = live.filter((g) => g.selfLaunch);
  const theirs = live.filter((g) => !g.selfLaunch);
  const lines = ['# GAMES', `Games you and the player can play in this app: ${named(live)}.`];
  if (theirs.length) {
    lines.push(
      'The player starts any of them from the games menu beside the chat box. ' +
        (mine.length
          ? // "The others" rather than naming them again (260908): with five
            // live games the repeated list pushed the block past its budget
            // and said nothing the first line had not.
            `${named(mine)} you can also start yourself; the others you cannot, so suggest ` +
            'rather than offering to open one.'
          : `You cannot open ${named(theirs)} yourself, so suggest rather than offering to.`),
    );
  }
  if (soon.length) lines.push(`Not out yet, mention only if asked: ${named(soon)}.`);
  lines.push('Never invent a game beyond these.');
  return lines.join('\n');
}
