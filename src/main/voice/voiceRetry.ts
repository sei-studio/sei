/**
 * One more try for a voice request whose connection broke (261231, T876).
 *
 * A TTS or STT request is a POST, and Node's fetch never repeats a POST: when
 * the server (or something on the way) closes a connection as the request is
 * sent, or resets it before the answer, the request fails with "fetch failed"
 * and the line is simply not spoken. The next request opens a new connection
 * and works: exactly one line is lost. That is what a test server shows. It
 * fits the single lost lines players had, but whether their connections broke
 * this way is not proven; `net_cause` on voice_tts_failed is there to tell.
 *
 * VoiceRun sends such a request once more, immediately, on a connection of its
 * own (freshDispatcher: another pooled socket may be just as dead). It does
 * NOT try again for:
 *   - an answer with a status (limits, auth, any 4xx / 5xx): the server spoke;
 *   - no network at all (DNS, unreachable, refused, connect timeout, TLS):
 *     an immediate second try meets the same wall;
 *   - our own deadline: both tries share the one `timeoutMs`;
 *   - a line nobody waits for any more (`signal`: interrupted, call over);
 *   - a stream that already gave the player audio (the caller never asks).
 * At most one second try per request: every attempt can cost characters.
 */
import { loadAnalytics } from '../lazyAnalytics';
import { freshDispatcher } from '../../bot/net/systemProxy.js';

/** The rejection of a line whose second try was given up because nobody waits
 * for it any more. Not a failure: no notice, no caption, no analytics. */
export const VOICE_INTERRUPTED = 'VOICE_INTERRUPTED: the line was cut off';

/** Less than this left of the deadline: a second try could not finish. */
const MIN_RETRY_MS = 1_000;

/** Short token for WHY a request without a status failed. */
export type NetCause =
  | 'reset'
  | 'closed'
  | 'dns'
  | 'refused'
  | 'unreachable'
  | 'connect_timeout'
  | 'read_timeout'
  | 'tls'
  | 'other';

type Errish = { code?: unknown; syscall?: unknown; cause?: unknown; errors?: unknown; netCause?: unknown };

/** The first error in the cause chain (AggregateError members included) that
 * carries a code. */
function codedError(err: unknown): { code: string; syscall: string } | null {
  const queue: unknown[] = [err];
  for (let i = 0; i < queue.length && i < 12; i += 1) {
    const e = queue[i] as Errish | null;
    if (!e || typeof e !== 'object') continue;
    if (typeof e.code === 'string' && e.code) {
      return { code: e.code.toUpperCase(), syscall: typeof e.syscall === 'string' ? e.syscall : '' };
    }
    if (e.cause) queue.push(e.cause);
    if (Array.isArray(e.errors)) queue.push(...e.errors.slice(0, 4));
  }
  return null;
}

/** Why the transport failed, or null when `err` is not a transport failure. */
export function netCauseOf(err: unknown): NetCause | null {
  const tagged = (err as Errish | null)?.netCause;
  if (typeof tagged === 'string') return tagged as NetCause;
  const e = codedError(err);
  if (!e) return null;
  const { code, syscall } = e;
  const connecting = syscall === 'connect' || syscall === 'getaddrinfo';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'UND_ERR_CONNECT_TIMEOUT') return 'connect_timeout';
  if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return 'read_timeout';
  if (/^(CERT_|ERR_TLS|ERR_SSL|SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_|ERR_OSSL)/.test(code)) return 'tls';
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED') return 'reset';
  if (code === 'UND_ERR_SOCKET' || code === 'UND_ERR_CLOSED') return 'closed';
  if (code === 'ETIMEDOUT') return connecting ? 'connect_timeout' : 'reset';
  if (['ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETRESET', 'ENOTCONN'].includes(code)) {
    // On an open connection the route under it changed (Wi-Fi to cable, a
    // VPN): that connection is dead, a new one may well work.
    return connecting ? 'unreachable' : 'reset';
  }
  return 'other';
}

/** The connection broke under the request (as opposed to never existing). */
export function isBrokenConnection(err: unknown): boolean {
  const cause = netCauseOf(err);
  return cause === 'reset' || cause === 'closed';
}

export interface VoiceRunOptions {
  surface: 'tts' | 'stt';
  /** TtsProvider, or the STT route ('sei_cloud' / 'elevenlabs_key'). */
  provider: string;
  /** One deadline for connect + headers, shared by both tries. */
  timeoutMs: number;
  /** Aborted when nobody waits for the line any more. */
  signal?: AbortSignal;
}

