/**
 * When a call says "No sound is coming from your microphone", and when it must
 * not (261228, T853). One mic frame is 128 ms, as on a call.
 */
import { describe, expect, it } from 'vitest';
import { callMicProps } from '@shared/callMic';
import { createMicHealth, NOTE_AFTER_MS, type MicFrame } from './micHealth';

const MS = 128;
const T0 = 1_800_000_000_000;

function rig(over: { muted?: boolean; device?: 'default' | 'picked' | 'fallback' } = {}) {
  let now = T0;
  const h = createMicHealth({ muted: over.muted ?? false, device: over.device ?? 'default', now });
  h.live(now);
  h.join('x', now);
  let probes = 0;
  let nextTick = now + 1000;
  /** `ms` of the call; `level` null = no frame arrives. */
  const run = (ms: number, level: number | null, f: Partial<MicFrame> & { share?: boolean } = {}): void => {
    for (let left = ms; left > 0; left -= MS) {
      now += MS;
      if (level !== null) {
        h.frame(
          { rms: level, ms: MS, hold: false, openLevel: 0.012, noiseFloor: 0.001, voicedMs: () => 0, ...f },
          f.share ?? false,
          now,
        );
      }
      if (now >= nextTick) {
        nextTick += 1000;
        if (h.tick(now)) probes += 1;
      }
    }
  };
  return {
    h,
    run,
    now: () => now,
    skip: (ms: number) => void (now += ms),
    probes: () => probes,
    report: () => h.take('x', true, now)!,
  };
}

describe('no signal', () => {
  it('listens raw after 20 s of zeros and shows the line when that is zero too', () => {
    const r = rig();
    r.run(19_000, 0);
    expect(r.probes()).toBe(0);
    r.run(2_500, 0);
    expect(r.probes()).toBe(1);
    expect(r.h.probed('silent', r.now())).toBe(true);
    expect(r.report()).toMatchObject({ hint: 'no_signal', probe: 'silent', frames: 'some', peak: 'zero' });
  });

  it('the same when no frame arrives at all', () => {
    const r = rig();
    r.run(22_000, null);
    expect(r.probes()).toBe(1);
    expect(r.h.probed('silent', r.now())).toBe(true);
    expect(r.report()).toMatchObject({ hint: 'no_signal', frames: 'none' });
  });

  it('a quiet listener whose room noise suppression turned into zeros sees nothing, and is listened to once', () => {
    const r = rig();
    r.run(22_000, 0);
    expect(r.h.probed('signal', r.now())).toBe(false);
    r.run(600_000, 0);
    expect(r.probes()).toBe(1);
    expect(r.report()).toMatchObject({ hint: 'none', probe: 'signal' });
  });

  it('a listen that could not open shows nothing and is recorded', () => {
    const r = rig();
    r.run(22_000, 0);
    expect(r.h.probed('failed', r.now())).toBe(false);
    r.run(120_000, 0);
    expect(r.probes()).toBe(1);
    expect(r.report()).toMatchObject({ hint: 'none', probe: 'failed' });
  });

  it('a muted player is never asked; the 20 s start again at unmute', () => {
    const r = rig();
    r.run(15_000, 0);
    r.h.setMuted(true, r.now());
    r.run(300_000, null);
    expect(r.probes()).toBe(0);
    r.h.setMuted(false, r.now());
    r.run(15_000, 0);
    expect(r.probes()).toBe(0);
    r.run(7_000, 0);
    expect(r.probes()).toBe(1);
    expect(r.report()).toMatchObject({ in_app_mute: 1, muted_pct: 89 });
  });

  it('muting during the raw listen shows nothing, and it runs again later', () => {
    const r = rig();
    r.run(22_000, 0);
    r.h.setMuted(true, r.now());
    expect(r.h.probed('silent', r.now())).toBe(false);
    r.h.setMuted(false, r.now());
    r.run(22_000, 0);
    expect(r.probes()).toBe(2);
  });

  it('someone who speaks for the first time after three minutes was never asked', () => {
    const r = rig();
    r.run(180_000, 0.0006); // a room, nobody talking
    r.h.speech();
    r.run(1_000, 0.05);
    r.h.transcript();
    r.h.line();
    r.run(60_000, 0);
    expect(r.probes()).toBe(0);
    expect(r.report()).toMatchObject({ hint: 'none', probe: 'none', peak: 'speech', segments: 1, transcripts: 1, lines_sent: 1 });
  });

  it('a sound takes the line down for good', () => {
    const r = rig();
    r.run(22_000, 0);
    r.h.probed('silent', r.now());
    expect(r.h.frame({ rms: 0.0004, ms: MS, hold: false, openLevel: 0.012, noiseFloor: 0.001, voicedMs: () => 0 }, false, r.now())).toBe(true);
    r.run(120_000, 0);
    expect(r.probes()).toBe(1);
    r.h.line();
    expect(r.report()).toMatchObject({ hint: 'no_signal', heard_after_hint: true });
  });

  it('"Just listening" holds until the player picks another device', () => {
    const r = rig();
    r.run(22_000, 0);
    r.h.probed('silent', r.now());
    r.h.action('just_listening');
    r.run(120_000, 0);
    r.h.reopened('default', false, r.now()); // we reopened it ourselves
    r.run(120_000, 0);
    expect(r.probes()).toBe(1);
    r.h.reopened('picked', true, r.now());
    r.run(22_000, 0);
    expect(r.probes()).toBe(2);
  });

  it.each([3_600_000, 60_000, 15_000])('a computer that slept %i ms is not twenty seconds of silence', (ms) => {
    const r = rig();
    r.run(5_000, 0.0006);
    r.skip(ms);
    r.run(15_000, 0);
    expect(r.probes()).toBe(0);
  });

  it('a sleep during the raw listen proves nothing; it runs again', () => {
    const r = rig();
    r.run(21_000, 0);
    r.skip(60_000);
    expect(r.h.probed('silent', r.now())).toBe(false);
    r.run(22_000, 0);
    expect(r.probes()).toBe(2);
  });
});

