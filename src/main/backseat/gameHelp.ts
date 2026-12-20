/**
 * Game help on ANY Backseat share, not only a game tile (261220).
 *
 * Before this, only a share started from a backseat game tile (Roblox) could
 * look anything up. Every other share, which is most Backseat time and every
 * named game the window titles show (Path of Exile, Minecraft, League,
 * Subnautica, Monster Hunter, Cyberpunk, Terraria...), answered "what is this
 * boss weak to" from the model's memory alone, and nothing in the prompt said
 * what to do when it did not know. See docs/agents/backseat.md, "Game help".
 *
 * Three parts, all fixed per session so the cached prefix never moves:
 *   - the tool array gets the client search() + visit() pair
 *     (backseatWebTools) on every share that could be a game: a tile, a window
 *     title on the watchedGame list, an unlisted window or a whole screen. A
 *     share of a video or a browser keeps exactly the array it had.
 *   - the lookup is always our own client chain (keyless engines + game wikis
 *     straight through their MediaWiki API), on every backend. Anthropic's
 *     server web_search, the Anthropic-backend choice for game tiles before,
 *     is billed per search and returns several thousand result tokens into a
 *     look that already carries the frames.
 *   - one prose block (renderGameHelpBlock) after the contract: the game the
 *     title names (from the closed list, never the title itself), how to
 *     answer a game question, to say it could not find something rather than
 *     fill the gap, and when one tip is welcome without being asked.
 *
 * Pure (no electron): gameHelp.test.ts.
 */
import { SEARCH_TOOL, VISIT_TOOL } from '../../bot/web/webTools.js';
import { classifyWatched, watchedGameName } from './watchedGame';

/** Our client search() + visit(): free per search, compact results. One frozen
 *  array, so a session's tool list keeps one identity. */
const BACKSEAT_WEB_TOOLS = Object.freeze([SEARCH_TOOL, VISIT_TOOL]);

export function backseatWebTools(): readonly unknown[] {
  return BACKSEAT_WEB_TOOLS;
}

export interface ShareHelpContext {
  /** Offer the lookup tools on this share. */
  canLookUp: boolean;
  /** The game's proper name, when the share's title is on the watchedGame list. */
  gameName: string | null;
}

/**
 * What a share gets, decided once at session start from the source it began
 * on. A tile share always gets help (its game is known). Otherwise a title on
 * the game list, an unlisted window or a whole screen ('other' / 'unknown',
 * where most unlisted games land) gets the lookup; a video or a browser does
 * not, and keeps the session exactly as it was.
 */
export function shareHelpFor(sourceName: string | null | undefined, opts: { tile: boolean }): ShareHelpContext {
  const c = classifyWatched(sourceName);
  const gameName = c.kind === 'game' ? watchedGameName(c.game) : null;
  const canLookUp = opts.tile || c.kind === 'game' || c.kind === 'other' || c.kind === 'unknown';
  return { canLookUp, gameName };
}

/**
 * The model-facing help block. Plain prose (prompt-writing-style): no quoted
 * example lines, no lists of words to avoid.
 */
export function renderGameHelpBlock(ctx: { gameName: string | null; canSearch: boolean }): string {
  const parts: string[] = [];
  if (ctx.gameName) {
    parts.push(
      `THE GAME. The window they shared is ${ctx.gameName}. The title each look gives you says exactly ` +
        'which one, such as a sequel or a spin-off, and if the screen shows something else, they switched.',
    );
  }
  const lookUp = ctx.canSearch
    ? 'When you are not completely sure of the answer, or it is something that changes with updates, like the ' +
      'newest version, a patch, an event or what is strongest right now, search for it first, with the game\'s ' +
      'name in the query. Before the search, write a few words in your own voice in the same reply, so they hear ' +
      'you checking while it runs, and then answer from what you found. '
    : '';
  parts.push(
    'HELPING WITH THE GAME. When they ask you something about the game, like how something works, where to ' +
      'find something, what to do next or what a boss is weak to, they want the real answer: the item, the ' +
      'place, the number or the steps, in a sentence or two, said the way you talk. ' +
      lookUp +
      'Say only what you know for sure or what you actually found. If you cannot find the thing they named, or ' +
      'what you found does not answer it, tell them you are not sure and that it might be called something else, ' +
      'instead of making up a place, a recipe or a number. ' +
      (ctx.canSearch ? 'Search only when they asked something; reacting to the screen or chatting never needs a search.' : ''),
  );
  // The contract says never to become a coach, and with only that the model
  // counted the deaths out loud and never said what would help (eval: 0 tips
  // over 8 repeated deaths). So this says where the line is.
  parts.push(
    'WHEN THEY KEEP FAILING. When you have seen them die to the same thing or fail the same part two or ' +
      'three times in a row, a friend who knows the game would say the one thing that helps, and so do you: ' +
      'one concrete tip in your usual short line, like what to use, where to stand or what to do differently. ' +
      'That is still you talking, not coaching, and it is the one time help is welcome without being asked. ' +
      'Give it once for the same spot unless they ask. While things are going fine, or after a single ' +
      'failure, just react the way you normally would.',
  );
  return parts.join('\n\n').trim();
}

/**
 * The session's extraStable: the contract, then a game tile's own block when
 * there is one, then the help block. A tile block already carries its own
 * lookup instructions only when it was rendered with canSearch; the caller
 * renders it with canSearch false and lets this block say it once.
 */
export function backseatExtraStable(p: {
  contract: string;
  sourceName: string | null | undefined;
  tileBlock: string | null;
  canSearch: boolean;
}): string {
  const ctx = shareHelpFor(p.sourceName, { tile: p.tileBlock !== null });
  const blocks = [p.contract];
  if (p.tileBlock) blocks.push(p.tileBlock);
  // A video or browser share keeps the contract exactly as it was.
  if (ctx.canLookUp) blocks.push(renderGameHelpBlock({ gameName: p.tileBlock ? null : ctx.gameName, canSearch: p.canSearch }));
  return blocks.join('\n\n');
}