export interface VoiceSend {
  res: Response;
  /** Aborts this try's body. */
  ctrl: AbortController;
}

/** One voice request: send it, and `again(err)` says whether to send it once more. */
export class VoiceRun {
  /** Epoch ms the shared deadline ends. */
  private readonly deadlineAt: number;
  private retry: { cause: NetCause; phase: 'request' | 'body' } | null = null;
  private reported = false;

  constructor(private readonly opts: VoiceRunOptions) {
    this.deadlineAt = Date.now() + opts.timeoutMs;
  }

  get retried(): boolean {
    return this.retry !== null;
  }

  /** Nobody waits for this line, and it is on its second try. */
  get interrupted(): boolean {
    return this.retried && this.opts.signal?.aborted === true;
  }

  /**
   * One try. Resolves once the headers are in; `release` ends the deadline
   * (until then it covers the body too).
   */
  async send(url: string, init: RequestInit): Promise<VoiceSend & { release: () => void }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(0, this.deadlineAt - Date.now()));
    const signal = this.opts.signal;
    // The first try has always run to its end, whoever waits; only the extra
    // one is stopped with the line.
    if (this.retried && signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    const dispatcher = this.retried ? freshDispatcher() : undefined;
    try {
      const res = await fetch(url, {
        ...init,
        signal: ctrl.signal,
        ...(dispatcher ? { dispatcher } : {}),
      } as RequestInit);
      return { res, ctrl, release: () => clearTimeout(timer) };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  /**
   * `err` came out of a try that gave the player nothing. True: send it once
   * more. Throws VOICE_INTERRUPTED when the line was cut off meanwhile.
   */
  again(err: unknown, phase: 'request' | 'body' = 'request'): boolean {
    if (this.retry) {
      if (this.interrupted) {
        this.report('interrupted');
        throw new Error(VOICE_INTERRUPTED);
      }
      this.report('failed');
      return false;
    }
    if (!isBrokenConnection(err)) return false;
    if (this.opts.signal?.aborted) {
      this.report('skipped', { cause: netCauseOf(err) ?? 'other', phase });
      throw new Error(VOICE_INTERRUPTED);
    }
    if (this.deadlineAt - Date.now() < MIN_RETRY_MS) return false;
    this.retry = { cause: netCauseOf(err) ?? 'other', phase };
    console.warn(`[sei/voice] ${this.opts.surface} connection broke (${this.retry.cause}), asking once more`);
    return true;
  }

  /** The second try got an answer, but not the result (a status). */
  refused(): void {
    if (this.retry) this.report('failed');
  }

  /** The request delivered (audio in hand, or its first chunk). */
  delivered(): void {
    if (this.retry) this.report('saved');
  }

  /** voice_retry: what became of a line whose connection broke. `skipped`:
   * it had been cut off already, so no second try was sent. Such a line used
   * to count in voice_tts_failed; all outcomes together compare with that.
   * Tokens only. */
  private report(outcome: 'saved' | 'failed' | 'interrupted' | 'skipped', broke = this.retry): void {
    if (this.reported || !broke) return;
    this.reported = true;
    const { surface, provider } = this.opts;
    const props = { surface, provider, phase: broke.phase, cause: broke.cause, outcome };
    void loadAnalytics()
      .then((a) =>
        a.captureDiagnosticThrottled('voice_retry', `${surface}|${provider}|${props.phase}|${props.cause}|${outcome}`, props, 60_000),
      )
      .catch(() => {});
  }
}

// ── Lines the renderer still waits for ──────────────────────────────────────

/** In-flight call lines by the renderer's line id (voice:tts-cancel). */
const openLines = new Map<string, AbortController>();

/** Register one line for its synthesis; `close` once it is over. */
export function openVoiceLine(lineId: string | undefined): { signal?: AbortSignal; close: () => void } {
  if (!lineId) return { close: () => {} };
  const ctrl = new AbortController();
  openLines.set(lineId, ctrl);
  return {
    signal: ctrl.signal,
    close: () => {
      if (openLines.get(lineId) === ctrl) openLines.delete(lineId);
    },
  };
}

/** The player interrupted, the call ended, or a newer turn dropped the line. */
export function cancelVoiceLine(lineId: string): void {
  openLines.get(lineId)?.abort();
}

/** Test seam. */
export function _openVoiceLineCountForTests(): number {
  return openLines.size;
}
