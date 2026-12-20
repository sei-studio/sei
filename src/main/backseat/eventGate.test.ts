import { describe, expect, it } from 'vitest';
import {
  countsTowardEventCap,
  coveredByLine,
  cutsIn,
  eventCapClass,
  eventLineLimit,
  eventMoment,
  isBigEvent,
  isEventTick,
  skipsQuietBackoff,
  speakGapVerdict,
  spokenLineKind,
  SWITCH_SEEN_AFTER_MS,
} from './eventGate';
import {
  capWaitMs,
  eventCapWaitMs,
  EVENT_DEFER_MAX_MS,
  EVENT_LINES_MAX,
  EVENT_SPEAK_GAP_MS,
  EVENT_WINDOW_MS,
  HUD_SMALL_LOOKS_MAX,
  MIN_SPEAK_GAP_MS,
  quietExtraMs,
} from '../../shared/backseatIpc';

const now = 1_000_000;
const gain = { kind: 'jolt' as const, joltReason: 'gain' as const };
const hud = { kind: 'jolt' as const, joltReason: 'hud' as const };
const idle = { kind: 'idle' as const };
const slowSwitch = { kind: 'jolt' as const, joltReason: 'switch' as const };
const fastSwitch = { kind: 'jolt' as const, joltReason: 'switch' as const, fastSwitch: true };
const bigSwitch = { kind: 'jolt' as const, joltReason: 'switch' as const, bigSwitch: true };
const banner = { kind: 'jolt' as const, joltReason: 'hud' as const, eventBig: true };

