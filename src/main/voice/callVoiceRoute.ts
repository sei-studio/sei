/**
 * Which voice spoke a call (261221, T753): `voice_route` and line counts on
 * `voice_call_ended`.
 *
 * ChatGPT-plan users without an ElevenLabs key or an on-device pack had calls
 * where nothing was ever voiced, and voice_call_ended could not tell those
 * apart from a call the device voice spoke. tts.ts reports every call line
 * here (provider main used, or the failure class); main folds the tally into
 * the call's end event. Shape only: route tokens and counts.
 *
 * Limitation: a line counts as voiced when main finished synthesizing it, not
 * when the renderer played it. A clip that was synthesized but then cut off,
 * superseded or dropped (barge-in, hang-up, a failed audio element) still
 * counts on its route. Playback lives in the renderer's audio queue, which
 * main does not see; the counts are an upper bound on what was heard.
 */
import type { TtsProvider } from '../../shared/ttsEngine';

/** The voice a call's lines came from, as the dashboard groups it. */
export type CallVoiceRoute = 'device' | 'elevenlabs' | 'fish' | 'sei_cloud' | 'none';

export function callVoiceRouteOf(provider: TtsProvider): CallVoiceRoute {
  switch (provider) {
    case 'local':
      return 'device';
    case 'elevenlabs_key':
      return 'elevenlabs';
    case 'fish':
    case 'fish_cloud':
      return 'fish';
    case 'sei_cloud':
    case 'sei_voices':
      return 'sei_cloud';
    default:
      return 'none';
  }
}

interface Tally {
  ok: Map<CallVoiceRoute, number>;
  failed: number;
  failClass: Map<string, number>;
}

const tallies = new Map<string, Tally>();

function tallyOf(characterId: string): Tally {
  let t = tallies.get(characterId);
  if (!t) {
    t = { ok: new Map(), failed: 0, failClass: new Map() };
    tallies.set(characterId, t);
  }
  return t;
}

/** A new call with this companion: forget the last one's lines. */
export function resetCallVoice(characterId: string): void {
  tallies.delete(characterId);
}

/** One call line was voiced by `provider`. */
export function noteCallLineVoiced(characterId: string, provider: TtsProvider): void {
  const route = callVoiceRouteOf(provider);
  const t = tallyOf(characterId);
  t.ok.set(route, (t.ok.get(route) ?? 0) + 1);
}

/** One call line could not be voiced (`errorClass`: ttsFailureClass). */
export function noteCallLineFailed(characterId: string, errorClass: string): void {
  const t = tallyOf(characterId);
  t.failed += 1;
  t.failClass.set(errorClass, (t.failClass.get(errorClass) ?? 0) + 1);
}

function topKey<K>(m: Map<K, number>): K | null {
  let best: K | null = null;
  let n = -1;
  for (const [k, v] of m) {
    if (v > n) {
      best = k;
      n = v;
    }
  }
  return best;
}

/**
 * The voice_call_ended props, and the tally is cleared. `voice_route` is the
 * route that voiced the most lines ('none' when no line was voiced);
 * `voice_fail_class` the most common failure class, present only when a line
 * failed.
 */
export function takeCallVoiceProps(characterId: string): {
  voice_route: CallVoiceRoute;
  voice_lines: number;
  voice_lines_failed: number;
  voice_fail_class?: string;
} {
  const t = tallies.get(characterId);
  tallies.delete(characterId);
  if (!t) return { voice_route: 'none', voice_lines: 0, voice_lines_failed: 0 };
  let voiced = 0;
  for (const v of t.ok.values()) voiced += v;
  const route = voiced > 0 ? (topKey(t.ok) as CallVoiceRoute) : 'none';
  const failClass = topKey(t.failClass);
  return {
    voice_route: route,
    voice_lines: voiced,
    voice_lines_failed: t.failed,
    ...(failClass ? { voice_fail_class: failClass } : {}),
  };
}

export function _resetCallVoiceForTests(): void {
  tallies.clear();
}
