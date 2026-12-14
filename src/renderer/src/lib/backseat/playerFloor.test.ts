import { describe, it, expect } from 'vitest';
import {
  createPlayerFloor,
  screenLineGivesWay,
  NOISY_TALK_MARGIN_MS,
  NOISY_TALK_MIN_MS,
  PHANTOM_AFTER_MS,
  PLAYER_HOLD_MAX_MS,
  PLAYER_HOLD_TAIL_MS,
  PLAYHEAD_TALK_MIN_MS,
  TALK_MIN_MS,
} from './playerFloor';

describe('playerFloor (261204)', () => {
  it('holds the screen looks while the player talks and for a short tail after', () => {
    let t = 1_000;
    const f = createPlayerFloor(() => t);
    expect(f.holding()).toBe(false);
    f.setSpeaking(true);
    t += 3_000;
    expect(f.holding()).toBe(true);
    f.setSpeaking(false);
    t += PLAYER_HOLD_TAIL_MS - 1;
    expect(f.holding()).toBe(true);
    t += 1;
    expect(f.holding()).toBe(false);
  });

  it('lets go after the cap, so a mic hearing the game cannot mute her', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    f.setSpeaking(true);
    t = PLAYER_HOLD_MAX_MS - 1;
    expect(f.holding()).toBe(true);
    t = PLAYER_HOLD_MAX_MS;
    expect(f.holding()).toBe(false);
    // A repeated "still active" does not restart the clock.
    f.setSpeaking(true);
    expect(f.holding()).toBe(false);
    // And the end of that long stretch adds no tail.
    f.setSpeaking(false);
    expect(f.holding()).toBe(false);
  });

  it('records the player line and ends the tail once it is sent', () => {
    let t = 500;
    const f = createPlayerFloor(() => t);
    expect(f.lastUserLineAt()).toBeNull();
    f.setSpeaking(true);
    t = 2_000;
    f.setSpeaking(false);
    t = 2_400;
    f.noteUserLine();
    expect(f.lastUserLineAt()).toBe(2_400);
    expect(f.holding()).toBe(false);
  });

  it('stops holding for a mic that keeps opening with no words (261213c, QA3 must-fix 1)', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    // Speakers: the mic opens for 1.6 s every 5.5 s and no line ever comes.
    const held: boolean[] = [];
    for (let k = 0; k < 6; k++) {
      t = k * 5_500;
      f.setSpeaking(true);
      t += 800;
      held.push(f.holding());
      t += 800;
      f.setSpeaking(false);
    }
    // The first openings hold (nothing is known yet), then the room is noisy.
    expect(held.slice(0, 2)).toEqual([true, true]);
    expect(held.slice(3)).toEqual([false, false, false]);
    expect(f.noisy()).toBe(true);
  });

  it('a junk transcript counts as no words at once, and ends the tail', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    for (let k = 0; k < 2; k++) {
      f.setSpeaking(true);
      t += 1_000;
      f.setSpeaking(false);
      expect(f.holding()).toBe(true);
      f.noteNoWords();
      expect(f.holding()).toBe(false);
      t += 1_000;
    }
    expect(f.noisy()).toBe(true);
  });

  it('a room where the openings are the player talking stays quiet for them', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    for (let k = 0; k < 4; k++) {
      t = k * 8_000;
      f.setSpeaking(true);
      t += 2_000;
      expect(f.holding()).toBe(true);
      f.setSpeaking(false);
      t += 1_200;
      f.noteUserLine();
    }
    t += PHANTOM_AFTER_MS * 2;
    expect(f.noisy()).toBe(false);
  });

  it('talking() needs the mic open a moment, and in a noisy room longer than its blips', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    f.setSpeaking(true);
    t += TALK_MIN_MS - 1;
    expect(f.talking()).toBe(false);
    t += 1;
    expect(f.talking()).toBe(true);
    f.setSpeaking(false);
    expect(f.talking()).toBe(false);
    f.noteNoWords();
    t += 1_000;
    f.setSpeaking(true);
    t += 1_000;
    f.setSpeaking(false);
    f.noteNoWords();
    expect(f.noisy()).toBe(true);
    // A third opening as long as the blips is not the player...
    f.setSpeaking(true);
    t += 1_000;
    expect(f.talking()).toBe(false);
    // ...one that runs past the bar is (261213d, QA4 must-fix 1).
    t += Math.max(NOISY_TALK_MIN_MS, 1_000 + NOISY_TALK_MARGIN_MS) - 1_000;
    expect(f.talking()).toBe(true);
  });

  it('a real sentence keeps the floor in a room squad chat made noisy (261213d, QA4 q11)', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    // Squad chat: 1.2 s openings every ~4.5 s, no words.
    for (const at of [4_000, 8_500, 13_000, 17_500, 22_000, 25_500]) {
      t = at;
      f.setSpeaking(true);
      t += 1_200;
      f.setSpeaking(false);
    }
    t = 28_800;
    expect(f.noisy()).toBe(true);
    // "okay I'm going left, I'll flank them through the building, cover me"
    f.setSpeaking(true);
    t += 600;
    expect(f.holding()).toBe(false); // too early to tell from a blip
    t += 1_000;
    expect(f.holding()).toBe(true);
    expect(f.talking()).toBe(true);
    t = 34_400;
    f.setSpeaking(false);
    // Its words are still being transcribed: the floor and the pending line.
    t += 500;
    expect(f.holding()).toBe(true);
    expect(f.awaitingLine()).toBe(true);
    f.noteUserLine();
    expect(f.awaitingLine()).toBe(false);
    // And a blip after it still holds nothing, nor leaves a tail.
    t = 36_000;
    f.setSpeaking(true);
    t += 1_200;
    expect(f.holding()).toBe(false);
    f.setSpeaking(false);
    expect(f.holding()).toBe(false);
    expect(f.awaitingLine()).toBe(false);
  });

  it('a mic that bleeds long stretches raises the bar with them, so it still cannot mute her', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    for (let k = 0; k < 4; k++) {
      t = k * 7_000;
      f.setSpeaking(true);
      t += 4_000;
      f.setSpeaking(false);
      t += 100;
      f.noteNoWords();
    }
    t = 28_000;
    f.setSpeaking(true);
    t += 4_000;
    expect(f.holding()).toBe(false);
    t += 400;
    expect(f.holding()).toBe(true);
  });

  it('gives way sooner at the playhead than at arrival (261213d)', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    f.setSpeaking(true);
    t += PLAYHEAD_TALK_MIN_MS;
    expect(f.talking()).toBe(false);
    expect(f.talking(PLAYHEAD_TALK_MIN_MS)).toBe(true);
  });

  it('a screen line gives way while the finished sentence is transcribed: no double reply (261213d, QA4 q11)', () => {
    let t = 0;
    const f = createPlayerFloor(() => t);
    // "oh nice got him, did you see that shot": 45.0-49.0; the kill line
    // arrives at 49.5, before their line is out at 50.5.
    t = 45_000;
    f.setSpeaking(true);
    t = 46_000;
    expect(screenLineGivesWay(f, 'arrival')).toBe(true);
    t = 49_000;
    f.setSpeaking(false);
    t = 49_500;
    expect(screenLineGivesWay(f, 'arrival')).toBe(true);
    t = 50_500;
    f.noteUserLine();
    // After their line the stale gate's own rule (frame older than it) applies.
    expect(screenLineGivesWay(f, 'playhead')).toBe(false);
  });

  it('a knock line at the playhead gives way to the player starting to react (261213d, QA4 q10)', () => {
    let t = 24_000;
    const f = createPlayerFloor(() => t);
    f.setSpeaking(true);
    t = 24_450;
    expect(screenLineGivesWay(f, 'arrival')).toBe(false);
    expect(screenLineGivesWay(f, 'playhead')).toBe(true);
  });
});

