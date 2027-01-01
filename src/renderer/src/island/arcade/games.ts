/**
 * Our own games, in the order of the machine's buttons (T904). A new one is one entry here with its two pictures, both pixel drawings:
 * `screen` 560 x 134, `small` 70 x 52. `mid`: which part of the small one a low button shows, 0 is the top.
 * Only the games of this build (shared/games.ts) are on the machine.
 */
import { GAMES, type GameDef } from '../../lib/games';
import chess from './art/chess.png?url&no-inline';
import chessSmall from './art/chess-small.png?url&no-inline';
import draw from './art/draw.png?url&no-inline';
import drawSmall from './art/draw-small.png?url&no-inline';
import fleet from './art/fleet.png?url&no-inline';
import fleetSmall from './art/fleet-small.png?url&no-inline';
import four from './art/four.png?url&no-inline';
import fourSmall from './art/four-small.png?url&no-inline';

const OURS = [
  { id: 'chess', screen: chess, small: chessSmall, mid: 0.25 },
  { id: 'draw', screen: draw, small: drawSmall, mid: 0.12 },
  { id: 'CONNECT4', screen: four, small: fourSmall, mid: 0.65 },
  { id: 'BATTLESHIP', screen: fleet, small: fleetSmall, mid: 0 },
];

export interface ArcadeGame {
  def: GameDef;
  screen: string;
  small: string;
  mid: number;
}

export const ARCADE: ArcadeGame[] = OURS.flatMap(({ id, ...art }) => {
  const def = GAMES.find((g) => g.id === id && g.available);
  return def ? [{ def, ...art }] : [];
});