describe('too quiet (counted only)', () => {
  const voice = { voicedMs: () => 128 };
  const say = (r: ReturnType<typeof rig>, level: number, f: Parameters<typeof r.run>[2] = {}): void => {
    r.run(640, level, { ...voice, ...f });
    r.run(1_500, 0.0008);
  };

  it('three voiced stretches under the speech level within a minute', () => {
    const r = rig();
    say(r, 0.006);
    say(r, 0.006);
    say(r, 0.006);
    expect(r.report()).toMatchObject({ quiet: true, hint: 'none', peak: 'below_gate' });
  });

  it.each([
    ['only two', (r: ReturnType<typeof rig>) => { say(r, 0.006); say(r, 0.006); }],
    ['spread over minutes', (r: ReturnType<typeof rig>) => { for (let i = 0; i < 4; i += 1) { say(r, 0.006); r.run(40_000, 0.0008); } }],
    ['short sounds', (r: ReturnType<typeof rig>) => { for (let i = 0; i < 6; i += 1) { r.run(256, 0.006, voice); r.run(1_500, 0.0008); } }],
    ['no voice in it (a fan, typing)', (r: ReturnType<typeof rig>) => { for (let i = 0; i < 6; i += 1) say(r, 0.006, { voicedMs: () => 0 }); }],
    ['her own voice', (r: ReturnType<typeof rig>) => { for (let i = 0; i < 6; i += 1) say(r, 0.006, { hold: true }); }],
    ['a shared game', (r: ReturnType<typeof rig>) => { for (let i = 0; i < 6; i += 1) say(r, 0.006, { share: true }); }],
    ['a steady hum the room floor has learned', (r: ReturnType<typeof rig>) => { for (let i = 0; i < 6; i += 1) say(r, 0.006, { noiseFloor: 0.0055 }); }],
    ['a player already heard', (r: ReturnType<typeof rig>) => { r.h.speech(); for (let i = 0; i < 6; i += 1) say(r, 0.006); }],
  ])('not: %s', (_name, play) => {
    const r = rig();
    play(r);
    expect(r.report().quiet).toBe(false);
  });
});