describe('playheadHoldMs (261214, QA6 fix-next 6)', () => {
  it('holds a line while the mic has been open under the playhead bar, then lets the bar decide', async () => {
    const { playheadHoldMs, PLAYHEAD_HOLD_STEP_MS } = await import('./playerFloor');
    let t = 10_000;
    const f = createPlayerFloor(() => t);
    expect(playheadHoldMs(f)).toBe(0);
    f.setSpeaking(true);
    t += 100;
    expect(playheadHoldMs(f)).toBe(PLAYHEAD_TALK_MIN_MS - 100 + PLAYHEAD_HOLD_STEP_MS);
    // Once the hold is over the bar answers: they are talking, the line gives way.
    t += playheadHoldMs(f);
    expect(playheadHoldMs(f)).toBe(0);
    expect(screenLineGivesWay(f, 'playhead')).toBe(true);
  });

  it('holds nothing in a noisy room, where bare voice activity is not the player', async () => {
    const { playheadHoldMs } = await import('./playerFloor');
    let t = 0;
    const f = createPlayerFloor(() => t);
    for (let k = 0; k < 2; k++) {
      f.setSpeaking(true);
      t += 1_000;
      f.setSpeaking(false);
      f.noteNoWords();
      t += 1_000;
    }
    expect(f.noisy()).toBe(true);
    f.setSpeaking(true);
    t += 50;
    expect(playheadHoldMs(f)).toBe(0);
  });
});
