/**
 * "Already works in Sei" lookup for the Suggest-a-game form (261109, T379).
 *
 * Players kept typing "roblox" into Suggest a game while the Roblox tile sat
 * one row above it. The form now checks what was typed against OUR catalog
 * (GAME_CATALOG, which already carries BACKSEAT_GAMES) and offers the game
 * we have. This is a lookup of catalog names and aliases, nothing more: it
 * never reads chat and never decides what a companion says.
 *
 * Matching is case, accent, apostrophe and spacing insensitive, on whole
 * words: "ROBLOX", "stardewvalley", "Mine craft" and "dont starve" all match,
 * "drawing" does not match "Draw!". Aliases in a script without spaces
 * (Chinese, Japanese) match anywhere in the text. When several games are
 * named, the one named first wins.
 *
 * When nothing matches exactly, a small slip in a longer name still counts:
 * "robox", "don't stave together" (261230). Short names (Chess, DST) stay exact.
 *
 * A backseat game with a lookup (Roblox) also hands back what is left of the
 * text as `query`, so "Roblox Forsaken" opens the Roblox pick step searching
 * for "Forsaken". Any Roblox experience counts as Roblox, so only the word
 * "Roblox" (or an alias) is needed.
 */

import { GAME_CATALOG } from './games';
import { backseatGame } from './backseatGames';
import { WATCH_GAMES, type WatchGame } from './watchGames';

export interface KnownGameMatch {
  /** Catalog id ('roblox', 'minecraft'): what the hint opens and analytics send. */
  gameId: string;
  /** Proper name for the hint line ("Roblox", not "Roblox (Backseat)"). */
  name: string;
  backseat: boolean;
  /** The rest of the text, as typed, for a backseat game with a search. */
  query?: string;
}

/**
 * Names that start with one of ours but are a different game: "Minecraft
 * Dungeons" is not the Minecraft we join, and Bedrock / Pocket Edition is the
 * version Sei cannot join (LAN Java only). Keyed by game id; each entry is
 * the normalized word that follows the match.
 */
const DIFFERENT_GAME_AFTER: Record<string, readonly string[]> = {
  minecraft: ['dungeons', 'legends', 'story', 'earth', 'bedrock', 'pe', 'pocket', 'education'],
};

/** Words around an experience name that are not part of it ("forsaken ON roblox"). */
const FILLER = new Set([
  'a', 'an', 'and', 'by', 'experience', 'for', 'from', 'game', 'games', 'in', 'of', 'on',
  'play', 'playing', 'please', 'the', 'with',
]);

/** Longest remainder still treated as an experience name, in words. */
const MAX_QUERY_WORDS = 6;

/** Lowercase, accents and apostrophes off: the comparison form of one word. */
function normWord(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’]/g, '')
    .toLowerCase();
}

