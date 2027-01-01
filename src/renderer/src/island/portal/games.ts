/**
 * The games behind the Portal (T904): every one a companion joins in its own window (shared/games.ts), and "Any other game", which is
 * Backseat. A new one shows up by itself; its focus point here keeps the logo in the picture.
 */
import { isBackseatGameId } from '@shared/backseatGames';
import { isBotGame } from '../../lib/gameLaunch';
import { GAMES, type GameDef } from '../../lib/games';

/** CSS object-position: what has to stay in the picture. */
const FOCUS: Record<string, string> = { minecraft: '50% 40%', stardew: '38% 14%', dontstarve: '50% 45%' };

export interface PortalGame {
  id: string;
  name: string;
  image: string | undefined;
  at: string;
}

export const ANY_OTHER = 'backseat';
export const PORTAL: PortalGame[] = [
  ...GAMES.filter((g) => g.available && isBotGame(g.id)).map((g) => ({ id: g.id, name: g.name, image: g.image, at: FOCUS[g.id] ?? '50% 50%' })),
  { id: ANY_OTHER, name: 'Any other game', image: './img/game-roblox.jpg', at: '72% 50%' },
];
/** Played with Backseat too, with steps of their own before it (Roblox): quiet buttons on the page of "Any other game". */
export const WITH_STEPS: GameDef[] = GAMES.filter((g) => g.available && isBackseatGameId(g.id));
