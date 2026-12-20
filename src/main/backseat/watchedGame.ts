/**
 * Which game a Watch-together share is showing, as a CLOSED id (261031, T278,
 * PostHog audit fix 5).
 *
 * 93% of Watch-together hours carried no `game`: only a share started from a
 * game tile (Roblox) knew one. The OS already knows the shared window's title
 * (the picked source's name, and the renderer's shareLabel re-read on every
 * tick), so the title is matched against a fixed list of well-known games.
 * The title itself never leaves the machine: analytics gets an id from the
 * list below or a coarse kind (`video`, `browser`, `other`).
 *
 * Pure, no electron: watchedGame.test.ts.
 */

export type WatchedKind = 'game' | 'video' | 'browser' | 'other' | 'unknown';

export interface WatchedClass {
  kind: WatchedKind;
  /** Set when kind is 'game'. */
  game?: string;
}

/**
 * id → title pattern → the game's proper name (for the companion's prompt,
 * 261220), matched against the normalized title (lower case, ™ ®
 * stripped, whitespace collapsed). Word-bounded so a game's name inside an
 * unrelated title ("rust - visual studio code") needs the anchored forms.
 * Order matters only where one name contains another (minecraft dungeons
 * before minecraft).
 */
const GAMES: ReadonlyArray<[string, RegExp, string]> = [
  ['minecraft_dungeons', /\bminecraft dungeons\b/, 'Minecraft Dungeons'],
  ['minecraft', /^minecraft\b|\bminecraft\* ?\d|\bminecraft (java|bedrock|launcher)\b/, 'Minecraft'],
  ['roblox', /^roblox\b/, 'Roblox'],
  ['fortnite', /^fortnite\b/, 'Fortnite'],
  ['valorant', /^valorant\b/, 'Valorant'],
  ['league_of_legends', /\bleague of legends\b/, 'League of Legends'],
  ['counter_strike', /\bcounter-strike\b|^cs2$/, 'Counter-Strike 2'],
  ['dota_2', /^dota 2\b/, 'Dota 2'],
  ['apex_legends', /^apex legends\b/, 'Apex Legends'],
  ['overwatch', /^overwatch\b/, 'Overwatch'],
  ['marvel_rivals', /^marvel rivals\b/, 'Marvel Rivals'],
  ['genshin_impact', /^genshin impact\b|^原神$/, 'Genshin Impact'],
  ['honkai_star_rail', /^honkai: star rail\b|^崩坏：星穹铁道$/, 'Honkai: Star Rail'],
  ['zenless_zone_zero', /^zenless zone zero\b|^绝区零$/, 'Zenless Zone Zero'],
  ['wuthering_waves', /^wuthering waves\b|^鸣潮$/, 'Wuthering Waves'],
  ['rocket_league', /^rocket league\b/, 'Rocket League'],
  ['pubg', /^pubg\b|\bplayerunknown's battlegrounds\b/, 'PUBG: Battlegrounds'],
  ['call_of_duty', /^call of duty\b/, 'Call of Duty'],
  ['rainbow_six_siege', /\brainbow six\b/, 'Rainbow Six Siege'],
  ['destiny_2', /^destiny 2\b/, 'Destiny 2'],
  ['the_finals', /^the finals\b/, 'The Finals'],
  ['deadlock', /^deadlock$/, 'Deadlock'],
  ['helldivers_2', /^helldivers 2\b|^helldivers™ 2/, 'Helldivers 2'],
  ['elden_ring', /^elden ring\b/, 'Elden Ring'],
  ['baldurs_gate_3', /^baldur's gate 3\b/, "Baldur's Gate 3"],
  ['cyberpunk_2077', /^cyberpunk 2077\b/, 'Cyberpunk 2077'],
  ['gta_v', /^grand theft auto v\b/, 'Grand Theft Auto V'],
  ['red_dead_redemption_2', /^red dead redemption 2\b/, 'Red Dead Redemption 2'],
  ['the_sims_4', /^the sims 4\b/, 'The Sims 4'],
  ['stardew_valley', /^stardew valley\b/, 'Stardew Valley'],
  ['dont_starve_together', /^don't starve together\b/, "Don't Starve Together"],
  ['terraria', /^terraria\b/, 'Terraria'],
  ['valheim', /^valheim\b/, 'Valheim'],
  ['palworld', /^palworld\b/, 'Palworld'],
  ['rust', /^rust$/, 'Rust'],
  ['ark', /^ark: survival (ascended|evolved)\b/, 'ARK: Survival'],
  ['satisfactory', /^satisfactory\b/, 'Satisfactory'],
  ['factorio', /^factorio\b/, 'Factorio'],
  ['rimworld', /^rimworld\b/, 'RimWorld'],
  ['subnautica', /^subnautica\b/, 'Subnautica'],
  ['lethal_company', /^lethal company\b/, 'Lethal Company'],
  ['repo', /^r\.e\.p\.o\.?$/, 'R.E.P.O.'],
  ['phasmophobia', /^phasmophobia\b/, 'Phasmophobia'],
  ['content_warning', /^content warning\b/, 'Content Warning'],
  ['among_us', /^among us\b/, 'Among Us'],
  ['dead_by_daylight', /^dead ?by ?daylight\b/, 'Dead by Daylight'],
  ['fall_guys', /^fall guys\b/, 'Fall Guys'],
  ['sea_of_thieves', /^sea of thieves\b/, 'Sea of Thieves'],
  ['warframe', /^warframe\b/, 'Warframe'],
  ['escape_from_tarkov', /^escape ?from ?tarkov\b/, 'Escape from Tarkov'],
  ['world_of_warcraft', /^world of warcraft\b/, 'World of Warcraft'],
  ['final_fantasy_xiv', /^final fantasy xiv\b/, 'Final Fantasy XIV'],
  ['path_of_exile', /^path of exile\b/, 'Path of Exile'],
  ['diablo', /^diablo (iv|iii|immortal)\b/, 'Diablo'],
  ['hearthstone', /^hearthstone\b/, 'Hearthstone'],
  ['monster_hunter', /^monster hunter\b/, 'Monster Hunter'],
  ['hollow_knight', /^hollow knight\b/, 'Hollow Knight'],
  ['hades', /^hades( ii)?$/, 'Hades'],
  ['hogwarts_legacy', /^hogwarts legacy\b/, 'Hogwarts Legacy'],
  ['black_myth_wukong', /^black myth: wukong\b/, 'Black Myth: Wukong'],
  ['geometry_dash', /^geometry dash\b/, 'Geometry Dash'],
  ['osu', /^osu!/, 'osu!'],
  ['the_binding_of_isaac', /\bbinding of isaac\b/, 'The Binding of Isaac'],
  ['cult_of_the_lamb', /^cult of the lamb\b/, 'Cult of the Lamb'],
  ['slay_the_spire', /^slay the spire\b/, 'Slay the Spire'],
  ['balatro', /^balatro\b/, 'Balatro'],
  ['euro_truck_simulator_2', /^euro truck simulator 2\b/, 'Euro Truck Simulator 2'],
  ['pokemon', /\bpok[eé]mon\b/, 'Pokemon'],
];

/** Video services: a film or a stream, whatever app or tab plays it. */
const VIDEO = /\b(youtube|netflix|twitch|disney\+|prime video|crunchyroll|plex|hulu|hbo max|vlc media player|bilibili)\b/;

/** Browser names in a title (same list as shared/backseatGames BROWSER_TITLE). */
const BROWSER = /\b(chrome|chromium|safari|firefox|edge|opera|brave|arc|vivaldi)\b/;

/** Generic whole-screen source names: not a title at all. */
const SCREEN_SOURCE = /^(entire screen|screen \d+|display \d+|built-in.*display|整个屏幕|屏幕 ?\d+)$/;

export function normalizeTitle(title: string): string {
  return title
    .replace(/[™®©]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Classify one window title. null / empty / a bare screen name → 'unknown'. */
export function classifyWatched(title: string | null | undefined): WatchedClass {
  const t = normalizeTitle(title ?? '');
  if (!t || SCREEN_SOURCE.test(t)) return { kind: 'unknown' };
  if (VIDEO.test(t)) return { kind: 'video' };
  const browser = BROWSER.test(t);
  if (!browser) {
    for (const [id, re] of GAMES) if (re.test(t)) return { kind: 'game', game: id };
  }
  return { kind: browser ? 'browser' : 'other' };
}

/** Every id the classifier can return, for tests and dashboards. */
export const WATCHED_GAME_IDS: readonly string[] = GAMES.map(([id]) => id);

/**
 * The proper name of a game id from the list above ("Path of Exile"), or null.
 * 261220: an ordinary share of a known game names it in the companion's
 * prompt (gameHelp.ts), so a lookup carries the right game. Only these fixed
 * names ever reach the prompt, never the window title itself.
 */
export function watchedGameName(id: string | null | undefined): string | null {
  if (!id) return null;
  return GAMES.find(([g]) => g === id)?.[2] ?? null;
}

/**
 * What one session watched: counts per class across its labels, so the
 * session-level answer is the most frequent one (a share that sat on the
 * launcher for ten seconds and on the game for an hour is the game).
 */
export class WatchedTally {
  private readonly counts = new Map<string, number>();

  note(title: string | null | undefined): void {
    const c = classifyWatched(title);
    if (c.kind === 'unknown') return;
    const key = c.kind === 'game' ? `game:${c.game}` : c.kind;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  /** The most frequent class; a game beats a tie. 'unknown' when nothing was seen. */
  top(): WatchedClass {
    let best: string | null = null;
    let bestN = 0;
    for (const [key, n] of this.counts) {
      if (n > bestN || (n === bestN && key.startsWith('game:') && !best?.startsWith('game:'))) {
        best = key;
        bestN = n;
      }
    }
    if (!best) return { kind: 'unknown' };
    if (best.startsWith('game:')) return { kind: 'game', game: best.slice(5) };
    return { kind: best as WatchedKind };
  }
}

/** Analytics props: `game` (tile id wins, else the detected id) + `watched_kind` + `game_source`. */
export function watchedProps(tileGameId: string | null, watched: WatchedClass): Record<string, string> {
  if (tileGameId) return { game: tileGameId, game_source: 'tile', watched_kind: 'game' };
  if (watched.kind === 'game' && watched.game) return { game: watched.game, game_source: 'title', watched_kind: 'game' };
  return { watched_kind: watched.kind };
}