/** Every word with its place in the original text. */
function words(text: string): Array<{ w: string; start: number; end: number }> {
  const out: Array<{ w: string; start: number; end: number }> = [];
  for (const m of text.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    const w = normWord(m[0]);
    if (w) out.push({ w, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** The comparison form of a whole name: its words run together. */
function compact(name: string): string {
  return words(name)
    .map((t) => t.w)
    .join('');
}

/** Scripts written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

interface Key {
  gameId: string;
  compact: string;
  noSpaces: boolean;
}

let KEYS: Key[] | null = null;

function keys(): Key[] {
  if (KEYS) return KEYS;
  KEYS = [];
  for (const g of GAME_CATALOG) {
    if (!g.available) continue;
    for (const n of [g.name, ...(g.aliases ?? [])]) {
      const c = compact(n);
      if (c) KEYS.push({ gameId: g.id, compact: c, noSpaces: NO_SPACES.test(n) });
    }
  }
  return KEYS;
}

/** How many slips a name of this length may have and still be that name. */
function slipsAllowed(len: number): number {
  return len >= 14 ? 2 : len >= 6 ? 1 : 0;
}

/** Letters to add, drop, change or swap with their neighbour to get from a to b. */
function slips(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

interface Hit {
  gameId: string;
  /** The words of the name, or -1 inside a script without spaces. */
  from: number;
  to: number;
  at: number;
}

/**
 * The first of `list` the words name: spelled right, else with a slip or two.
 * `other` says when the words around a name make it a different game, and
 * `counts` whether a slip is one (`typed`, `name`).
 */
function findGame(
  toks: ReadonlyArray<{ w: string }>,
  list: readonly Key[],
  other: (gameId: string, next: string | undefined, prev: string | undefined) => boolean,
  counts: (typed: string, name: string) => boolean = () => true,
): Hit | null {
  const joined = toks.map((t) => t.w).join('');
  let best: Hit | null = null;
  const better = (gameId: string, from: number, to: number, at: number): void => {
    if (!best || at < best.at || (at === best.at && to - from > best.to - best.from)) {
      best = { gameId, from, to, at };
    }
  };

  for (const k of list) {
    if (k.noSpaces) {
      const i = joined.indexOf(k.compact);
      // No word span to cut out of a run of hanzi or kana, so no query.
      if (i >= 0) better(k.gameId, -1, -1, i);
      continue;
    }
    let offset = 0;
    for (let i = 0; i < toks.length; i++) {
      // Run words together until they spell the key or stop being a prefix
      // of it: "mine craft" -> "minecraft", but "drawing" never equals "draw".
      let acc = '';
      for (let j = i; j < toks.length; j++) {
        acc += toks[j].w;
        if (!k.compact.startsWith(acc)) break;
        if (acc === k.compact) {
          if (!other(k.gameId, toks[j + 1]?.w, toks[i - 1]?.w)) better(k.gameId, i, j, offset);
          break;
        }
      }
      offset += toks[i].w.length;
    }
  }

  // Nothing spelled right: the same whole words, with a slip or two. The first
  // letter has to be right, which keeps other games out.
  if (!best) {
    for (const k of list) {
      const allowed = k.noSpaces ? 0 : slipsAllowed(k.compact.length);
      if (!allowed) continue;
      let offset = 0;
      for (let i = 0; i < toks.length; i++) {
        let acc = '';
        for (let j = i; j < toks.length && toks[i].w[0] === k.compact[0]; j++) {
          acc += toks[j].w;
          if (acc.length > k.compact.length + allowed) break;
          if (acc.length < k.compact.length - allowed || slips(acc, k.compact) > allowed) continue;
          if (!counts(acc, k.compact)) continue;
          if (!other(k.gameId, toks[j + 1]?.w, toks[i - 1]?.w)) better(k.gameId, i, j, offset);
        }
        offset += toks[i].w.length;
      }
    }
  }
  return best;
}

/**
 * The catalog game the text names, or null. `text` is the form's free text;
 * nothing here leaves the renderer.
 */
export function matchKnownGame(text: string): KnownGameMatch | null {
  const toks = words(text);
  const hit = findGame(toks, keys(), (id, next) => !!next && !!DIFFERENT_GAME_AFTER[id]?.includes(next));
  if (!hit) return null;
  const entry = GAME_CATALOG.find((g) => g.id === hit.gameId);
  if (!entry) return null;
  const bs = entry.backseat ? backseatGame(entry.id) : undefined;
  const match: KnownGameMatch = {
    gameId: entry.id,
    name: bs?.name ?? entry.name,
    backseat: !!entry.backseat,
  };
  if (bs?.lookup && hit.from >= 0) {
    const query = experienceQuery(text, toks, hit.from, hit.to);
    if (query) match.query = query;
  }
  return match;
}

let WATCH_KEYS: Key[] | null = null;
const digits = (s: string): string => s.replace(/\D/g, '');
/** Not "i": that is a word far more often than a sequel. */
const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
/** The words with sequel numbers in digits, so "Dota II" is "Dota 2" and "III" is never a slip for "IV". */
const numbered = (text: string): Array<{ w: string }> => words(text).map((t) => ({ w: ROMAN[t.w] ?? t.w }));

/**
 * The game of WATCH_GAMES the text names, or null (261231): not in our catalog,
 * but your companion can watch it. A number is never a slip and never left
 * over, in digits or in roman: "Counter-Strike 1.6", "Valheim II" and "Hearts
 * of Iron III" are not the games on the list.
 */
export function matchWatchGame(text: string): WatchGame | null {
  WATCH_KEYS ??= WATCH_GAMES.flatMap((g) =>
    [g.name, ...(g.aliases ?? [])].map((n) => ({
      gameId: g.id,
      compact: numbered(n).map((t) => t.w).join(''),
      noSpaces: false,
    })),
  );
  const game = (id: string): WatchGame | undefined => WATCH_GAMES.find((g) => g.id === id);
  const hit = findGame(
    numbered(text),
    WATCH_KEYS,
    (id, next = '', prev = '') =>
      /^\d/.test(next) || !!game(id)?.otherGameAfter?.includes(next) || !!game(id)?.otherGameBefore?.includes(prev),
    (typed, name) => digits(typed) === digits(name),
  );
  return (hit && game(hit.gameId)) ?? null;
}

/**
 * What is left once the game's own name is cut out: the words on the longer
 * side of it, filler trimmed from both ends, as the player typed them
 * ("Roblox: Grow a Garden" -> "Grow a Garden"). Nothing when it is empty or
 * reads like a sentence rather than a name.
 */
function experienceQuery(
  text: string,
  toks: Array<{ w: string; start: number; end: number }>,
  from: number,
  to: number,
): string | undefined {
  const before = toks.slice(0, from);
  const after = toks.slice(to + 1);
  let side = after.length >= before.length ? after : before;
  while (side.length && FILLER.has(side[0].w)) side = side.slice(1);
  while (side.length && FILLER.has(side[side.length - 1].w)) side = side.slice(0, -1);
  if (!side.length || side.length > MAX_QUERY_WORDS) return undefined;
  return text.slice(side[0].start, side[side.length - 1].end);
}
