/**
 * What the player's microphone gave a voice call, for `voice_call_ended`
 * (261228, T853).
 *
 * About one in six people on longer calls is never heard, and until now the
 * event could not say whether their mic sent nothing, was too quiet, was
 * muted in the app, or simply was not talked into. Counted in the renderer
 * (lib/voice/micHealth.ts) per companion, group joiners included, from the
 * moment each went live. Levels as buckets only: no audio, no words, no
 * device names. Like the speaker delay, only the renderer's hang-up carries
 * it.
 */

export const MIC_FRAMES = ['none', 'some'] as const;
/** The loudest frame outside her own lines: digital zero, under 0.003,
 *  under the default speech level (0.012), or at it. */
export const MIC_PEAKS = ['zero', 'very_low', 'below_gate', 'speech'] as const;
/** 270102 (T916): how loud the player's own confirmed speech is on this
 *  microphone, before Sei turns it up (lib/voice/micGain.ts). Loud half of a
 *  line: over -18 dBFS, -34 or more, -44 or more, under that. */
export const MIC_LEVELS = ['unknown', 'loud', 'normal', 'quiet', 'very_quiet'] as const;
export const MIC_DEVICE_KINDS = ['default', 'picked', 'fallback'] as const;
export const MIC_PROBES = ['none', 'silent', 'signal', 'failed'] as const;
export const MIC_HINTS = ['none', 'no_signal'] as const;
export const MIC_HINT_ACTIONS = ['none', 'checked', 'just_listening', 'device_picked'] as const;

/** 270101 (T912): why the call had no microphone: none connected,
 *  or one that would not open (another app holds it). */
export const MIC_MISSING_REASONS = ['none', 'not_found', 'busy'] as const;

export type MicMissing = Exclude<(typeof MIC_MISSING_REASONS)[number], 'none'>;
export type MicPeak = (typeof MIC_PEAKS)[number];
export type MicLevel = (typeof MIC_LEVELS)[number];
export type MicDeviceKind = (typeof MIC_DEVICE_KINDS)[number];
export type MicProbe = (typeof MIC_PROBES)[number];
export type MicHintAction = (typeof MIC_HINT_ACTIONS)[number];

export interface CallMicReport {
  /** The capture was still open at the end (false: the device went away). */
  opened: boolean;
  /** Any audio frame at all while unmuted. */
  frames: (typeof MIC_FRAMES)[number];
  peak: MicPeak;
  /** Times the level opened speech, lines that came back with words, and
   *  lines sent to a companion. */
  segments: number;
  transcripts: number;
  lines_sent: number;
  /** 270102 (T916): clips that opened speech and came back without a word,
   *  the player's level, and what the microphone was turned up by (dB) as the
   *  companion left the call. */
  no_words: number;
  level: MicLevel;
  gain_db: number;
  device: MicDeviceKind;
  muted_pct: number;
  /** Times the player pressed mute. */
  in_app_mute: number;
  /** The unprocessed 2 s listen before the hint: what it heard. */
  probe: MicProbe;
  /** The line that was shown. */
  hint: (typeof MIC_HINTS)[number];
  hint_action: MicHintAction;
  heard_after_hint: boolean;
  /** "Too quiet" would have been shown. Counted only, nothing is shown. */
  quiet: boolean;
  /** A companion was told, once, that no sound comes from the mic. */
  told: boolean;
  /** Times the mic was opened again during the call. */
  reopened: number;
  /** 270101 (T912): the call had no microphone while this companion was on it,
   *  why, and whether one was picked up before the end. */
  missing: boolean;
  missing_reason: (typeof MIC_MISSING_REASONS)[number];
  found_later: boolean;
  /** The player typed a line on the call, with or without a microphone. */
  typed: boolean;
  /** The call had a microphone and it went away for good. */
  lost: boolean;
}

const ENUMS = {
  frames: MIC_FRAMES,
  peak: MIC_PEAKS,
  level: MIC_LEVELS,
  device: MIC_DEVICE_KINDS,
  probe: MIC_PROBES,
  hint: MIC_HINTS,
  hint_action: MIC_HINT_ACTIONS,
  missing_reason: MIC_MISSING_REASONS,
} as const;
const NUMBERS = {
  segments: 100_000,
  transcripts: 100_000,
  lines_sent: 100_000,
  no_words: 100_000,
  gain_db: 30,
  muted_pct: 100,
  in_app_mute: 10_000,
  reopened: 1_000,
} as const;
const FLAGS = ['opened', 'heard_after_hint', 'quiet', 'told', 'missing', 'found_later', 'typed', 'lost'] as const;

/** Main's read of the renderer's report, and the props: prefixed `mic_`,
 *  rebuilt from the closed lists, a bad or missing field left out alone. */
export function callMicProps(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, allowed] of Object.entries(ENUMS)) {
    const v = r[k];
    if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) out[`mic_${k}`] = v;
  }
  for (const [k, max] of Object.entries(NUMBERS)) {
    const v = r[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max) out[`mic_${k}`] = Math.round(v);
  }
  for (const k of FLAGS) if (typeof r[k] === 'boolean') out[`mic_${k}`] = r[k] as boolean;
  return out;
}
