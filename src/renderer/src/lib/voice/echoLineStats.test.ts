import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeMicEchoLine, type MicEchoLine } from '@shared/micEchoLine';
import { callSpeakersProps } from '@shared/callSpeakers';
import { createEchoLineStats, outputKindOf } from './echoLineStats';

const LINE: Omit<MicEchoLine, 'said_again'> = {
  verdict: 'dropped', source: 'own', output: 'unknown', words: 3, overlap_pct: 100, her_playing: false, cut: false,
  delay_applied: false, share: false,
};

describe('echoLineStats', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('said_again is new speech within 5 s, not the line itself', () => {
    const sent: MicEchoLine[] = [];
    const s = createEchoLineStats((l) => sent.push(l));
    s.note(LINE, 1_000, 2_000);
    s.words(1_000);
    expect(sent).toEqual([]);
    s.words(6_900);
    s.note(LINE, 20_000, 21_000);
    s.words(26_500);
    s.note(LINE, 40_000, 41_000);
    vi.advanceTimersByTime(15_000);
    expect(sent.map((l) => l.said_again)).toEqual([true, false, false]);
  });

  it('sends what is waiting at hang-up, and at most 40 a call', () => {
    const sent: MicEchoLine[] = [];
    const s = createEchoLineStats((l) => sent.push(l));
    for (let i = 0; i < 60; i += 1) s.note(LINE, i, i);
    s.flush();
    expect(sent).toHaveLength(40);
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(40);
    s.note(LINE, 1, 1);
    s.flush();
    expect(sent).toHaveLength(41);
  });

  it('reads the kind of output off the device name', () => {
    expect(outputKindOf('Default - Headphones (WH-1000XM4)')).toBe('headset');
    expect(outputKindOf('External Headphones')).toBe('headset');
    expect(outputKindOf('Headset Earphone (HyperX)')).toBe('headset');
    expect(outputKindOf('MacBook Pro Speakers (Built-in)')).toBe('speakers');
    expect(outputKindOf('LG TV SSCR2')).toBe('speakers');
    expect(outputKindOf('スピーカー (Realtek)')).toBe('speakers');
    expect(outputKindOf('')).toBe('unknown');
    expect(outputKindOf(undefined)).toBe('unknown');
  });
});

describe('sanitizeMicEchoLine', () => {
  it('rebuilds from closed enums and clamped numbers', () => {
    expect(
      sanitizeMicEchoLine({
        ...LINE, output: 'WH-1000XM4', start_ms: 12.6, end_ms: 9e9, leak_db: Number.NaN, delay_ms: 1512.4, output_latency_ms: 'none', said_again: true, text: 'the hollow star',
      }),
    ).toEqual({ ...LINE, output: 'unknown', start_ms: 13, end_ms: 60_000, delay_ms: 1512, said_again: true });
    expect(sanitizeMicEchoLine({ ...LINE, cut: true })).toMatchObject({ cut: true });
    expect(sanitizeMicEchoLine({ ...LINE, cut: 'the hollow star' })).toMatchObject({ cut: false });
    expect(sanitizeMicEchoLine({ ...LINE, verdict: 'the hollow star' })).toBeNull();
    expect(sanitizeMicEchoLine({ ...LINE, words: 'three' })).toBeNull();
    expect(sanitizeMicEchoLine(undefined)).toBeNull();
  });
});

describe('callSpeakersProps', () => {
  it('keeps numbers in range under their own prefix and drops the rest alone', () => {
    expect(
      callSpeakersProps({
        delay_ms: 1512.4, delay_applied: true, delay_after_ms: -1, delay_checks: 9, delay_matches: 'nine', delay_resets: 0,
        output_latency_ms: 24, device: 'Living Room',
      }),
    ).toEqual({ speaker_delay_ms: 1512, speaker_delay_applied: true, speaker_delay_checks: 9, speaker_delay_resets: 0, output_latency_ms: 24 });
    expect(callSpeakersProps(undefined)).toEqual({});
    expect(callSpeakersProps('late')).toEqual({});
  });
});
