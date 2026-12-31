/**
 * Voice reply clock (261106, `reply_latency` surface voice).
 *
 * How long the player waits on a call: from a dispatched utterance (the STT
 * final the director turns into a turn) to the first AUDIBLE sample of a
 * companion clip (the audio queue's onAudible, the one honest "sound is
 * coming out now" signal). Turn numbers count utterances within one call.
 *
 * Outcomes:
 *   - replied: a companion clip became audible.
 *   - aborted: a new utterance superseded the turn (barge-in), or the call
 *     ended, before anything played.
 *   - silent: every off-game companion's turn returned and nothing was queued
 *     to speak (a "(silence)" answer), or nothing at all within
 *     VOICE_REPLY_GIVE_UP_MS (an in-game companion's reply comes back long
 *     after its send, so only the give-up timer can call that one silent).
 *   - error: the director gave up retrying a failed turn, or a line was
 *     queued but no audio played by the give-up timer (TTS failed).
 *
 * The renderer only measures. The sample goes to main through
 * analytics:track, where it is re-validated, sampled and sent
 * (src/main/replyLatency.ts). Shape only: no text, no ids.
 *
 * Phases (261123, O5 voice latency). `ms` alone could not say where the
 * ~3s goes, so the sample also carries where the turn had got to, each in
 * ms from the same dispatch (absent when that point was never reached):
 *   - speech_end_to_final_ms: BEFORE the clock. From the end of the
 *     player's voice (the last voiced mic frame) to the dispatch: the
 *     end-of-speech silence wait, STT and the echo gate. The player waits
 *     through this too, it just is not in `ms`.
 *   - llm_request_ms: main sent the LLM request (IPC, transcript write,
 *     prompt build, provider setup before it).
 *   - llm_first_token_ms: the first reply text token arrived in main.
 *   - line_queued_ms: the first companion line was handed to TTS (the
 *     first sentence finished generating, then the push to the renderer).
 *   - tts_first_chunk_ms: that line's first audio bytes reached the
 *     renderer (TTS request, provider time to first byte, the trip back).
 *   - `ms` (audible) minus that is decode and playback start.
 * The two llm_* stamps come from main as wall-clock times on the first
 * pushed line (SpokenLineContext.replyTiming), so they are converted with
 * the wall clock, not performance.now(). In-game turns have no llm_* (the
 * bot answers), and a Kokoro clip has no tts_first_chunk_ms.
 *
 * 261215 (T696, O5): Backseat replies were ~1.75 s later to line_queued_ms
 * than app ones, with nothing saying where. More points on the same scale
 * (ms from the dispatch, absent when never reached):
 *   - frames_ms (backseat): the renderer's grid composite for this line came
 *     back (worker decode + composite + JPEG encode).
 *   - tick_sent_ms (backseat): the tick was handed to IPC: the composite AND
 *     the screen-audio transcript flush (they run side by side) were done.
 *     tick_sent_ms - frames_ms > 0 means the flush was the longer of the two.
 *   - tick_received_ms (backseat): main received the tick (IPC of the grids).
 *     llm_request_ms - tick_received_ms is main's turn setup and prompt build.
 *   - llm_response_ms (backseat): the model's response arrived. Backseat does
 *     not stream its text, so this is the whole reply generated, and there is
 *     no llm_first_token_ms on that path.
 *   - line_sent_ms (app and backseat): main pushed the first line to the
 *     renderer (app: the first sentence finished streaming; both: its chat
 *     row written). line_queued_ms - line_sent_ms is the push + renderer.
 * And counts, not times (VoiceReplyCounts, backseat only): image_count and
 * image_bytes_total (base64 characters of the request's images, about 4/3 of
 * the JPEG bytes: the upload), input_tokens (uncached), cache_read_tokens,
 * output_tokens, from the response's usage when reported.
 *
 * 261218 (T715, O5): speech_end_to_final_ms split by stage (durations, not
 * offsets from the dispatch; see sttTiming.ts for each field). endpoint_wait_ms
 * + stt_wait_ms + continue_hold_ms + echo_gate_ms + filler_hold_ms add up
 * exactly to speech_end_to_final_ms (a stage that was never stamped is absent
 * and the next one carries its time). Beside them, not summed: the STT pass's
 * own stt_request_ms, stt_eager_lead_ms, stt_local_ms, stt_cloud_ms and main's
 * stt_cloud_encode_ms / _setup_ms / _upstream_ms, stt_audio_ms, the counts
 * stt_upload_bytes and stt_local_queued, and stt_provider (whose text won).
 * 261222 (T774): stt_upload_format (flac | wav) and stt_flac_fallback, so
 * stt_cloud_upstream_ms can be compared by upload format.
 * Read at the dispatch, so a losing leg that had not answered yet is absent.
 *
 * 261225 (T796, O5): what a Backseat sample could not say yet.
 *   - line_from (every voice path): whose main stamps the turn's first queued
 *     line carried: 'backseat' (the Backseat turn answering this utterance),
 *     'app' (an app-path voice turn: on a Backseat-path sample, ANOTHER
 *     companion on the call answered first, and every llm_* phase is that
 *     companion's) or 'none' (no stamps: an in-game line, the opening look, a
 *     line from an older turn). Backseat stamped nothing before 0.7.5-beta,
 *     so the ~2% of 0.7.3/0.7.4 Backseat samples with llm_request_ms (p50
 *     ~25 ms, all with llm_first_token_ms) were this 'app' case.
 *   - turn_in_flight (backseat): what Backseat's loop was running when the
 *     player's tick reached main: 'none', 'screen' (an unprompted look, which
 *     the tick preempted) or 'player' (the answer to their previous line).
 *     Every reply_latency sample is a player's spoken line by construction;
 *     unprompted screen lines never start or stop the clock (261204).
 *   - seen_note_ms (backseat, streamed replies): the private look note closed
 *     in the stream. The spoken line is written after it, so
 *     seen_note_ms - llm_first_token_ms is the note and line_sent_ms -
 *     seen_note_ms the first sentence (plus its chat row).
 *   - llm_model_ms (backseat): a DURATION, total ms an LLM request of the
 *     turn was in flight between main getting the tick and pushing the first
 *     line; llm_calls (a count): how many had started by then (a web lookup's
 *     follow-up or the control intent check add to the reply's own call).
 *   - screen_stt_flush (backseat) 'skipped' | 'settled' | 'timeout' and
 *     screen_stt_flush_ms (a DURATION): the screen-audio transcript flush
 *     that runs beside the composite before the tick is sent
 *     (USER_STT_FLUSH_WAIT_MS bounds it).
 *
 * 261228 (T843): the flush now starts when the player stops talking.
 *   - screen_stt_lead_ms (backseat, a DURATION): how long before the tick was
 *     built the pass covering their speech had started; absent when none had.
 *     screen_stt_flush 'timeout' with screen_stt_flush_ms near 0 = that pass
 *     had used up its wait already, so the tick left without it at once.
 *   - own_voice_wait_ms (every voice path, a DURATION): how long this turn's
 *     first line sat in the audio queue with its audio ready while another
 *     clip played; 0 = it did not wait. own_voice_wait_on says what had the
 *     playhead when it was ready: 'answer' (her answer to an earlier line, or
 *     her opening line), 'comment' (a line she said on her own) or 'other'
 *     (another companion); absent when it did not wait. Both absent = the
 *     answer was never heard.
 *     `ms` still ends at the first non-ambient clip, which can be the next
 *     sentence of an OLDER answer (line_queued_ms is absent then: 1 in 22
 *     answered Backseat samples of 0.7.4, p50 ~0.3 s). Such a sample keeps
 *     every value it had at that moment and is sent once this turn's own
 *     answer sounds, or the turn ends, so it can carry the wait too.
 *
 * 261230 (T871), group calls only (two or more companions):
 *   - companions: how many were on the call.
 *   - asked_first: 'named' = one companion's name in the line decided the
 *     order, and somebody waited for her; 'everyone' = all asked at once.
 *   A line nobody answered is outcome 'silent' here as on any call: the turns
 *   of those who waited count, so it is known only after theirs.
 */
