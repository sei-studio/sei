/**
 * voice_tts_failed (261121, T507): a companion line that could not be voiced.
 *
 * Before this, only a failure INSIDE an open stream reported anything
 * (surface_error tts_stream_*). A line whose request failed before any audio
 * arrived (fetch error, upstream status, connect timeout) or whose whole-clip
 * fetch failed was invisible, which is how a user whose connection cut off
 * every TTS transfer looked like a healthy call in analytics.
 *
 * Shape only: phase, provider and a short error class. Never the text, the
 * voice, or the raw error message.
 */
import { surfaceErrorClass } from '../surfaceErrorClass';
import { netCauseOf } from './voiceRetry';
import { loadAnalytics } from '../lazyAnalytics';

// TtsProvider lives in shared/ttsEngine (the renderer names it too, for
// read-aloud's chat_broadcast_spoken).
import type { TtsProvider } from '../../shared/ttsEngine';
export type { TtsProvider };

/**
 * pre_audio: the request failed before the first audio byte (stream path).
 * mid_stream: the stream failed after some audio had arrived.
 * clip: a whole-clip fetch failed (short lines, local voices).
 */
export type TtsFailurePhase = 'pre_audio' | 'mid_stream' | 'clip';

/** Mutable trace a synthesis call fills in as it picks its route, so the
 * failure report names the provider that actually failed. */
export interface TtsTrace {
  provider: TtsProvider;
}

export function newTtsTrace(): TtsTrace {
  return { provider: 'unknown' };
}

type TaggedError = Error & { netCause?: string; httpStatus?: number; upstreamCode?: string };

/** VOICE_TTS_FAILED for a request that never got an answer. The transport
 * reason ("fetch failed" says nothing) rides along as a token. */
export function ttsTransportError(err: unknown): Error {
  const msg = String((err as Error)?.message ?? err);
  if (msg.startsWith('VOICE_')) return err as Error;
  const out: TaggedError = new Error(`VOICE_TTS_FAILED: ${msg}`);
  const cause = netCauseOf(err);
  if (cause) out.netCause = cause;
  return out;
}

/** ElevenLabs' own error code out of an answer body ({detail: {code, status}},
 * the shape of its error reference): a snake token, never the message. */
export function upstreamErrorCode(body: string): string | null {
  try {
    const detail = (JSON.parse(body) as { detail?: { code?: unknown; status?: unknown } })?.detail;
    for (const v of [detail?.code, detail?.status]) {
      if (typeof v === 'string' && /^[a-z][a-z0-9_]{2,47}$/.test(v)) return v;
    }
  } catch {
    /* not JSON */
  }
  return null;
}

/** VOICE_TTS_FAILED for an answer with a status nothing more specific fits. */
export function ttsStatusError(status: number, body: string): Error {
  const out: TaggedError = new Error(`VOICE_TTS_FAILED: status ${status}`);
  out.httpStatus = status;
  const code = upstreamErrorCode(body);
  if (code) out.upstreamCode = code;
  return out;
}

/**
 * The error_class for a failed line, or null when the "failure" is not one
 * (a companion with no voice). Our own sentinels first, then an upstream
 * status, then the shared transport classifier. An abort is the stall
 * watchdog inside a stream, and the connect / first-byte deadline before one;
 * nothing else aborts a TTS request.
 */
export function ttsFailureClass(err: unknown, inBody: boolean): string | null {
  const msg = String((err as Error)?.message ?? err ?? '');
  if (msg.startsWith('VOICE_DISABLED')) return null;
  // 261231: cut off while its second try ran (voiceRetry.ts).
  if (msg.startsWith('VOICE_INTERRUPTED')) return null;
  if (msg.startsWith('VOICE_NO_CREDITS')) return 'no_credits';
  if (msg.startsWith('VOICE_RATE_LIMITED')) return 'rate_limited';
  if (msg.startsWith('VOICE_NO_SESSION')) return 'no_session';
  if (msg.startsWith('VOICE_NOT_CONFIGURED')) return 'not_configured';
  if (msg.startsWith('VOICE_PACK_MISSING')) return 'pack_missing';
  // 261127 (issue #59): Windows refused to load the native runtime
  // (Smart App Control / Code Integrity), see speech/runtimeFailure.ts.
  if (msg.startsWith('SPEECH_RUNTIME_FAILED: os_blocked')) return 'speech_runtime_blocked';
  if (msg.startsWith('SPEECH_RUNTIME_FAILED')) return 'speech_runtime';
  if (/^VOICE_(NOT_IN_LIBRARY|LIBRARY_UNAVAILABLE|RETIRED|ELEVEN_KEY_NO_VOICES)/.test(msg)) {
    return 'voice_unavailable';
  }
  if (msg.startsWith('VOICE_NEEDS_PAID_PLAN')) return 'needs_paid_plan';
  if (/^VOICE_ELEVEN_(QUOTA|PAYMENT)/.test(msg)) return 'payment_required';
  if (msg.startsWith('VOICE_ELEVEN_KEY_INVALID')) return 'auth';
  const status = /\bstatus (\d{3})\b/.exec(msg)?.[1];
  if (status) {
    const n = Number(status);
    if (n >= 500) return 'server_error';
    if (n === 401 || n === 403) return 'auth';
    if (n === 408 || n === 504) return 'timeout';
    if (n === 413) return 'request_too_large';
    return 'http_4xx';
  }
  const cls = surfaceErrorClass(err);
  if (cls === 'aborted') return inBody ? 'stall' : 'timeout';
  return cls;
}

/** Repeats of the same (phase, provider, class) within this window ship as
 * one event with `repeat_count`: a broken connection fails every line of a
 * call, and one event per line would bury everything else. */
const TTS_FAIL_THROTTLE_MS = 5 * 60_000;

/** Fire-and-forget report of one failed line. `inBody`: the failure came
 * from reading an open stream's body (an abort there is the stall watchdog).
 * Never throws. */
export function reportTtsFailure(
  phase: TtsFailurePhase,
  provider: TtsProvider,
  err: unknown,
  inBody = false,
): void {
  const errorClass = ttsFailureClass(err, inBody);
  if (!errorClass) return;
  const { httpStatus, upstreamCode } = (err ?? {}) as TaggedError;
  const netCause = errorClass === 'network' ? netCauseOf(err) : null;
  // 261231: why a "network" line failed, and which 4xx it was.
  const detail = {
    ...(netCause ? { net_cause: netCause } : {}),
    ...(httpStatus ? { http_status: httpStatus } : {}),
    ...(upstreamCode ? { upstream_code: upstreamCode } : {}),
  };
  void (async () => {
    try {
      const { captureDiagnosticThrottled } = await loadAnalytics();
      captureDiagnosticThrottled(
        'voice_tts_failed',
        [phase, provider, errorClass, ...Object.values(detail)].join('|'),
        { phase, provider, error_class: errorClass, ...detail },
        TTS_FAIL_THROTTLE_MS,
      );
    } catch {
      /* analytics is never load-bearing */
    }
  })();
}
