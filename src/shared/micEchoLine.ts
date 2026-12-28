/**
 * `mic_echo_line` (261227, T837): one finished player line on a voice call
 * whose words were enough of the companion's own line, or of the shared
 * screen's sound, for the echo gate to have an opinion about it.
 *
 * Until this event nothing counted those lines, so an answer that repeated
 * her words and was thrown away left no trace. Shape only: how many words, how
 * much of them matched, when. Never the words, and never a device's name.
 *
 *   verdict   dropped  thrown away as the speakers
 *             kept     her words, but said too long after she stopped to be
 *                      her voice in the room (echoGate.ts ECHO_TAIL_MS)
 *   source    own      matched the companion's line
 *             screen   matched the shared screen's sound (dropped only)
 */
export const MIC_ECHO_LINE_EVENT = 'mic_echo_line';

export const MIC_ECHO_VERDICTS = ['dropped', 'kept'] as const;
export const MIC_ECHO_SOURCES = ['own', 'screen'] as const;
/** What her voice plays from, as far as the system's device name tells. */
export const MIC_ECHO_OUTPUTS = ['headset', 'speakers', 'unknown'] as const;

export interface MicEchoLine {
  verdict: (typeof MIC_ECHO_VERDICTS)[number];
  source: (typeof MIC_ECHO_SOURCES)[number];
  output: (typeof MIC_ECHO_OUTPUTS)[number];
  /** Words in the line (characters in Chinese and Japanese). */
  words: number;
  /** Share of them found in the reference, 0-100. */
  overlap_pct: number;
  /** She was still audible when the line was closed; no times then. */
  her_playing: boolean;
  /** Her voice ended -> the line's audio starts (up to 0.4 s before the voice
   *  in it does, so it can be negative) and -> the last voiced frame. */
  start_ms?: number;
  end_ms?: number;
  /** The companion's line was cut short by speech that might be the player;
   *  the times count from the pause that speech made. */
  cut: boolean;
  /** How far the mic stood over the room while she last spoke, dB. When `cut`
   *  is false, near 0 = nothing of her reaches the mic (headphones, or an echo
   *  canceller that removes all of it). When it is true, whoever cut her was
   *  loud in the mic too, so it reads high on headphones as well. */
  leak_db?: number;
  /** How late the speakers were measured to play (261227, T847), ms, and
   *  whether that made the wait for her echo longer. No `delay_ms`: not known. */
  delay_ms?: number;
  delay_applied: boolean;
  /** What the browser says the output's delay is, ms; for comparison only. */
  output_latency_ms?: number;
  /** A screen share was on. */
  share: boolean;
  /** The player spoke again (words came back) within 5 s of this line. */
  said_again: boolean;
}

const MS_MAX = 60_000;

function int(v: unknown, lo: number, hi: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : undefined;
}

/** Main's read of the renderer's props: rebuilt field by field from closed
 *  enums and clamped numbers. null = not one of ours. */
export function sanitizeMicEchoLine(raw: Record<string, unknown> | undefined): Record<string, string | number | boolean> | null {
  if (!raw) return null;
  const one = <T extends string>(v: unknown, of: readonly T[]): T | undefined => of.find((x) => x === v);
  const verdict = one(raw.verdict, MIC_ECHO_VERDICTS);
  const source = one(raw.source, MIC_ECHO_SOURCES);
  const words = int(raw.words, 0, 200);
  const overlap = int(raw.overlap_pct, 0, 100);
  if (!verdict || !source || words === undefined || overlap === undefined) return null;
  const out: Record<string, string | number | boolean> = {
    verdict,
    source,
    output: one(raw.output, MIC_ECHO_OUTPUTS) ?? 'unknown',
    words,
    overlap_pct: overlap,
    her_playing: raw.her_playing === true,
    cut: raw.cut === true,
    delay_applied: raw.delay_applied === true,
    share: raw.share === true,
    said_again: raw.said_again === true,
  };
  for (const k of ['start_ms', 'end_ms'] as const) {
    const v = int(raw[k], -MS_MAX, MS_MAX);
    if (v !== undefined) out[k] = v;
  }
  const leak = int(raw.leak_db, -100, 100);
  if (leak !== undefined) out.leak_db = leak;
  for (const k of ['delay_ms', 'output_latency_ms'] as const) {
    const v = int(raw[k], 0, 10_000);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