import type { QueueBlocker, QueueWait } from './queueWait';
import { speechPhasesOf, type SpeechCounts, type SpeechPhases, type SpeechTiming, type SttProvider } from './sttTiming';
import type { SpokenReplyPath, SpokenTurnInFlight, SttUploadFormat } from '../../../../shared/ipc';

export type VoiceReplyOutcome = 'replied' | 'silent' | 'error' | 'aborted';
export type VoiceReplyPath = 'app' | 'in_game' | 'backseat';
/**
 * 261213: why a turn ended 'aborted' (a quarter of Backseat turns did, with
 * no way to tell which). next_utterance = the player said something else
 * before hearing a reply (a split sentence, a filler, impatience with a slow
 * answer); call_reset / call_end = the call restarted or ended;
 * interrupt_button (261231) = they pressed it, and the answer is dropped. Stage is how
 * far the reply had got: no line yet, or a line queued but not yet audible.
 */
export type VoiceAbortCause = 'next_utterance' | 'call_reset' | 'call_end' | 'interrupt_button';
export type VoiceAbortStage = 'before_line' | 'line_queued';

/** Phase offsets, integer ms from the dispatch (see the header). */
export interface VoiceReplyPhases {
  speech_end_to_final_ms?: number;
  llm_request_ms?: number;
  llm_first_token_ms?: number;
  line_queued_ms?: number;
  tts_first_chunk_ms?: number;
  frames_ms?: number;
  tick_sent_ms?: number;
  tick_received_ms?: number;
  llm_response_ms?: number;
  line_sent_ms?: number;
  /** 261225 (T796), see the header. */
  seen_note_ms?: number;
  llm_model_ms?: number;
  screen_stt_flush_ms?: number;
  /** 261228 (T843), see the header. */
  screen_stt_lead_ms?: number;
  own_voice_wait_ms?: number;
}

