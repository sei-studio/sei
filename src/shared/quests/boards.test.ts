import { describe, expect, it } from 'vitest';
import { fleetDone, fleetGame, fourDone, fourGame } from '.';

const four = (moves: string, player: 'r' | 'y' = 'r', left?: 'resign' | 'abandoned') => fourDone({ moves, player, left });
describe('Four in a Row, out of its moves', () => {
  it('sees which way the line runs, and how long it is', () => {
    expect(four('1213121')).toMatchObject({ over: true, won: true, slanted: false, five: false, discs: 4, stopped: false });
    expect(four('172727733434464')).toMatchObject({ won: true, slanted: true, stopped: true, discs: 8 });
    expect(four('716161155454424')).toMatchObject({ won: true, slanted: true });
    expect(four('112244553')).toMatchObject({ won: true, five: true, discs: 5 });
    expect(four('1213121', 'y')).toMatchObject({ won: false, discs: 3 });
  });
  it('stopping their three is taking the open place, and not winning with it', () => {
    // Yellow has 1, 2 and 4 at the bottom, and 3 is open.
    expect(four('7172643', 'r', 'abandoned')!.stopped).toBe(true);
    expect(four('7172645', 'r', 'abandoned')!.stopped).toBe(false);
    // The same place is red's own fourth.
    expect(four('5261734')).toMatchObject({ won: true, stopped: false });
  });
  it('a board counts as lost when nothing helps any more', () => {
    // Yellow has 3, 4 and 5 at the bottom, open on both sides.
    expect(four('737435', 'r', 'resign')!.won).toBe(false);
    // One open place can be closed. When it was not, and it is her turn, it is over; when it was, it is not.
    expect(four('127374', 'r', 'resign')!.won).toBeNull();
    expect(four('1273746', 'r', 'resign')!.won).toBe(false);
    expect(four('1273745', 'r', 'resign')!.won).toBeNull();
    // The player could have four first.
    expect(four('737475', 'r', 'resign')!.won).toBeNull();
    expect(four('14', 'r', 'resign')!.won).toBeNull();
    // Left is not given up.
    expect(four('737435', 'r', 'abandoned')!.won).toBeNull();
  });
  it('believes no end that the moves do not show', () => {
    for (const x of [null, 1, 'x', [], {}, { moves: 7, player: 'r' }, { moves: '', player: 'r' }, { moves: '18', player: 'r' }, { moves: '1213121', player: 'w' }]) expect(fourDone(x)).toBeNull();
    expect(four('12')).toBeNull();
    expect(four('1213121', 'r', 'resign')).toBeNull();
    expect(four('12131213')).toBeNull();
    expect(four('1111111', 'r', 'abandoned')).toBeNull();
    expect(fourDone({ moves: '12', player: 'r', left: 'won' })).toBeNull();
    expect(fourGame([{ column: 0 }, { column: 6 }], 'y', 'resign')).toEqual({ moves: '17', player: 'y', left: 'resign' });
  });
});

describe('Fleet Battle, out of its shots', () => {
  const fleet = (turns: string, left?: 'resign' | 'abandoned', starts: 'player' | 'ai' = 'player') => fleetDone({ starts, turns, left });
  const WIN = '1d,000,11r,000,11s,000,111,000,b11,000,11c';
  it('tells whose shots they were', () => {
    expect(fleet(WIN)).toMatchObject({ over: true, won: true, turns: 6, first: true, three: true, smallest: true, last: false, ships: 5, unhit: true });
    expect(fleet(WIN, undefined, 'ai')).toMatchObject({ won: false, turns: 5, first: false, three: false, smallest: false, ships: 0, unhit: false });
  });
  it('three in a row may go over two turns, and a miss ends them', () => {
    expect(fleet('01,000,110', 'abandoned')!.three).toBe(true);
    expect(fleet('11,000,011', 'abandoned')!.three).toBe(false);
  });
  it('keeps both sides apart', () => {
    const s = (by: 'player' | 'ai', hit: boolean, sunkShip: 'cruiser' | null = null) => ({ by, hit, sunkShip });
    expect(fleetGame([s('ai', false), s('ai', true), s('player', true), s('player', true), s('player', true, 'cruiser'), s('ai', false)], 'resign')).toEqual({ starts: 'ai', turns: '01,11r,0', left: 'resign' });
  });
  it('believes no shots that cannot be', () => {
    for (const x of [null, 1, 'x', [], {}, { starts: 'player', turns: 5 }, { starts: 'she', turns: '0' }, { starts: 'player', turns: '0,,0' }, { starts: 'player', turns: '02' }]) expect(fleetDone(x)).toBeNull();
    // Not over, over too late, over although it was left.
    expect(fleet('1d')).toBeNull();
    expect(fleet(`${WIN},0`)).toBeNull();
    expect(fleet(WIN, 'resign')).toBeNull();
    // Sunk with too few hits, sunk twice, more hits than there are places, more shots than there are cells.
    expect(fleet('d', 'resign')).toBeNull();
    expect(fleet('1d,0,1d', 'resign')).toBeNull();
    expect(fleet('1'.repeat(13), 'resign')).toBeNull();
    expect(fleet('0'.repeat(101), 'resign')).toBeNull();
    expect(fleet('0'.repeat(400), 'resign')).toBeNull();
  });
});