describe('speak gap for event ticks (261213, QA R3-R5)', () => {
  it('classifies events', () => {
    expect([gain, hud, fastSwitch, bigSwitch, banner].map(isEventTick)).toEqual([true, true, true, true, true]);
    expect([idle, slowSwitch, { kind: 'user' as const }].map(isEventTick)).toEqual([false, false, false]);
  });

  it('news on its own survives the quiet backoff that drops an idle look', () => {
    // Six unanswered lines: the backoff is on, the last line 15 s ago.
    expect(quietExtraMs(3)).toBeGreaterThan(0);
    const spoke = now - 15_000;
    expect(speakGapVerdict(idle, now, spoke, 6, []).ok).toBe(false);
    expect(speakGapVerdict(slowSwitch, now, spoke, 6, []).ok).toBe(false);
    const hudGain = { ...hud, eventGain: true };
    for (const t of [banner, fastSwitch, gain, hudGain]) expect(speakGapVerdict(t, now, spoke, 6, []).ok).toBe(true);
    expect([banner, fastSwitch, gain, hudGain].map(skipsQuietBackoff)).toEqual([true, true, true, true]);
  });

  it('a routine event waits the quiet backoff while nobody answers (261220, backseat-q6 talk)', () => {
    // A small HUD change, and a big change that built up over the dwell (a
    // racing game's road scrolling by) without a hard cut.
    const slowBig = bigSwitch;
    expect([hud, slowBig].map(skipsQuietBackoff)).toEqual([false, false]);
    const spoke = now - 15_000;
    // The player is talking (no backoff yet): unchanged, they go ahead.
    for (const t of [hud, slowBig]) expect(speakGapVerdict(t, now, spoke, 2, []).ok).toBe(true);
    // Nobody answering: dropped like an idle look, not deferred.
    for (const t of [hud, slowBig]) expect(speakGapVerdict(t, now, spoke, 6, [])).toMatchObject({ ok: false, busy: false });
    // Once the backoff has passed, they go ahead again.
    const longAgo = now - MIN_SPEAK_GAP_MS - quietExtraMs(6) - 1;
    for (const t of [hud, slowBig]) expect(speakGapVerdict(t, now, longAgo, 6, []).ok).toBe(true);
    // A hard cut that is also a big change is still news.
    expect(skipsQuietBackoff({ ...bigSwitch, fastSwitch: true })).toBe(true);
  });

  it('an event still waits the base gap, and is told to come back (261213b)', () => {
    const v = speakGapVerdict(hud, now, now - MIN_SPEAK_GAP_MS + 500, 0, []);
    expect(v).toMatchObject({ ok: false, busy: true });
  });

  it('a big event waits only the short gap after an ordinary line (261213d, QA4 must-fix 3)', () => {
    expect([gain, banner, fastSwitch, bigSwitch].map(isBigEvent)).toEqual([true, true, true, true]);
    expect([hud, slowSwitch, idle].map(isBigEvent)).toEqual([false, false, false]);
    const spoke = now - EVENT_SPEAK_GAP_MS - 100;
    for (const t of [gain, banner, fastSwitch, bigSwitch]) expect(speakGapVerdict(t, now, spoke, 0, []).ok).toBe(true);
    // Inside the short gap after a reply, it is told to come back.
    expect(speakGapVerdict(banner, now, now - EVENT_SPEAK_GAP_MS + 500, 0, [], 'reply')).toMatchObject({ ok: false, busy: true });
    // A small HUD change keeps the base gap.
    expect(speakGapVerdict(hud, now, spoke, 0, [])).toMatchObject({ ok: false, busy: true });
  });

  it('two event lines back to back keep the base gap, so a firefight is not a running commentary', () => {
    const spoke = now - EVENT_SPEAK_GAP_MS - 100;
    // Her last line was itself an event line.
    expect(speakGapVerdict(gain, now, spoke, 0, [spoke])).toMatchObject({ ok: false, busy: true });
    expect(speakGapVerdict(gain, now, now - MIN_SPEAK_GAP_MS, 0, [now - MIN_SPEAK_GAP_MS]).ok).toBe(true);
    // An older event line before an ordinary one does not count.
    expect(speakGapVerdict(gain, now, spoke, 0, [spoke - 20_000]).ok).toBe(true);
  });

  // 261213e (QA5 should-fix 3): the fighter's KO banner was turned away
  // three times behind her remark on the health bars.
  it('a big event supersedes her own small event line or idle remark, not a reply or another big event', () => {
    const justNow = now - 500;
    for (const t of [banner, gain, fastSwitch, bigSwitch]) {
      expect(speakGapVerdict(t, now, justNow, 0, [justNow], 'event').ok).toBe(true);
      expect(speakGapVerdict(t, now, justNow, 0, [], 'other').ok).toBe(true);
      expect(speakGapVerdict(t, now, justNow, 0, [], 'reply')).toMatchObject({ ok: false, busy: true });
      expect(speakGapVerdict(t, now, justNow, 0, [justNow], 'bigEvent')).toMatchObject({ ok: false, busy: true });
    }
    // A small event never supersedes anything.
    expect(speakGapVerdict(hud, now, justNow, 0, [], 'other')).toMatchObject({ ok: false, busy: true });
    // The cap still holds.
    const full = Array.from({ length: EVENT_LINES_MAX }, (_, i) => now - 5_000 * (i + 1));
    expect(speakGapVerdict(banner, now, justNow, 0, full, 'event').ok).toBe(false);
  });

  it('names the kind of line a turn speaks', () => {
    expect(spokenLineKind({ kind: 'user' })).toBe('reply');
    expect(spokenLineKind({ kind: 'start' })).toBe('reply');
    expect(spokenLineKind(banner)).toBe('bigEvent');
    expect(spokenLineKind(gain)).toBe('bigEvent');
    expect(spokenLineKind(hud)).toBe('event');
    expect(spokenLineKind(idle)).toBe('other');
    expect(spokenLineKind(slowSwitch)).toBe('other');
  });

  it('caps event lines per window, so a firefight is not a commentary', () => {
    const recent = Array.from({ length: EVENT_LINES_MAX }, (_, i) => now - 10_000 * (i + 1));
    expect(speakGapVerdict(hud, now, now - 10_000, 0, recent).ok).toBe(false);
    expect(speakGapVerdict(banner, now, now - 10_000, 0, recent).ok).toBe(false);
    const old = recent.map((t) => t - EVENT_WINDOW_MS);
    expect(speakGapVerdict(hud, now, now - 10_000, 0, old).ok).toBe(true);
  });

  it('keeps the last slot for a banner (261213c, QA3 must-fix 2)', () => {
    expect(eventLineLimit(banner)).toBe(EVENT_LINES_MAX);
    expect([hud, gain].map(eventLineLimit)).toEqual([EVENT_LINES_MAX - 1, EVENT_LINES_MAX - 1]);
    const recent = Array.from({ length: EVENT_LINES_MAX - 1 }, (_, i) => now - 10_000 * (i + 1));
    expect(speakGapVerdict(hud, now, now - 10_000, 0, recent).ok).toBe(false);
    expect(speakGapVerdict(gain, now, now - 10_000, 0, recent).ok).toBe(false);
    expect(speakGapVerdict(banner, now, now - 10_000, 0, recent).ok).toBe(true);
  });

  it('a capped event is told to come back when a slot frees soon, and dropped when not', () => {
    // The oldest counted line leaves the window in 5 s: worth waiting for.
    const soon = [now - EVENT_WINDOW_MS + 5_000, ...Array.from({ length: EVENT_LINES_MAX - 2 }, (_, i) => now - 20_000 - i * 1_000)];
    expect(speakGapVerdict(hud, now, now - 10_000, 0, soon)).toMatchObject({ ok: false, busy: true });
    // In 40 s: longer than the renderer keeps an event.
    const late = [now - EVENT_WINDOW_MS + EVENT_DEFER_MAX_MS + 30_000, ...Array.from({ length: EVENT_LINES_MAX - 2 }, (_, i) => now - 10_000 - i * 1_000)];
    expect(speakGapVerdict(hud, now, now - 10_000, 0, late)).toMatchObject({ ok: false, busy: false });
    // A backed-off scheduled look is dropped for good.
    expect(speakGapVerdict(idle, now, now - 15_000, 6, [])).toMatchObject({ ok: false, busy: false });
  });

  it('a hard cut is exempt from the cap and does not count toward it (261213b, QA2 R1)', () => {
    const recent = Array.from({ length: EVENT_LINES_MAX }, (_, i) => now - 10_000 * (i + 1));
    expect(speakGapVerdict(fastSwitch, now, now - 10_000, 0, recent).ok).toBe(true);
    expect(countsTowardEventCap(fastSwitch)).toBe(false);
    // 261213c (QA3 R3): a scene change on the full dwell skips the backoff
    // but counts, with the banner's allowance.
    expect(countsTowardEventCap(bigSwitch)).toBe(true);
    expect(eventLineLimit(bigSwitch)).toBe(EVENT_LINES_MAX);
    expect(speakGapVerdict(bigSwitch, now, now - 10_000, 0, recent.slice(1)).ok).toBe(true);
    expect(speakGapVerdict(bigSwitch, now, now - 10_000, 0, recent).ok).toBe(false);
    expect([gain, hud].map(countsTowardEventCap)).toEqual([true, true]);
    expect([idle, slowSwitch].map(countsTowardEventCap)).toEqual([false, false]);
  });

  it('small HUD lines never stand in front of a death (261214, QA6 fix-next 2)', () => {
    // QA6 soulslike: three HUD lines in 25 s, then YOU DIED came in as a gain
    // burst and was refused for 37 s (dropped by the renderer at 10 s).
    const smalls = [now - 22_600, now - 20_200, now - 10_400].map((at) => ({ at, big: false }));
    const spoke = now - 10_400;
    expect(speakGapVerdict(gain, now, spoke, 0, smalls, 'event').ok).toBe(true);
    // A HUD burst that took in a loud moment is big too.
    const hudGain = { ...hud, eventGain: true };
    expect(eventCapClass(hudGain)).toBe('big');
    expect(isBigEvent(hudGain)).toBe(true);
    expect(speakGapVerdict(hudGain, now, spoke, 0, smalls, 'event').ok).toBe(true);
    expect(speakGapVerdict(banner, now, spoke, 0, smalls, 'event').ok).toBe(true);
    expect(speakGapVerdict(bigSwitch, now, spoke, 0, smalls, 'event').ok).toBe(true);
    // A small HUD change is still capped by every event line.
    expect(speakGapVerdict(hud, now, now - 20_000, 0, smalls, 'event').ok).toBe(false);
    expect(eventCapClass(hud)).toBe('small');
  });

  it('big events are still capped among themselves (261214)', () => {
    const bigs = [now - 40_000, now - 30_000, now - 20_000].map((at) => ({ at, big: true }));
    expect(speakGapVerdict(gain, now, now - 20_000, 0, bigs).ok).toBe(false);
    // The banner keeps its last slot.
    expect(speakGapVerdict(banner, now, now - 20_000, 0, bigs).ok).toBe(true);
    // Mixed: two big lines and two small ones leave a gain its slot.
    const mixed = [
      { at: now - 50_000, big: false },
      { at: now - 40_000, big: true },
      { at: now - 30_000, big: false },
      { at: now - 20_000, big: true },
    ];
    expect(speakGapVerdict(gain, now, now - 20_000, 0, mixed).ok).toBe(true);
    expect(speakGapVerdict(hud, now, now - 20_000, 0, mixed).ok).toBe(false);
  });

  it('eventCapWaitMs: a bare time counts as a big line', () => {
    const t = [now - 10_000, now - 20_000, now - 30_000];
    expect(eventCapWaitMs(t, now, 'big')).toBeGreaterThan(0);
    expect(eventCapWaitMs(t, now, 'banner')).toBe(0);
    expect(eventCapWaitMs(t.map((at) => ({ at, big: false })), now, 'big')).toBe(0);
    expect(eventCapWaitMs(t.map((at) => ({ at, big: false })), now, 'small')).toBeGreaterThan(0);
  });

  it('never gates the player', () => {
    expect(speakGapVerdict({ kind: 'user' }, now, now, 9, [now, now]).ok).toBe(true);
  });
});

