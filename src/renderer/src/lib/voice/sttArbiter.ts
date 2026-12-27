/**
 * Cloud/local STT arbitration (260724) — pure policy, no transport.
 *
 * Dictation runs BOTH transcribers on every utterance: the local Whisper
 * worker (tiny.en — fast, free, offline, weak) and cloud ElevenLabs Scribe
 * (accurate, needs network + session). The race policy keeps latency honest:
 *
 *   - Cloud finishes first → use it. (Common when tiny is chewing a long
 *     clip; cloud can be a net latency WIN.)
 *   - Local finishes first → give cloud one bounded grace window
 *     (graceMs), then stop waiting and use local. Cloud can never add more
 *     than graceMs over today's local-only latency.
 *   - Cloud errors or is unavailable (resolves null) → local, immediately if
 *     local already finished, else as soon as it does.
 *
 * A cloud result that arrives after local was delivered is discarded — a
 * spoken turn cannot be retracted. Cloud '' is trusted (Scribe judged the
 * clip non-speech); local tiny hallucinates on noise far more than Scribe
 * misses real words.
 *
 * 260725 cloud-only mode (`local: null`): the 'none' local-model policy —
 * no Whisper worker exists, so there is no fallback. Each cloud pass gets a
 * hard timeout (cloudTimeoutMs); a null/rejected/timed-out pass resolves ''
 * (the utterance is dropped upstream) and reports via onCloudFailure. A
 * cloud '' stays trusted non-speech and is NOT a failure.
 *
 * 261127 audio events: a cloud pass can say its text is nothing but an audio
 * event (Scribe's bare "(laughs)", mapped to "haha" in main). Before this the
 * arbiter delivered it like any transcript, and a breath or a keyboard click
 * that opened the VAD reached the companion as the player laughing. Now an
 * event-only pass is kept only when `acceptAudioEvent` says the clip itself
 * had a voice in it (dictation.ts laughHasVoice); otherwise it is ''. This
 * runs wherever a cloud pass is delivered: the race, the empty-local wait
 * (the laughter path) and cloud-only mode.
 *
 * 261218 (T715): a caller may pass an SttTrace (sttTiming.ts) per pass; the
 * arbiter stamps when the pass started and resolved, each leg's duration,
 * main's cloud timing and whose text it returned. Telemetry only: the race
 * itself is unchanged.
 */
import type { VoiceSttTiming } from '../../../../shared/ipc';
import type { SttTrace } from './sttTiming';

export type LocalTranscribe = (audio: Float32Array) => Promise<string>;
/** What the caller knows about a clip that the cloud leg may need (261101).
 *  `burst`: a barge pass over a duck with nothing voiced after it (the
 *  trigger frame and its tail), where Scribe is known to invent a word out of
 *  her echo; the cloud leg judges its confidence (see burstWordUnsure in
 *  dictation.ts). */
export type SttHint = {
  burst?: boolean;
  /** 261127: the frame energy the VAD opens speech at for this clip (its
   *  noise floor and the sensitivity setting folded in), for judging whether
   *  an audio-event-only pass had a voice behind it. */
  voiceBar?: number;
};
/** A cloud pass that knows more than its text (261127): `audioEvent` says
 * the text is only an audio event ("haha" from a bare laughter tag). */
export type CloudPass = {
  text: string;
  audioEvent?: 'laugh';
  /** 261218 (T715): main's side of the pass, telemetry only. */
  timing?: VoiceSttTiming;
};
/** Resolves transcript text (or a CloudPass), or null when cloud could not
 * produce one (unavailable, transport error, timeout). Must not reject. */
export type CloudTranscribe = (audio: Float32Array, hint?: SttHint) => Promise<string | CloudPass | null>;

/** Local finished; not a transcript. */
const LOCAL_DONE = Symbol('local-done');

/** cloud-only mode: default hard bound on a cloud pass before the utterance
 * is dropped. Generous — there is no local result waiting behind it. */
const DEFAULT_CLOUD_TIMEOUT_MS = 8_000;