/** 261215 (T696): request size and usage for the turn's first line (see the header). */
export interface VoiceReplyCounts {
  image_count?: number;
  image_bytes_total?: number;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  /** 261225 (T796): LLM requests started before the first line (see the header). */
  llm_calls?: number;
}

/** 261225 (T796): whose stamps the first queued line carried ('none' = no stamps). */
export type VoiceLineFrom = SpokenReplyPath | 'none';
/** 261225 (T796): how a Backseat tick's screen-audio flush ended. */
export type ScreenSttFlush = 'skipped' | 'settled' | 'timeout';

/** 261215 (T696): the points the renderer stamps itself on a Backseat turn. */
export type VoiceRendererStage = 'frames_ms' | 'tick_sent_ms';

export interface VoiceReplySample extends VoiceReplyPhases, VoiceReplyCounts, SpeechPhases, SpeechCounts {
  surface: 'voice';
  /** 261218 (T715): whose transcript the turn used (sttTiming.ts). */
  stt_provider?: SttProvider;
  /** 261222 (T774): the cloud leg's upload body, and whether a FLAC route
   * fell back to WAV for this clip (sttTiming.ts). */
  stt_upload_format?: SttUploadFormat;
  stt_flac_fallback?: boolean;
  path: VoiceReplyPath;
  turn: number;
  ms: number;
  outcome: VoiceReplyOutcome;
  abort_cause?: VoiceAbortCause;
  abort_stage?: VoiceAbortStage;
  /** 261225 (T796), see the header. */
  line_from?: VoiceLineFrom;
  turn_in_flight?: SpokenTurnInFlight;
  screen_stt_flush?: ScreenSttFlush;
  /** 261228 (T843), see the header. */
  own_voice_wait_on?: QueueBlocker;
  /** 261230 (T871), see the header. */
  companions?: number;
  asked_first?: VoiceAskedFirst;
}
export type VoiceAskedFirst = 'named' | 'everyone';
/** 261230 (T871): who was on the call for a line, and in what order they were asked. */
export interface VoiceLineRoom {
  companions: number;
  askedFirst: VoiceAskedFirst;
}

