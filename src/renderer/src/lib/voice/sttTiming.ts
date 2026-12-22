/**
 * Where `speech_end_to_final_ms` goes (261218, T715, O5 speed loop).
 *
 * reply_latency's voice sample already says how long the player waited
 * between the end of their voice and the dispatch of their turn
 * (speech_end_to_final_ms, replyClock.ts), but not on what. This module
 * follows one utterance through dictation.ts and splits that wait. Telemetry
 * only: nothing here is read by any behaviour.
 *
 * The utterance carries a SpeechTiming (wall-clock ms, Date.now) through
 * dictation.ts and the store:
 *   speechEnd   the last voiced mic frame (the existing speechEnd)
 *   endpointAt  the end-of-utterance decision: the silence run reached
 *               END_SILENCE_MS (600 ms), the clip hit MAX_UTTERANCE_MS, or
 *               an early transcript closed it (the eager early close)
 *   sttDoneAt   the transcript was in hand (the STT pass resolved; for a pass
 *               fired before the endpoint, this can be before endpointAt)
 *   sentAt      it left the slow-speaker continuation hold (CONTINUE_HOLD_*)
 *               and went to the echo gate (settleDelivery)
 *   gateDoneAt  the echo gate answered and onUtterance fired
 *   dispatch    the turn was dispatched (the reply clock's start); between
 *               gateDoneAt and here is the store's filler hold (Backseat
 *               shares only) and synchronous bookkeeping
 *
 * Each stamp is clamped to [previous stamp, dispatch], so the five SUMMED
 * phases below add up EXACTLY to speech_end_to_final_ms (all stamps are
 * integer ms; speechEnd is rounded where it is taken). A stamp that was never
 * taken drops its phase and the next phase absorbs that time, so the
 * present phases still sum to the total.
 *
 *   endpoint_wait_ms  speechEnd -> endpointAt: the end-of-speech silence hang
 *   stt_wait_ms       endpointAt -> sttDoneAt: transcript wait after the
 *                     endpoint (0 when an eager pass had already answered)
 *   continue_hold_ms  sttDoneAt -> sentAt: the learned slow-speaker hold
 *   echo_gate_ms      sentAt -> gateDoneAt: the echo gate (a Backseat share
 *                     can wait on the screen-audio STT flush here)
 *   filler_hold_ms    gateDoneAt -> dispatch: the filler hold + bookkeeping
 *
 * Details of the STT pass that produced the transcript (not summed):
 *   stt_request_ms        the whole pass (both legs raced), request -> result
 *   stt_eager_lead_ms     how long before the endpoint the pass was sent (the
 *                         EAGER_SILENCE_MS provisional pass, or a barge's
 *                         confirming pass); 0 = sent at the endpoint
 *   stt_local_ms          the local leg (Whisper worker incl. its queue, or
 *                         main's SenseVoice), when it answered by dispatch
 *   stt_cloud_ms          the cloud leg as the renderer saw it (IPC + main)
 *   stt_cloud_encode_ms   main: Float32 -> 16-bit WAV, or lossless FLAC (T774)
 *   stt_cloud_setup_ms    main: route + session read before the request
 *   stt_cloud_upstream_ms main: the HTTP request to the proxy / ElevenLabs
 *   stt_audio_ms          the clip's length (STT time scales with it)
 *   stt_upload_bytes      (count) the body uploaded by the cloud leg (a WAV is
 *                         44 + 32 per stt_audio_ms; less means FLAC)
 *   stt_upload_format     that body: flac | wav (261222, T774)
 *   stt_flac_fallback     the route takes FLAC but this clip went up as WAV
 *                         (encoder failure, too short, or a refused FLAC)
 *   stt_local_queued      (count) local Whisper passes still owed by the
 *                         worker when this one was posted (queueing)
 *   stt_provider          whose text was used: cloud_proxy | cloud_direct |
 *                         local_whisper | local_sensevoice | none
 */
import { STT_UPLOAD_FORMATS, type SttProvider, type SttUploadFormat, type VoiceSttTiming } from '../../../../shared/ipc';

export type { SttProvider };
export type SttLocalEngine = 'whisper' | 'sensevoice';

/** One STT pass, filled by the arbiter (sttArbiter.ts). Wall-clock ms. */
export interface SttTrace {
  startAt?: number;
  doneAt?: number;
  /** Whose text the arbiter returned. */
  winner?: 'cloud' | 'local' | 'none';
  localMs?: number;
  cloudMs?: number;
  /** Main's side of the cloud leg (voice:stt `timing`). */
  cloud?: VoiceSttTiming;
  audioMs?: number;
  localEngine?: SttLocalEngine | null;
  localQueued?: number;
}

/** One utterance's way from the end of speech to its dispatch (see header). */
export interface SpeechTiming {
  speechEnd: number;
  endpointAt: number;
  stt?: SttTrace;
  sttDoneAt?: number;
  sentAt?: number;
  gateDoneAt?: number;
}

