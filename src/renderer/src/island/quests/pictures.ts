/**
 * The picture of each quest (T904), all pixel drawings. `x`, `y`: the spot it is about, 0 to 1. `zoom`: on the large picture at least this
 * many screen pixels for one of the drawing. Pure besides the files.
 */
import type { Chapter } from '@shared/quests';
import chess from './art/chess.png?url&no-inline';
import draw from './art/draw.png?url&no-inline';
import farmAutumn from './art/farm-autumn.png?url&no-inline';
import farm from './art/farm.png?url&no-inline';
import fleet from './art/fleet.png?url&no-inline';
import four from './art/four.png?url&no-inline';
import islandNight from './art/island-night.png?url&no-inline';
import island from './art/island.png?url&no-inline';
import diamond from './art/mc-diamond.png?url&no-inline';
import dragon from './art/mc-dragon.png?url&no-inline';
import end from './art/mc-end.png?url&no-inline';
import nether from './art/mc-nether.png?url&no-inline';
import pickaxe from './art/mc-pickaxe.png?url&no-inline';
import sleep from './art/mc-sleep.png?url&no-inline';
import tame from './art/mc-tame.png?url&no-inline';
import walk from './art/mc-walk.png?url&no-inline';
import morning from './art/morning.png?url&no-inline';
import night from './art/night.png?url&no-inline';
import roomBlocks from './art/room-blocks.png?url&no-inline';
import roomFarm from './art/room-farm.png?url&no-inline';
import roomSea from './art/room-sea.png?url&no-inline';
import roomSpace from './art/room-space.png?url&no-inline';
import room from './art/room.png?url&no-inline';
import winter from './art/winter.png?url&no-inline';
import type { GroupId } from './model';

export interface Pic {
  src: string;
  w: number;
  h: number;
  x: number;
  y: number;
  zoom: number;
}
const scene = (src: string, x = 0.5, y = 0.6, zoom = 2): Pic => ({ src, w: 480, h: 300, x, y, zoom });
const board = (src: string, x = 0.5, y = 0.5, zoom = 2): Pic => ({ src, w: 420, h: 200, x, y, zoom });
/** A place on the island, in pixels of its picture. */
const spot = (src: string, x: number, y: number, zoom = 2): Pic => ({ src, w: 1040, h: 650, x: x / 1040, y: y / 650, zoom });