/** Main's wall-clock stamps for the send that produced a line (SpokenLineContext.replyTiming). */
export interface VoiceLineTiming {
  llmStartAt?: number;
  firstTokenAt?: number;
  /** 261215 (T696), see SpokenReplyTiming in shared/ipc.ts. */
  lineSentAt?: number;
  tickAt?: number;
  llmResponseAt?: number;
  imageCount?: number;
  imageBytes?: number;
  inputTokens?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  /** 261225 (T796), see SpokenReplyTiming. */
  path?: SpokenReplyPath;
  seenClosedAt?: number;
  llmCalls?: number;
  llmModelMs?: number;
  turnInFlight?: SpokenTurnInFlight;
}

/** No audible reply by now: the turn is over (in-game replies get up to ~22s). */
export const VOICE_REPLY_GIVE_UP_MS = 45_000;
/** After the sends return, a streamed line can still be in flight over IPC. */
export const VOICE_SETTLE_GRACE_MS = 1_500;

export interface VoiceReplyClockDeps {
  now: () => number;
  /** Wall clock (Date.now), for stamps taken in another process or by the mic. */
  wallNow?: () => number;
  report: (sample: VoiceReplySample) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  giveUpMs?: number;
  settleGraceMs?: number;
}

export interface VoiceReplyClock {
  /** A call opened: turn numbers restart. Drops a pending turn as aborted. */
  reset(): void;
  /** A player utterance was dispatched as turn `seq` (the director's token).
   * `speechEndAt`: wall-clock end of the player's voice, when the mic knows it.
   * `speech` (261218, T715): that wait split by stage (sttTiming.ts).
   * `room` (261230, T871): sent on a group call. */
  utterance(seq: number, path: VoiceReplyPath, speechEndAt?: number, speech?: SpeechTiming, room?: VoiceLineRoom): void;
  /** A companion line was queued for TTS. For the turn's FIRST line, returns
   * the callback to run when that line's first audio bytes arrive; else null. */
  lineQueued(timing?: VoiceLineTiming): (() => void) | null;
  /** 261215 (T696): turn `seq` reached a renderer-side point (first stamp kept). */
  stage(seq: number, key: VoiceRendererStage): void;
  /** 261225 (T796): how turn `seq`'s screen-audio flush ended (first report kept). */
  screenFlush(seq: number, how: ScreenSttFlush, ms: number, leadMs?: number): void;
  /** 261228 (T843): a companion line was queued (after lineQueued; `first` =
   * the turn's first line). Returns what to run when its clip first sounds,
   * just before audible(). */
  clip(first: boolean): (wait: QueueWait) => void;
  /** A companion clip produced its first audible sample. */
  audible(): void;
  /** Every off-game send for turn `seq` returned. */
  settled(seq: number): void;
  /** The director gave up on a failed turn for `seq`. */
  failed(seq: number): void;
  /** 261231 (T871): the player pressed the interrupt button. */
  stopped(): void;
  /** The call ended. */
  end(): void;
}

interface Pending {
  seq: number;
  turn: number;
  path: VoiceReplyPath;
  t0: number;
  /** Wall-clock time of the dispatch, for the cross-process stamps. */
  wall0: number;
  queued: boolean;
  failed: boolean;
  timers: unknown[];
  phases: VoiceReplyPhases;
  counts: VoiceReplyCounts;
  /** 261225 (T796): enums (see the header). */
  lineFrom?: VoiceLineFrom;
  turnInFlight?: SpokenTurnInFlight;
  screenFlush?: ScreenSttFlush;
  /** 261228 (T843): the sample as it was when an older turn's clip ended it. */
  ended?: VoiceReplySample;
  wait?: QueueWait;
  /** 261218 (T715): snapshotted at the dispatch. */
  speech: ReturnType<typeof speechPhasesOf>;
  /** 261230 (T871) */
  room?: VoiceLineRoom;
}

/** A non-negative integer offset, or undefined (a clock that stepped backwards
 * or a stamp from before this turn is dropped, never sent as 0). */
