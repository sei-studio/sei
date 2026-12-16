import { describe, it, expect, vi } from 'vitest';
import { createStaleGate, QUEUED_LINE_MAX_AGE_MS } from './staleGate';
import { BUFFER_MS, STALE_LINE_AGE_MS, STALE_SCENE_DELTA, staleLineVerdict } from '../../../../shared/backseatIpc';

describe('staleLineVerdict (261010)', () => {
  it('always plays a young line, however much the screen moved', () => {
    expect(staleLineVerdict(STALE_LINE_AGE_MS - 1, 1)).toBe(false);
  });
  it('drops an old line only when the screen moved a lot', () => {
    expect(staleLineVerdict(STALE_LINE_AGE_MS, STALE_SCENE_DELTA)).toBe(true);
    expect(staleLineVerdict(STALE_LINE_AGE_MS + 3000, STALE_SCENE_DELTA - 0.01)).toBe(false);
  });
  it('with nothing to compare, drops only a line older than the whole history', () => {
    expect(staleLineVerdict(STALE_LINE_AGE_MS + 1000, null)).toBe(false);
    expect(staleLineVerdict(BUFFER_MS, null)).toBe(true);
  });
  it('sits above what normal play does in five seconds (replay p50 0.19-0.26)', () => {
    expect(STALE_SCENE_DELTA).toBeGreaterThan(0.3);
  });
});