/** The summed phases, in order. Their sum is speech_end_to_final_ms. */
export const SPEECH_SUM_KEYS = [
  'endpoint_wait_ms',
  'stt_wait_ms',
  'continue_hold_ms',
  'echo_gate_ms',
  'filler_hold_ms',
] as const;

export interface SpeechPhases {
  endpoint_wait_ms?: number;
  stt_wait_ms?: number;
  continue_hold_ms?: number;
  echo_gate_ms?: number;
  filler_hold_ms?: number;
  stt_request_ms?: number;
  stt_eager_lead_ms?: number;
  stt_local_ms?: number;
  stt_cloud_ms?: number;
  stt_cloud_encode_ms?: number;
  stt_cloud_setup_ms?: number;
  stt_cloud_upstream_ms?: number;
  stt_audio_ms?: number;
}

export interface SpeechCounts {
  stt_upload_bytes?: number;
  stt_local_queued?: number;
}

function finiteMs(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function nonNeg(v: unknown): number | undefined {
  const n = finiteMs(v);
  return n !== undefined && n >= 0 ? Math.round(n) : undefined;
}

function count(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
}

export function sttProviderOf(trace: SttTrace | undefined): SttProvider | undefined {
  if (!trace?.winner) return undefined;
  if (trace.winner === 'none') return 'none';
  if (trace.winner === 'cloud') return trace.cloud?.route === 'direct' ? 'cloud_direct' : 'cloud_proxy';
  return trace.localEngine === 'sensevoice' ? 'local_sensevoice' : 'local_whisper';
}

/**
 * The sample's sub-phases for one utterance dispatched at `dispatchAt`
 * (wall clock). Empty when the timing is unusable (dispatch before the end
 * of speech: a clock step).
 */
export function speechPhasesOf(
  t: SpeechTiming | undefined,
  dispatchAt: number,
): {
  phases: SpeechPhases;
  counts: SpeechCounts;
  provider?: SttProvider;
  uploadFormat?: SttUploadFormat;
  flacFallback?: boolean;
} {
  const phases: SpeechPhases = {};
  const counts: SpeechCounts = {};
  const end = finiteMs(t?.speechEnd);
  if (!t || end === undefined || !Number.isFinite(dispatchAt) || dispatchAt < end) return { phases, counts };
  const stamps: Array<[(typeof SPEECH_SUM_KEYS)[number], number | undefined]> = [
    ['endpoint_wait_ms', finiteMs(t.endpointAt)],
    ['stt_wait_ms', finiteMs(t.sttDoneAt)],
    ['continue_hold_ms', finiteMs(t.sentAt)],
    ['echo_gate_ms', finiteMs(t.gateDoneAt)],
    ['filler_hold_ms', dispatchAt],
  ];
  let prev = end;
  for (const [key, at] of stamps) {
    if (at === undefined) continue; // the next phase absorbs this one
    const clamped = Math.min(dispatchAt, Math.max(prev, at));
    phases[key] = Math.round(clamped) - Math.round(prev);
    prev = clamped;
  }
  const s = t.stt;
  if (s) {
    const start = finiteMs(s.startAt);
    const done = finiteMs(s.doneAt);
    if (start !== undefined && done !== undefined && done >= start) phases.stt_request_ms = Math.round(done - start);
    const endpoint = finiteMs(t.endpointAt);
    if (start !== undefined && endpoint !== undefined) phases.stt_eager_lead_ms = Math.max(0, Math.round(endpoint - start));
    const pairs: Array<[keyof SpeechPhases, unknown]> = [
      ['stt_local_ms', s.localMs],
      ['stt_cloud_ms', s.cloudMs],
      ['stt_cloud_encode_ms', s.cloud?.encodeMs],
      ['stt_cloud_setup_ms', s.cloud?.setupMs],
      ['stt_cloud_upstream_ms', s.cloud?.upstreamMs],
      ['stt_audio_ms', s.audioMs],
    ];
    for (const [k, v] of pairs) {
      const n = nonNeg(v);
      if (n !== undefined) phases[k] = n;
    }
    const bytes = count(s.cloud?.bytes);
    if (bytes !== undefined) counts.stt_upload_bytes = bytes;
    const queued = count(s.localQueued);
    if (queued !== undefined) counts.stt_local_queued = queued;
  }
  const provider = sttProviderOf(s);
  const format = s?.cloud?.format;
  const uploadFormat = format && (STT_UPLOAD_FORMATS as readonly string[]).includes(format) ? format : undefined;
  const flacFallback = typeof s?.cloud?.flacFallback === 'boolean' ? s.cloud.flacFallback : undefined;
  return {
    phases,
    counts,
    ...(provider ? { provider } : {}),
    ...(uploadFormat ? { uploadFormat } : {}),
    ...(flacFallback !== undefined ? { flacFallback } : {}),
  };
}