describe('telling the companion', () => {
  const shown = () => {
    const r = rig();
    r.run(22_000, 0);
    r.h.probed('silent', r.now());
    return r;
  };
  /** The line has stood unanswered for long enough. */
  const stood = () => {
    const r = shown();
    r.run(NOTE_AFTER_MS, 0);
    return r;
  };
  const take = (r: ReturnType<typeof rig>): boolean => r.h.takeNote(r.now());

  it('only once the line has stood unanswered (a noise gate gives a quiet listener zeros too)', () => {
    const r = shown();
    expect(take(r)).toBe(false);
    r.run(NOTE_AFTER_MS - 2_000, 0);
    expect(take(r)).toBe(false);
    r.run(2_500, 0);
    expect(take(r)).toBe(true);
  });
  it('once', () => {
    const r = stood();
    expect(take(r)).toBe(true);
    expect(take(r)).toBe(false); // the turn is still out
    r.h.noteDone('x', true);
    r.h.reopened('picked', true, r.now());
    r.run(22_000, 0);
    expect(r.h.probed('silent', r.now())).toBe(true);
    r.run(NOTE_AFTER_MS, 0);
    expect(take(r)).toBe(false);
    expect(r.report().told).toBe(true);
  });
  it('again when she did not speak in the turn it went with, unless the player typed since', () => {
    const r = stood();
    take(r);
    r.h.noteDone('x', false);
    expect(take(r)).toBe(true);
    r.h.typed(true);
    r.h.noteDone('x', false);
    expect(take(r)).toBe(false);
    expect(r.report().told).toBe(false);
  });
  it.each([
    ['nothing was shown', () => rig()],
    ['the player typed', () => { const r = shown(); r.h.typed(true); return r; }],
    ['they had typed before the line came up', () => { const r = rig(); r.h.typed(true); r.run(22_000, 0); r.h.probed('silent', r.now()); return r; }],
    ['they pressed Just listening', () => { const r = shown(); r.h.action('just_listening'); return r; }],
    ['they pressed Check microphone', () => { const r = shown(); r.h.action('checked'); return r; }],
    ['they muted', () => { const r = shown(); r.h.setMuted(true, r.now()); return r; }],
    ['sound came', () => { const r = shown(); r.run(200, 0.001); return r; }],
  ])('not when %s', (_name, make) => {
    const r = make();
    r.run(NOTE_AFTER_MS * 2, 0);
    expect(take(r)).toBe(false);
  });
  it('never after Just listening, also when another picked device is silent', () => {
    const r = shown();
    r.h.action('just_listening');
    r.h.reopened('picked', true, r.now());
    r.run(22_000, 0);
    expect(r.h.probed('silent', r.now())).toBe(true);
    r.run(NOTE_AFTER_MS, 0);
    expect(take(r)).toBe(false);
  });
  it('a sleep or a muted stretch does not count as standing', () => {
    const slept = shown();
    slept.skip(NOTE_AFTER_MS);
    slept.run(3_000, 0);
    expect(take(slept)).toBe(false);
    const muted = shown();
    muted.h.setMuted(true, muted.now());
    muted.run(NOTE_AFTER_MS, null);
    muted.h.setMuted(false, muted.now());
    expect(take(muted)).toBe(false);
  });
});

describe('the report', () => {
  it('a group joiner carries only its own part of the call', () => {
    const r = rig({ device: 'picked' });
    r.h.speech();
    r.run(1_000, 0.05);
    r.h.line();
    r.h.setMuted(true, r.now());
    r.run(10_000, null);
    r.h.join('y', r.now());
    r.run(10_000, null);
    expect(r.h.take('y', true, r.now())).toMatchObject({ segments: 0, lines_sent: 0, frames: 'none', peak: 'zero', in_app_mute: 0, muted_pct: 100, device: 'picked' });
    expect(r.h.take('x', true, r.now())).toMatchObject({ segments: 1, lines_sent: 1, frames: 'some', peak: 'speech', in_app_mute: 1 });
    expect(r.h.take('x', true, r.now())).toBeUndefined();
  });

  it('main keeps the closed lists and drops the rest', () => {
    const r = rig();
    r.run(1_000, 0.004);
    const props = callMicProps(r.report());
    expect(props).toEqual({
      mic_opened: true, mic_frames: 'some', mic_peak: 'below_gate', mic_segments: 0, mic_transcripts: 0,
      mic_lines_sent: 0, mic_device: 'default', mic_muted_pct: 0, mic_in_app_mute: 0, mic_probe: 'none',
      mic_hint: 'none', mic_hint_action: 'none', mic_heard_after_hint: false, mic_quiet: false, mic_told: false,
      mic_reopened: 0, mic_no_words: 0, mic_level: 'unknown', mic_gain_db: 0,
      mic_missing: false, mic_missing_reason: 'none', mic_found_later: false, mic_typed: false, mic_lost: false,
    });
    r.h.join('x', r.now());
    r.h.noWords();
    expect(callMicProps(r.h.take('x', true, r.now(), { level: -41.2, gain: 11 }))).toMatchObject({ mic_no_words: 1, mic_level: 'quiet', mic_gain_db: 11 });
    r.h.join('x', r.now());
    expect(callMicProps(r.h.take('x', true, r.now(), { level: -52, gain: 18 }))).toMatchObject({ mic_level: 'very_quiet' });
    expect(callMicProps({ device: 'Yeti Nano', peak: 0.2, segments: -1, muted_pct: 101, label: 'Yeti', hint: 'no_signal' })).toEqual({ mic_hint: 'no_signal' });
    expect(callMicProps('x')).toEqual({});
  });
});
