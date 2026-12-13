import { describe, it, expect } from 'vitest';
import { createPlayerFloor, PHANTOM_AFTER_MS, PLAYER_HOLD_MAX_MS, PLAYER_HOLD_TAIL_MS, TALK_MIN_MS } from './playerFloor';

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

  it('talking() needs the mic open a moment, and never in a noisy room', () => {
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
    f.setSpeaking(true);
    t += 2_000;
    expect(f.talking()).toBe(false);
  });
});