export function createSttArbiter(opts: {
  /** null = cloud-only mode (the 'none' local-model policy). */
  local: LocalTranscribe | null;
  cloud: CloudTranscribe | null;
  graceMs: number;
  /** cloud-only mode: hard timeout per cloud pass. */
  cloudTimeoutMs?: number;
  /** cloud-only mode: the cloud pass produced no transcript (null, rejection,
   * or timeout) so the utterance was dropped. Fired per failed utterance —
   * the caller owns any once-per-call gating. */
  onCloudFailure?: () => void;
  /** 261127: whether an audio-event-only cloud pass is kept (the clip had a
   *  voice in it). Absent: every such pass is kept, as before. */
  acceptAudioEvent?: (audio: Float32Array, hint?: SttHint) => boolean;
  /** Fired once per audio-event-only cloud pass that is delivered, with the
   *  verdict. Counts only (voice_call_ended stt_laugh_kept / _dropped). */
  onAudioEvent?: (kept: boolean) => void;
  /** 261227: a local transcript that is as likely to be silence as speech (a
   *  bare "you" while a bomb is on). It waits for the cloud's answer outright,
   *  like an empty one, and stands only when the cloud has none. */
  doubtfulLocal?: (text: string) => boolean;
  /** Wall clock for the trace (tests). Default Date.now. */
  now?: () => number;
}): (audio: Float32Array, hint?: SttHint, trace?: SttTrace) => Promise<string> {
  const cloudTimeoutMs = opts.cloudTimeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  return async (audio: Float32Array, hint?: SttHint, trace?: SttTrace): Promise<string> => {
    const { local, cloud } = opts;
    // 261218 (T715): telemetry stamps only, never read by the race.
    const startAt = now();
    if (trace) trace.startAt = startAt;
    const finish = (winner: 'cloud' | 'local' | 'none', text: string): string => {
      if (trace) {
        trace.doneAt = now();
        trace.winner = winner;
      }
      return text;
    };
    const timeCloud = (r: string | CloudPass | null): string | CloudPass | null => {
      if (trace && (typeof r === 'string' || (typeof r === 'object' && r !== null))) {
        trace.cloudMs = now() - startAt;
        if (typeof r === 'object' && r.timing) trace.cloud = r.timing;
      }
      return r;
    };
    /** The text a cloud pass delivers. Applied only where a pass is actually
     *  used, so a pass the race discards is never counted. */
    const delivered = (r: string | CloudPass): string => {
      if (typeof r === 'string') return r;
      if (!r.audioEvent || !r.text || !opts.acceptAudioEvent) return r.text;
      const kept = opts.acceptAudioEvent(audio, hint);
      opts.onAudioEvent?.(kept);
      return kept ? r.text : '';
    };
    const isPass = (r: unknown): r is string | CloudPass =>
      typeof r === 'string' || (typeof r === 'object' && r !== null && typeof (r as CloudPass).text === 'string');
    if (!local) {
      // Cloud-only: no worker, no fallback. '' (dropped upstream) is the only
      // graceful degradation; report the failure so the surface can offer the
      // local backup install.
      if (!cloud) {
        opts.onCloudFailure?.();
        return finish('none', '');
      }
      const cloudP = cloud(audio, hint).then(
        (t) => timeCloud(t),
        () => null,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), cloudTimeoutMs);
      });
      const outcome = await Promise.race([cloudP, timeout]);
      clearTimeout(timer);
      if (isPass(outcome)) return finish('cloud', delivered(outcome)); // '' stays trusted non-speech
      opts.onCloudFailure?.();
      return finish('none', '');
    }
    const localP = local(audio);
    // A side branch, so the race's own promise chain keeps its timing.
    if (trace) {
      localP.then(
        () => {
          trace.localMs = now() - startAt;
        },
        () => {},
      );
    }
    if (!cloud) return localP.then((t) => finish('local', t));
    // Never reject: a cloud transport bug must degrade to local, not break
    // the utterance.
    const cloudP = cloud(audio, hint).then(
      (t) => timeCloud(t),
      () => null,
    );
    let outcome = await Promise.race([cloudP, localP.then(() => LOCAL_DONE)]);
    if (outcome === LOCAL_DONE) {
      // 260725: an EMPTY local result is worth nothing — delivering '' just
      // drops the utterance — so there is no latency to protect and the grace
      // window doesn't apply: wait for cloud outright. This is the laughter
      // path: tiny's noise filter eats a laugh ('' in well under the grace
      // window) while Scribe is still coming back with "(laughs)" → "haha".
      // 261127: a late "(laughs)" with no voice behind it is '' here too
      // (see `delivered`): this wait is where a breath used to become "haha".
      if ((await localP) === '') {
        const late = await cloudP;
        return isPass(late) ? finish('cloud', delivered(late)) : finish('local', '');
      }
      if (opts.doubtfulLocal?.(await localP)) {
        const late = await cloudP;
        return isPass(late) ? finish('cloud', delivered(late)) : finish('local', await localP);
      }
      // Local has real words — cloud gets graceMs more, not a moment longer.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<typeof LOCAL_DONE>((resolve) => {
        timer = setTimeout(() => resolve(LOCAL_DONE), opts.graceMs);
      });
      outcome = await Promise.race([cloudP, grace]);
      clearTimeout(timer);
    }
    return isPass(outcome) ? finish('cloud', delivered(outcome)) : localP.then((t) => finish('local', t));
  };
}