function offset(at: number | undefined, from: number): number | undefined {
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  const d = Math.round(at - from);
  return d >= 0 ? d : undefined;
}

/** A count from main: a non-negative integer, or undefined. */
function count(n: number | undefined): number | undefined {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined;
}

export function createVoiceReplyClock(deps: VoiceReplyClockDeps): VoiceReplyClock {
  const giveUpMs = deps.giveUpMs ?? VOICE_REPLY_GIVE_UP_MS;
  const graceMs = deps.settleGraceMs ?? VOICE_SETTLE_GRACE_MS;
  const wallNow = deps.wallNow ?? Date.now;
  let turn = 0;
  let pending: Pending | null = null;
  /** The clip about to be reported audible, when it was queued with clip(). */
  let heard: { turn: Pending | null; first: boolean; wait: QueueWait } | null = null;

  const sampleOf = (p: Pending, outcome: VoiceReplyOutcome, cause?: VoiceAbortCause): VoiceReplySample => ({
    surface: 'voice',
    path: p.path,
    turn: p.turn,
    ms: Math.max(0, Math.round(deps.now() - p.t0)),
    outcome,
    ...(outcome === 'aborted' && cause
      ? { abort_cause: cause, abort_stage: p.queued ? ('line_queued' as const) : ('before_line' as const) }
      : {}),
    ...p.phases,
    ...p.counts,
    ...p.speech.phases,
    ...p.speech.counts,
    ...(p.speech.provider ? { stt_provider: p.speech.provider } : {}),
    ...(p.speech.uploadFormat ? { stt_upload_format: p.speech.uploadFormat } : {}),
    ...(p.speech.flacFallback !== undefined ? { stt_flac_fallback: p.speech.flacFallback } : {}),
    ...(p.lineFrom ? { line_from: p.lineFrom } : {}),
    ...(p.turnInFlight ? { turn_in_flight: p.turnInFlight } : {}),
    ...(p.screenFlush ? { screen_stt_flush: p.screenFlush } : {}),
    ...(p.room && p.room.companions > 1 ? { companions: p.room.companions, asked_first: p.room.askedFirst } : {}),
  });

  const resolve = (outcome: VoiceReplyOutcome, cause?: VoiceAbortCause): void => {
    const p = pending;
    if (!p) return;
    pending = null;
    for (const h of p.timers) deps.clearTimer(h);
    try {
      deps.report({
        ...(p.ended ?? sampleOf(p, outcome, cause)),
        ...(p.wait ? { own_voice_wait_ms: Math.max(0, Math.round(p.wait.ms)) } : {}),
        ...(p.wait?.behind ? { own_voice_wait_on: p.wait.behind } : {}),
      });
    } catch {
      /* telemetry never breaks a call */
    }
  };

  /** Resolve only if `p` is still the pending turn when the timer fires. */
  const later = (p: Pending, ms: number, decide: () => VoiceReplyOutcome | null): void => {
    p.timers.push(
      deps.setTimer(() => {
        if (pending !== p) return;
        const outcome = decide();
        if (outcome) resolve(outcome);
      }, ms),
    );
  };

  return {
    reset() {
      resolve('aborted', 'call_reset');
      turn = 0;
    },
    utterance(seq, path, speechEndAt, speech, room) {
      resolve('aborted', 'next_utterance');
      turn += 1;
      const wall0 = wallNow();
      const phases: VoiceReplyPhases = {};
      // The mic's end of speech is before the dispatch: measured the other way.
      const heard = typeof speechEndAt === 'number' ? offset(wall0, speechEndAt) : undefined;
      if (heard !== undefined) phases.speech_end_to_final_ms = heard;
      // 261218 (T715): only when the split has the same end of speech.
      const split =
        heard !== undefined && speech && speech.speechEnd === speechEndAt
          ? speechPhasesOf(speech, wall0)
          : { phases: {}, counts: {} };
      const p: Pending = {
        seq,
        turn,
        path,
        t0: deps.now(),
        wall0,
        queued: false,
        failed: false,
        timers: [],
        phases,
        counts: {},
        speech: split,
        room,
      };
      pending = p;
      later(p, giveUpMs, () => (p.queued || p.failed ? 'error' : 'silent'));
    },
    lineQueued(timing) {
      const p = pending;
      if (!p) return null;
      const first = !p.queued;
      p.queued = true;
      if (!first) return null;
      p.phases.line_queued_ms = Math.max(0, Math.round(deps.now() - p.t0));
      const llmRequest = offset(timing?.llmStartAt, p.wall0);
      const firstToken = offset(timing?.firstTokenAt, p.wall0);
      if (llmRequest !== undefined) p.phases.llm_request_ms = llmRequest;
      if (firstToken !== undefined) p.phases.llm_first_token_ms = firstToken;
      // 261215 (T696): main's other stamps and the request's counts.
      const fromMain: Array<[keyof VoiceReplyPhases, number | undefined]> = [
        ['tick_received_ms', timing?.tickAt],
        ['llm_response_ms', timing?.llmResponseAt],
        ['line_sent_ms', timing?.lineSentAt],
        // 261225 (T796)
        ['seen_note_ms', timing?.seenClosedAt],
      ];
      for (const [k, at] of fromMain) {
        const v = offset(at, p.wall0);
        if (v !== undefined) p.phases[k] = v;
      }
      const counts: Array<[keyof VoiceReplyCounts, number | undefined]> = [
        ['image_count', timing?.imageCount],
        ['image_bytes_total', timing?.imageBytes],
        ['input_tokens', timing?.inputTokens],
        ['cache_read_tokens', timing?.cacheReadTokens],
        ['output_tokens', timing?.outputTokens],
        ['llm_calls', timing?.llmCalls],
      ];
      for (const [k, n] of counts) {
        const v = count(n);
        if (v !== undefined) p.counts[k] = v;
      }
      // 261225 (T796): a duration (not an offset), and whose stamps these are.
      const modelMs = count(typeof timing?.llmModelMs === 'number' ? Math.round(timing.llmModelMs) : undefined);
      if (modelMs !== undefined) p.phases.llm_model_ms = modelMs;
      p.lineFrom = timing?.path === 'app' || timing?.path === 'backseat' ? timing.path : 'none';
      const inFlight = timing?.turnInFlight;
      if (inFlight === 'none' || inFlight === 'screen' || inFlight === 'player') p.turnInFlight = inFlight;
      let fired = false;
      return () => {
        if (fired || pending !== p) return;
        fired = true;
        p.phases.tts_first_chunk_ms = Math.max(0, Math.round(deps.now() - p.t0));
      };
    },
    stage(seq, key) {
      const p = pending;
      if (!p || p.seq !== seq || p.phases[key] !== undefined) return;
      p.phases[key] = Math.max(0, Math.round(deps.now() - p.t0));
    },
    screenFlush(seq, how, ms, leadMs) {
      const p = pending;
      if (!p || p.seq !== seq || p.screenFlush !== undefined) return;
      p.screenFlush = how;
      if (Number.isFinite(ms) && ms >= 0) p.phases.screen_stt_flush_ms = Math.round(ms);
      const lead = offset(leadMs, 0);
      if (lead !== undefined) p.phases.screen_stt_lead_ms = lead;
    },
    clip(first) {
      const turn = pending;
      return (wait) => {
        heard = { turn, first, wait };
      };
    },
    audible() {
      const h = heard;
      heard = null;
      const p = pending;
      if (!p) return;
      if (h && h.turn !== p) {
        p.ended ??= sampleOf(p, 'replied');
        return;
      }
      if (h?.first) p.wait = h.wait;
      resolve('replied');
    },
    settled(seq) {
      const p = pending;
      if (!p || p.seq !== seq || p.queued) return;
      later(p, graceMs, () => (p.queued ? null : p.failed ? 'error' : 'silent'));
    },
    failed(seq) {
      if (pending && pending.seq === seq) pending.failed = true;
    },
    stopped() {
      resolve('aborted', 'interrupt_button');
    },
    end() {
      resolve('aborted', 'call_end');
    },
  };
}