describe('createStaleGate (261010)', () => {
  it('compares against the line frame and logs each drop', () => {
    const log = vi.fn();
    const sceneChangeSince = vi.fn(() => 0.5);
    let now = 10_000;
    const gate = createStaleGate('that ladder looks fun', 4_000, { sceneChangeSince, now: () => now, log });
    expect(gate('arrival')).toBe(true);
    expect(sceneChangeSince).toHaveBeenCalledWith(4_000);
    expect(log.mock.calls[0][0]).toMatch(/stale line dropped at arrival: 6\.0s after its frame, scene change 0\.50/);
    now = 6_000;
    expect(gate('playhead')).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('createStaleGate: the player spoke since the frame (261204)', () => {
  it('drops a screen line whose frame is older than the player newest line, young or not', () => {
    const log = vi.fn();
    let spokeAt: number | null = null;
    const gate = createStaleGate('that hallway is creepy', 9_000, {
      sceneChangeSince: () => 0,
      userSpokeAt: () => spokeAt,
      now: () => 10_000,
      log,
    });
    // Young, still screen, nobody spoke: plays.
    expect(gate('arrival')).toBe(false);
    // The player sent a line after the frame was taken: their answer goes first.
    spokeAt = 9_500;
    expect(gate('playhead')).toBe(true);
    expect(log.mock.calls[0][0]).toMatch(/line dropped at playhead: the player spoke 0\.5s after its frame/);
  });

  it('keeps a line written from a frame taken after the player spoke', () => {
    const gate = createStaleGate('nice shot', 9_000, {
      sceneChangeSince: () => 0,
      userSpokeAt: () => 8_000,
      now: () => 10_000,
      log: () => {},
    });
    expect(gate('arrival')).toBe(false);
  });

  it('drops a screen line that would start while the player is talking (261213b)', () => {
    const log = vi.fn();
    let talking = true;
    const gate = createStaleGate('nice, a sword', 9_000, {
      sceneChangeSince: () => 0,
      now: () => 10_000,
      playerHasFloor: () => talking,
      log,
    });
    expect(gate('playhead')).toBe(true);
    expect(log.mock.calls[0][0]).toMatch(/line dropped at playhead: the player is talking/);
    talking = false;
    expect(gate('playhead')).toBe(false);
  });

  it('asks the floor with the moment it is checked at (261213d: the playhead gives way sooner)', () => {
    const asked: string[] = [];
    const gate = createStaleGate('nice, a sword', 9_000, {
      sceneChangeSince: () => 0,
      now: () => 10_000,
      playerHasFloor: (when) => {
        asked.push(when);
        return when === 'playhead';
      },
      log: () => {},
    });
    expect(gate('arrival')).toBe(false);
    expect(gate('playhead')).toBe(true);
    expect(asked).toEqual(['arrival', 'playhead']);
  });
});

describe('createStaleGate: a line that waited too long to start (261213e, QA5 should-fix 5)', () => {
  it('drops a screen line whose frame is 6 s old before any of it played, even on a still screen', () => {
    const log = vi.fn();
    let now = 50_000;
    const at = now - QUEUED_LINE_MAX_AGE_MS - 100;
    const gate = createStaleGate('that keycard was a trap', at, { sceneChangeSince: () => 0, now: () => now, log });
    expect(gate('playhead')).toBe(true);
    expect(log.mock.calls[0][0]).toMatch(/before any of it played/);
    now = at + QUEUED_LINE_MAX_AGE_MS - 500;
    expect(gate('playhead')).toBe(false);
  });

  it('lets a line that has started finish: its later parts share its frame time', () => {
    let now = 80_000;
    const at = now - 3_000;
    const first = createStaleGate('first part.', at, { sceneChangeSince: () => 0, now: () => now, log: () => {} });
    expect(first('playhead')).toBe(false);
    now = at + QUEUED_LINE_MAX_AGE_MS + 2_000;
    const second = createStaleGate('second part.', at, { sceneChangeSince: () => 0, now: () => now, log: () => {} });
    expect(second('arrival')).toBe(false);
    expect(second('playhead')).toBe(false);
  });
});

describe('createStaleGate: a stalled or change-only source (261213e r5)', () => {
  it('keeps an old-framed line while no newer frame has come in, drops it once one has', () => {
    let now = 120_000;
    const at = now - QUEUED_LINE_MAX_AGE_MS - 3_000;
    let newest: number | null = at + 200;
    const gate = createStaleGate('paused, good', at, {
      sceneChangeSince: () => 0,
      newestFrameAt: () => newest,
      now: () => now,
      log: () => {},
    });
    expect(gate('arrival')).toBe(false);
    newest = now - 100;
    now += 10;
    const later = createStaleGate('paused again', at - 1, {
      sceneChangeSince: () => 0,
      newestFrameAt: () => newest,
      now: () => now,
      log: () => {},
    });
    expect(later('arrival')).toBe(true);
  });
});

describe('createStaleGate: the mic just opened (261214, QA6 fix-next 6)', () => {
  it('holds an unstarted line at the playhead, then drops it once the player is talking', async () => {
    const { createPlayerFloor, playheadHoldMs, screenLineGivesWay } = await import('./playerFloor');
    let t = 50_000;
    const floor = createPlayerFloor(() => t);
    const log = vi.fn();
    const gate = createStaleGate('round won, nice!', t - 1_500, {
      sceneChangeSince: () => 0,
      playerHasFloor: (when) => screenLineGivesWay(floor, when),
      playerHoldMs: () => playheadHoldMs(floor),
      now: () => t,
      log,
    });
    // QA6 teamfeed: the line reached the playhead 0.1 s after the mic opened.
    floor.setSpeaking(true);
    t += 100;
    const hold = gate('playhead');
    expect(typeof hold).toBe('number');
    expect(hold as number).toBeGreaterThan(0);
    expect(log.mock.calls.at(-1)![0]).toMatch(/held at playhead/);
    t += hold as number;
    expect(gate('playhead')).toBe(true);
    expect(log.mock.calls.at(-1)![0]).toMatch(/the player is talking/);
  });

  it('plays it after the hold when the mic closed again (a cough, a click)', async () => {
    const { createPlayerFloor, playheadHoldMs, screenLineGivesWay } = await import('./playerFloor');
    let t = 80_000;
    const floor = createPlayerFloor(() => t);
    const gate = createStaleGate('round won again!', t - 1_000, {
      sceneChangeSince: () => 0,
      playerHasFloor: (when) => (when === 'playhead' ? floor.talking(400) : screenLineGivesWay(floor, when)),
      playerHoldMs: () => playheadHoldMs(floor),
      now: () => t,
      log: vi.fn(),
    });
    floor.setSpeaking(true);
    t += 50;
    expect(gate('playhead')).toBeGreaterThan(0);
    floor.setSpeaking(false);
    t += 300;
    expect(gate('playhead')).toBe(false);
  });

  it('never holds at arrival, nor a line that has already started', () => {
    let t = 90_000;
    const captured = t - 500;
    const holdMs = vi.fn(() => 200);
    const gate = createStaleGate('a two-part line', captured, { sceneChangeSince: () => 0, playerHoldMs: () => 0, now: () => t, log: vi.fn() });
    expect(gate('playhead')).toBe(false); // started
    const later = createStaleGate('its second part', captured, { sceneChangeSince: () => 0, playerHoldMs: holdMs, now: () => t, log: vi.fn() });
    expect(later('arrival')).toBe(false);
    expect(later('playhead')).toBe(false);
    expect(holdMs).not.toHaveBeenCalled();
    t += 1;
  });
});

describe('createStaleGate: asked again when the audio is ready (261214b, QA7)', () => {
  it("a 'slot' ask does not count the line as started, so the 'start' ask still holds for the mic", async () => {
    const { createPlayerFloor, playheadHoldMs, screenLineGivesWay } = await import('./playerFloor');
    let t = 120_000;
    const floor = createPlayerFloor(() => t);
    const gate = createStaleGate('nice, round won!', t - 300, {
      sceneChangeSince: () => 0,
      playerHasFloor: (when) => screenLineGivesWay(floor, when),
      playerHoldMs: () => playheadHoldMs(floor),
      now: () => t,
      log: vi.fn(),
    });
    // An idle queue reaches the line at once; its audio is ~800 ms away.
    expect(gate('playhead', 'slot')).toBe(false);
    // The player's mic opens while it is being synthesized.
    t += 700;
    floor.setSpeaking(true);
    t += 100;
    // Audio here: the same rule answers again and holds it, then drops it.
    const hold = gate('playhead', 'start');
    expect(hold).toBeGreaterThan(0);
    t += hold as number;
    expect(gate('playhead', 'start')).toBe(true);
  });

  it("a 'slot' ask leaves the age rule in force for the 'start' ask", () => {
    let t = 200_000;
    const at = t - 5_500;
    const gate = createStaleGate('that door just opened', at, { sceneChangeSince: () => 0, now: () => t, log: vi.fn() });
    expect(gate('playhead', 'slot')).toBe(false);
    t += QUEUED_LINE_MAX_AGE_MS;
    expect(gate('playhead', 'start')).toBe(true);
  });
});
