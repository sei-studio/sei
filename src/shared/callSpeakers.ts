/**
 * The speakers' delay on a voice call, for `voice_call_ended` (261227, T847).
 *
 * AirPlay and some Bluetooth speakers play one to two seconds after the app,
 * and until now nothing said how many players have one. Measured in the
 * renderer (lib/voice/speakerDelay.ts) from levels alone: no audio, no words,
 * no device names. Like the connect timing, only the renderer's hang-up report
 * carries it.
 */
export interface CallSpeakers {
  /** The last delay measured, ms. Absent: her voice was never clearly in the
   *  mic (headphones, or an echo canceller that removes it), or the call was
   *  too short. */
  delay_ms?: number;
  /** It was long enough to change how long her echo is waited for. */
  delay_applied: boolean;
  /** Call live -> the first delay, ms. */
  delay_after_ms?: number;
  /** Two-second stretches of her voice compared, and how many matched. */
  delay_checks: number;
  delay_matches: number;
  /** Times the output device changed and measuring started over. */
  delay_resets: number;
  /** What the browser says (AudioContext.outputLatency), ms. Not relied on. */
  output_latency_ms?: number;
}

const RANGES = {
  delay_ms: 10_000,
  delay_after_ms: 24 * 3_600_000,
  delay_checks: 100_000,
  delay_matches: 100_000,
  delay_resets: 1_000,
  output_latency_ms: 10_000,
} as const;

/** Main's read of the renderer's report, and the props: prefixed
 *  `speaker_`, a bad or missing field left out alone. */
export function callSpeakersProps(raw: unknown): Record<string, number | boolean> {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: Record<string, number | boolean> = {};
  for (const [k, max] of Object.entries(RANGES)) {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) continue;
    out[k === 'output_latency_ms' ? k : `speaker_${k}`] = Math.round(v);
  }
  if (typeof r.delay_applied === 'boolean') out.speaker_delay_applied = r.delay_applied;
  return out;
}