const PICS: Readonly<Record<string, Pic>> = {
  'first.write': spot(island, 452, 430), 'first.call': spot(islandNight, 390, 350), 'first.play': spot(island, 820, 380), 'first.backseat': scene(room),
  'first.companion': spot(island, 445, 280), 'first.house': spot(island, 490, 410), 'first.look': spot(island, 530, 130),
  'company.call': spot(island, 390, 350), 'company.world': scene(walk, 0.56, 0.72), 'company.met': scene(night, 0.45, 0.62), 'company.backseat': scene(roomSea),
  'company.three_a_day': spot(islandNight, 452, 430), 'company.five_people': scene(morning, 0.45, 0.62), 'company.full_party': spot(island, 640, 180),
  'days.d3': spot(island, 180, 300), 'days.d7': spot(islandNight, 180, 300), 'days.d14': spot(island, 290, 430), 'days.d30': spot(islandNight, 490, 400),
  'days.d60': spot(island, 710, 440), 'days.d100': spot(islandNight, 600, 470), 'days.d365': spot(island, 310, 130),
  'minecraft.world': scene(walk, 0.56, 0.72), 'minecraft.sleep': scene(sleep), 'minecraft.iron_pick': scene(pickaxe, 0.55, 0.62), 'minecraft.tame': scene(tame, 0.5, 0.7),
  'minecraft.diamond': scene(diamond, 0.5, 0.66), 'minecraft.nether': scene(nether, 0.56, 0.6), 'minecraft.end': scene(end, 0.58, 0.55), 'minecraft.dragon': scene(dragon, 0.5, 0.45),
  'stardew.farm': scene(farm, 0.42, 0.45), 'stardew.season': scene(farmAutumn, 0.42, 0.45),
  'dst.wild': scene(morning, 0.5, 0.6), 'dst.fire': scene(night, 0.5, 0.64), 'dst.machine': scene(morning, 0.78, 0.5), 'dst.meal': scene(night, 0.68, 0.66),
  'dst.winter': scene(winter, 0.5, 0.6), 'dst.back': scene(night, 0.62, 0.3), 'dst.whole_winter': scene(winter, 0.3, 0.5), 'dst.day100': scene(morning, 0.62, 0.35),
  'chess.end': board(chess, 0.5, 0.5), 'chess.win': board(chess, 0.62, 0.22), 'chess.castle': board(chess, 0.52, 0.85), 'chess.queen': board(chess, 0.4, 0.45),
  'chess.black': board(chess, 0.42, 0.2), 'chess.nobody': board(chess, 0.5, 0.6), 'chess.again': board(chess, 0.32, 0.75), 'chess.without_queen': board(chess, 0.68, 0.7),
  'draw.end': board(draw, 0.5, 0.5), 'draw.guess3': board(draw, 0.42, 0.35), 'draw.shown3': board(draw, 0.62, 0.25), 'draw.fast': board(draw, 0.85, 0.5),
  'draw.win': board(draw, 0.4, 0.2), 'draw.riddle': board(draw, 0.3, 0.5), 'draw.all': board(draw, 0.5, 0.7), 'draw.one_line': board(draw, 0.58, 0.55),
  'four.end': board(four, 0.5, 0.55), 'four.win': board(four, 0.5, 0.8), 'four.slanted': board(four, 0.42, 0.65), 'four.revenge': board(four, 0.2, 0.8),
  'four.stop_three': board(four, 0.6, 0.7), 'four.six_discs': board(four, 0.56, 0.15), 'four.twice': board(four, 0.8, 0.8), 'four.full_board': board(four, 0.5, 0.4),
  'fleet.end': board(fleet, 0.5, 0.5), 'fleet.win': board(fleet, 0.38, 0.28), 'fleet.first_shot': board(fleet, 0.45, 0.28), 'fleet.three_hits': board(fleet, 0.36, 0.3),
  'fleet.smallest_first': board(fleet, 0.4, 0.64), 'fleet.last_boats': board(fleet, 0.78, 0.5), 'fleet.one_left': board(fleet, 0.66, 0.76), 'fleet.none_lost': board(fleet, 0.64, 0.18),
  'backseat.new_game': scene(roomSea), 'backseat.come_back': scene(roomFarm), 'backseat.moment': scene(roomSpace), 'backseat.not_a_game': scene(roomSpace, 0.5, 0.4),
  'backseat.talking': scene(room), 'backseat.then_play': scene(roomBlocks), 'backseat.three_games': scene(roomFarm, 0.5, 0.4), 'backseat.ten_games': scene(roomBlocks, 0.5, 0.4),
};
const GROUP_PICS: Record<GroupId, Pic> = { island: spot(island, 520, 330, 1), minecraft: scene(walk, 0.5, 0.6, 1), stardew: scene(farm, 0.42, 0.4, 1), dst: scene(night, 0.48, 0.55, 1), arcade: board(chess, 0.5, 0.5, 1) };
const TITLE_PICS: Partial<Record<Chapter | 'together' | 'all' | 'island', Pic>> = { island: spot(islandNight, 530, 130), together: PICS['company.met'], all: spot(islandNight, 635, 170) };

export const picOf = (quest: string): Pic => PICS[quest] ?? GROUP_PICS.island;
export const hasPic = (quest: string): boolean => quest in PICS;
export const groupPic = (g: GroupId): Pic => GROUP_PICS[g];
export const titlePic = (set: Chapter | 'together' | 'all' | 'island'): Pic => TITLE_PICS[set] ?? picOf(`${set}.end`);
/** Behind the ideas, and when there is nothing left to do. */
export const IDEAS_PIC = scene(room, 0.5, 0.42, 1);
export const EVENING_PIC = spot(islandNight, 520, 330, 1);

/** Sizes a drawing of pixels can be shown in and stay sharp. */
const SCALES = [0.25, 0.5, 1, 2, 3, 4, 5, 6, 8, 10];
/** The picture in a box it fills, with its spot as near to the middle as the edges allow. `small`: as much of it as fits, for a list. */
export function placed(p: Pic, box: { w: number; h: number }, small = false): { w: number; h: number; x: number; y: number; scale: number } {
  const least = Math.max(box.w / p.w, box.h / p.h, small ? 0 : p.zoom);
  const scale = SCALES.find((s) => s >= least - 1e-6) ?? least;
  const w = p.w * scale, h = p.h * scale;
  const at = (size: number, room: number, to: number): number => Math.round(Math.min(0, Math.max(room - size, room / 2 - to * size)));
  return { w, h, x: at(w, box.w, p.x), y: at(h, box.h, p.y), scale };
}