describe('capWaitMs (261213e, QA5 should-fix 6)', () => {
  it('is 0 while a slot is free and the time to the oldest slot freeing when not', () => {
    const now = 100_000;
    expect(capWaitMs([], now, 2)).toBe(0);
    expect(capWaitMs([now - 10_000], now, 2)).toBe(0);
    expect(capWaitMs([now - 10_000, now - 50_000], now, 2)).toBe(10_000);
    // Lines out of the window do not count.
    expect(capWaitMs([now - 10_000, now - 70_000], now, 2)).toBe(0);
    // With more than the limit, the slot frees when enough of the oldest leave.
    expect(capWaitMs([now - 5_000, now - 20_000, now - 40_000], now, 2)).toBe(40_000);
  });

  it('allows at most HUD_SMALL_LOOKS_MAX small HUD looks a minute', () => {
    expect(HUD_SMALL_LOOKS_MAX).toBeLessThan(EVENT_LINES_MAX);
    // 261214 (QA6 fix-next 3): two, down from three.
    expect(HUD_SMALL_LOOKS_MAX).toBe(2);
  });
});

describe('which event lines may cut in (261214b, QA7)', () => {
  const loudHudBanner = { ...banner, eventGain: true };
  const loudGainBanner = { ...gain, eventBig: true };
  const hudGain = { ...hud, eventGain: true };

  it('names the moment from the detector evidence', () => {
    expect(eventMoment(loudHudBanner)).toBe('loudBanner');
    expect(eventMoment(loudGainBanner)).toBe('loudBanner');
    expect(eventMoment(banner)).toBe('banner');
    expect(eventMoment(gain)).toBe('loud');
    expect(eventMoment(hudGain)).toBe('loud');
    expect(eventMoment(hud)).toBe('hud');
    expect([fastSwitch, bigSwitch].map(eventMoment)).toEqual(['scene', 'scene']);
    expect([idle, slowSwitch, { kind: 'user' as const }, { kind: 'start' as const }].map(eventMoment)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('only a banner that landed with a loud moment cuts in (a kill, a death, a round end)', () => {
    expect(cutsIn(loudHudBanner)).toBe(true);
    expect(cutsIn(loudGainBanner)).toBe(true);
    // QA7: an ammo counter, a score jump and a private DM toast came in as a
    // silent banner-shaped HUD change and cut her off. Each is still a big
    // event for the gap and the cap, it just waits its turn.
    expect(isBigEvent(banner)).toBe(true);
    expect(cutsIn(banner)).toBe(false);
    // A loud moment alone (a shot, a hit) does not either.
    expect(isBigEvent(gain)).toBe(true);
    expect(cutsIn(gain)).toBe(false);
    expect(cutsIn(hudGain)).toBe(false);
    for (const t of [hud, fastSwitch, bigSwitch, idle, slowSwitch, { kind: 'user' as const }, { kind: 'start' as const }]) {
      expect(cutsIn(t)).toBe(false);
    }
    // Never on the player's own turn, whatever its flags say.
    expect(cutsIn({ kind: 'user' as const, joltReason: 'hud' as const, eventBig: true, eventGain: true })).toBe(false);
  });
});

describe('coveredByLine (261217, T707)', () => {
  const at = 1_000_000;
  const hud = { kind: 'jolt' as const, joltReason: 'hud' as const, eventAt: at };
  const bigSwitch = { kind: 'jolt' as const, joltReason: 'switch' as const, bigSwitch: true, eventAt: at };
  const plainSwitch = { kind: 'jolt' as const, joltReason: 'switch' as const, eventAt: at };

  it('an event a spoken line had in view is covered, an older line is not', () => {
    expect(coveredByLine(hud, at, null)).toBe(true);
    expect(coveredByLine(hud, at + 2_000, null)).toBe(true);
    expect(coveredByLine(hud, at - 1, null)).toBe(false);
    expect(coveredByLine(hud, null, null)).toBe(false);
    // A line still being written counts too.
    expect(coveredByLine(hud, at - 5_000, at + 100)).toBe(true);
  });

  it('a scene change needs the line to reach SWITCH_SEEN_AFTER_MS into the new scene', () => {
    // The T707 baseline: the chase ended at 30.6 s and her HUD look's grid
    // ended at 32.8 s; the scene-change look came back at 43 s.
    expect(coveredByLine(bigSwitch, at + 2_200, null)).toBe(true);
    expect(coveredByLine(plainSwitch, at + SWITCH_SEEN_AFTER_MS, null)).toBe(true);
    // A look taken just as the screen changed mostly saw the old one.
    expect(coveredByLine(plainSwitch, at + 500, null)).toBe(false);
    expect(coveredByLine(bigSwitch, at + SWITCH_SEEN_AFTER_MS - 1, null)).toBe(false);
  });

  it('never covers an idle look, a player line, or a tick with no moment', () => {
    expect(coveredByLine({ kind: 'idle' as const, eventAt: at }, at + 5_000, null)).toBe(false);
    expect(coveredByLine({ kind: 'user' as const, eventAt: at }, at + 5_000, null)).toBe(false);
    expect(coveredByLine({ kind: 'jolt' as const, joltReason: 'hud' as const }, at + 5_000, null)).toBe(false);
  });
});
