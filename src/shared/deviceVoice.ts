/**
 * The free on-device voice for off-cloud users (261221, T753).
 *
 * A local-backend user (ChatGPT plan or own keys) with no ElevenLabs key and
 * no on-device voice pack had no voice at all: every call line failed with
 * VOICE_NOT_CONFIGURED and "Read replies aloud" said to set one up. Main now
 * downloads the language's Fast voice pack (sherpa-onnx, from dl.sei.gg's R2
 * mirror, nothing billed to Sei) when such a user switches to that setup,
 * starts a call, or turns on Read replies aloud, and the existing fallback in
 * voice/tts.ts speaks with it once it is on disk. Sei's cloud voices are
 * never used for these users (SEI_VOICES_FOR_CHATGPT_ENABLED stays false).
 *
 * Main owns the decision (main/voice/deviceVoice.ts); this file is the
 * contract both sides read. Pure.
 */

/** What asked for the on-device voice. */
export type DeviceVoiceTrigger = 'switch' | 'call' | 'read_aloud';

export const DEVICE_VOICE_TRIGGERS: readonly DeviceVoiceTrigger[] = ['switch', 'call', 'read_aloud'];

/** Why no on-device voice download is needed. */
export type DeviceVoiceNotNeeded =
  /** Sei cloud backend: Sei's voices speak (or nothing reads it). */
  | 'cloud'
  /** The user's own ElevenLabs key (or Fish Audio key) speaks. */
  | 'own_key'
  /** An on-device voice pack is already on disk. */
  | 'ready'
  /** No free on-device voice speaks this language yet (only en and zh). */
  | 'unsupported_language';

export type DeviceVoiceStatus =
  | { state: 'not_needed'; reason: DeviceVoiceNotNeeded }
  /** No voice and nothing started yet (status reads only). */
  | { state: 'needed'; packId: string; bytes: number }
  /** The pack is downloading. `started`: this request began it. */
  | { state: 'downloading'; packId: string; bytes: number; pct: number; started: boolean }
  /** The last attempt failed a moment ago; the next request retries later. */
  | { state: 'failed'; packId: string; bytes: number; errorClass: string };

/** True when a call or a read-aloud line will speak once the pack lands. */
export function deviceVoicePending(s: DeviceVoiceStatus | null | undefined): boolean {
  return s?.state === 'downloading';
}
