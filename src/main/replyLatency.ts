/**
 * Reply latency telemetry (261106, retention O2 item 6: "first_reply_ms on
 * chat and voice turns. No latency telemetry exists.").
 *
 * One `reply_latency` event per SAMPLED player turn: how long the player
 * waited from sending a message (or finishing an utterance) to the
 * companion's first visible or audible reply. Props, shape only:
 *   - `surface`  chat | voice | minecraft
 *   - `path`     app (the app's own chat brain) | in_game (a live game session
 *                answered: a chat routed into the bot, or a call with a
 *                companion who is in a world) | backseat (261204: a call
 *                utterance while a companion on it watches the shared screen
 *                and answers through Backseat; her own screen lines never
 *                stop or time the clock)
 *   - `ms`       raw integer milliseconds, like every other duration we send
 *                (`duration_ms`, `prev_uptime_ms`, app_hang)
 *   - `outcome`  replied | silent | error | aborted
 *   - `turn_index_bucket`  first | 2-5 | 6+ (turn number within the session)
 *   - `sample_rate` 1 or 10: how many turns this event stands for
 *   - `via`      minecraft only: say | action (what answered the line)
 *   - voice only (261123, O5), integer ms from the dispatched utterance, each
 *     absent when the turn never got there (see lib/voice/replyClock.ts):
 *     `speech_end_to_final_ms` (player's last voiced frame -> dispatch, i.e.
 *     end-of-speech wait + STT + echo gate; BEFORE `ms` starts),
 *     `llm_request_ms` (LLM request sent), `llm_first_token_ms` (first reply
 *     text token), `line_queued_ms` (first line handed to TTS),
 *     `tts_first_chunk_ms` (its first audio bytes in the renderer). `ms`
 *     minus tts_first_chunk_ms is decode and playback start.
 *     261215 (T696), same scale: `line_sent_ms` (main pushed the first line;
 *     app and backseat) and, backseat only, `frames_ms` (grid composite
 *     back), `tick_sent_ms` (tick handed to IPC), `tick_received_ms` (main
 *     got it), `llm_response_ms` (the non-streamed reply arrived). Plus
 *     counts (VOICE_COUNT_KEYS, backseat only): `image_count`,
 *     `image_bytes_total` (base64 chars uploaded), `input_tokens`,
 *     `cache_read_tokens`, `output_tokens`.
 *     261218 (T715), voice, DURATIONS (not offsets from the dispatch):
 *     `speech_end_to_final_ms` split by stage (renderer lib/voice/sttTiming.ts).
 *     `endpoint_wait_ms` (end-of-speech silence hang) + `stt_wait_ms`
 *     (transcript wait after the endpoint) + `continue_hold_ms` (slow-speaker
 *     hold) + `echo_gate_ms` + `filler_hold_ms` (filler hold + bookkeeping)
 *     add up exactly to `speech_end_to_final_ms`. Not summed: the STT pass's
 *     `stt_request_ms`, `stt_eager_lead_ms` (sent this long before the
 *     endpoint), `stt_local_ms`, `stt_cloud_ms`, main's
 *     `stt_cloud_encode_ms` / `stt_cloud_setup_ms` / `stt_cloud_upstream_ms`,
 *     `stt_audio_ms` (clip length); counts `stt_upload_bytes`,
 *     `stt_local_queued`; and `stt_provider` (STT_PROVIDERS: whose text won).
 *     261222 (T774): `stt_upload_format` (flac | wav, the cloud leg's body)
 *     and `stt_flac_fallback` (a FLAC route sent this clip as WAV).
 *     261225 (T796, O5), see lib/voice/replyClock.ts: `line_from`
 *     (VOICE_LINE_FROM, every voice path: whose main stamps the first queued
 *     line carried; on a backseat sample 'app' means another companion on the
 *     call answered first and the llm_* phases are its own), and Backseat's
 *     `turn_in_flight` (VOICE_TURN_IN_FLIGHT: what its loop was running when
 *     the tick arrived), `seen_note_ms` (offset: the private look note closed
 *     in the stream), `llm_model_ms` (DURATION: model time between the tick
 *     reaching main and the first line's push) + count `llm_calls`, and
 *     `screen_stt_flush` (SCREEN_STT_FLUSHES) + `screen_stt_flush_ms`
 *     (DURATION) for the screen-audio flush before the tick is sent.
 *     261228 (T843): `screen_stt_lead_ms` (DURATION), how long before the
 *     tick that flush had started (absent = not before it). And on every
 *     voice path `own_voice_wait_ms` (DURATION: the answer's audio was ready
 *     and another clip was playing; 0 = no wait) + `own_voice_wait_on`
 *     (OWN_VOICE_WAITS: what was playing; absent = no wait).
 *     261230 (T871), group calls only: `companions` (how many are on the
 *     call) + `asked_first` (ASKED_FIRST: did a name in the line decide the
 *     order).
 *   - minecraft, and chat on the in_game path (261126, O5): BOT_PHASE_KEYS +
 *     `busy_at_line`, timed in the bot from the player line (see below).
 *   - chat, app path only (261125, O5): CHAT_PHASE_KEYS, ms from the
 *     chat:send handler entry. NOTE the endpoints differ from voice: chat
 *     `ms` ends when the WHOLE reply is back (typed chat never streams its
 *     bubbles), voice `ms` at the first audible sample of the first streamed
 *     sentence. Compare llm_* phases across surfaces, not `ms`.
 * `backend` / `ai_provider` / `model_family` ride on every event already
 * (commonProps). No text, no character id.
 *
 * WHY SAMPLED PER-TURN EVENTS AND NOT A PER-SESSION ROLL-UP. Percentiles do not
 * merge: a session-level p50 averaged across sessions is not the p50 of
 * turns, and the question we need answered ("is the first reply of a new
 * user's session slow, on which backend?") is a per-turn percentile sliced by
 * bucket. A roll-up would also be lost whenever a session never closes
 * cleanly (crash, force quit), which is exactly when latency is suspect. So
 * every turn is sent while it is one of the session's first five (the
 * `first` and `2-5` buckets are complete, no weighting needed) and after that
 * only every tenth turn (10, 20, 30...), tagged `sample_rate: 10`. That caps a
 * session at 5 + n/10 events.
 *
 * Who measures what (the clock always runs where the player's wait is seen):
 *   - chat: main, the `chat:send` handler (ipc.ts). Starts on handler entry,
 *     stops at the first companion bubble handed to the renderer (the
 *     early "lemme check" line before a web lookup, or the returned reply).
 *     "Realistic typing" pacing is the player's chosen theater and is not
 *     included. A chat routed into a live game is timed by the bot instead.
 *   - voice: the renderer (lib/voice/replyClock.ts), from a dispatched STT
 *     final to the first audible TTS sample; sent through analytics:track and
 *     re-validated + sampled here.
 *   - minecraft (and any bot game): the bot (brain/actionStats.js), from a
 *     player chat line to the companion's say() (or a started world action);
 *     sent up the port as {type:'reply-latency'}.
 *
 * No model call, no added tokens. Dev launches send nothing: initAnalytics
 * creates no client off the stable/beta channels, so capture() is a no-op.
 */
import { z } from 'zod';
import { loadAnalytics } from './lazyAnalytics';
import type { LanWait } from './lanWatcher';
import { SPOKEN_REPLY_PATHS, SPOKEN_TURN_IN_FLIGHT, STT_PROVIDERS, STT_UPLOAD_FORMATS } from '../shared/ipc';

export const REPLY_LATENCY_EVENT = 'reply_latency';

export const REPLY_SURFACES = ['chat', 'voice', 'minecraft'] as const;
export const REPLY_OUTCOMES = ['replied', 'silent', 'error', 'aborted'] as const;
export const REPLY_PATHS = ['app', 'in_game', 'backseat'] as const;
export const REPLY_VIAS = ['say', 'action'] as const;

export type ReplySurface = (typeof REPLY_SURFACES)[number];
export type ReplyOutcome = (typeof REPLY_OUTCOMES)[number];
export type ReplyPath = (typeof REPLY_PATHS)[number];
export type ReplyVia = (typeof REPLY_VIAS)[number];
export type TurnIndexBucket = 'first' | '2-5' | '6+';

/** Anything longer is a stuck clock, not a reply; clamped so one cannot skew a mean. */
export const REPLY_MS_MAX = 10 * 60_000;
/** Every turn up to this one is sent. */
export const FULL_SAMPLE_TURNS = 5;
/** After that, one turn in this many. */
export const LATE_SAMPLE_EVERY = 10;

/** Voice-turn phase offsets (261123), ms from the dispatched utterance. */
export const VOICE_PHASE_KEYS = [
  'speech_end_to_final_ms',
  'llm_request_ms',
  'llm_first_token_ms',
  'line_queued_ms',
  'tts_first_chunk_ms',
  // 261215 (T696): see lib/voice/replyClock.ts.
  'frames_ms',
  'tick_sent_ms',
  'tick_received_ms',
  'llm_response_ms',
  'line_sent_ms',
  // 261218 (T715): durations, see lib/voice/sttTiming.ts.
  'endpoint_wait_ms',
  'stt_wait_ms',
  'continue_hold_ms',
  'echo_gate_ms',
  'filler_hold_ms',
  'stt_request_ms',
  'stt_eager_lead_ms',
  'stt_local_ms',
  'stt_cloud_ms',
  'stt_cloud_encode_ms',
  'stt_cloud_setup_ms',
  'stt_cloud_upstream_ms',
  'stt_audio_ms',
  // 261225 (T796), backseat: an offset, then two DURATIONS (replyClock.ts).
  'seen_note_ms',
  'llm_model_ms',
  'screen_stt_flush_ms',
  // 261228 (T843)
  'screen_stt_lead_ms',
  'own_voice_wait_ms',
] as const;
export type VoicePhaseKey = (typeof VOICE_PHASE_KEYS)[number];
export type VoicePhases = Partial<Record<VoicePhaseKey, number>>;

/**
 * 261215 (T696): voice-turn counts (Backseat): the request's images and
 * their base64 size, and the response's token usage. Integers, not ms, so
 * they are never clamped to REPLY_MS_MAX; anything above COUNT_MAX is junk.
 */
export const VOICE_COUNT_KEYS = [
  'image_count',
  'image_bytes_total',
  'input_tokens',
  'cache_read_tokens',
  'output_tokens',
  // 261218 (T715): the cloud STT upload and the local Whisper queue.
  'stt_upload_bytes',
  'stt_local_queued',
  // 261225 (T796), backseat: LLM requests started before the first line.
  'llm_calls',
  // 261230 (T871), group calls: companions on the call.
  'companions',
] as const;
export type VoiceCountKey = (typeof VOICE_COUNT_KEYS)[number];
export type VoiceCounts = Partial<Record<VoiceCountKey, number>>;
export const COUNT_MAX = 100_000_000;

/**
 * Typed-chat phase offsets (261125, O5), ms from the chat:send handler entry
 * (the same start as `ms`), each absent when the turn never got there. The
 * llm_* keys mean what they mean on voice. Typed chat does not stream on
 * Anthropic (cloud, BYOK), so there `llm_first_token_ms` is absent and
 * `llm_response_ms - llm_request_ms` is the whole model round trip; the
 * ChatGPT plan streams, so it has both.
 *   - `prompt_start_ms`   prompt assembly begins (routing checks, character +
 *                         config read, the player's row written)
 *   - `lan_check_ms`      the fresh world-detection pass finished (it runs
 *                         alongside the prompt build since 261125)
 *   - `prompt_built_ms`   the prompt is ready (reads, system blocks, notes)
 *   - `provider_ready_ms` the LLM provider is built (session read, SDK client,
 *                         the ChatGPT plan's model lookup)
 *   - `llm_request_ms`    the first LLM request went out
 *   - `llm_first_token_ms` first reply text token (streaming transports only)
 *   - `llm_response_ms`   the response that carried the first shown bubble
 *   - `llm_calls`         LLM round trips before it (a COUNT, not ms: tool hops)
 * `ms - llm_response_ms` is our post-processing (split, persist, stamp).
 */
export const CHAT_PHASE_KEYS = [
  'prompt_start_ms',
  'lan_check_ms',
  'prompt_built_ms',
  'provider_ready_ms',
  'llm_request_ms',
  'llm_first_token_ms',
  'llm_response_ms',
  'llm_calls',
] as const;
export type ChatPhaseKey = (typeof CHAT_PHASE_KEYS)[number];
export type ChatPhases = Partial<Record<ChatPhaseKey, number>>;

/**
 * Bot-timed turn phases (261126, O5, T554): a minecraft sample, or a Sei chat
 * routed into a live game (surface chat, path in_game). Measured in the bot
 * (brain/actionStats.js), integer ms from the player line's arrival (the same
 * start as `ms`), each absent when the turn never got there:
 *   - `dispatch_ms`          the brain picked the line up (FSM dispatch, or a
 *                            preempt folding it into a parked call)
 *   - `llm_request_ms`       the first LLM request after the line went out
 *   - `llm_last_request_ms`  the request whose response carried the reply
 *   - `llm_response_ms`      that response arrived (absent when the reply went
 *                            out mid-stream: an early say())
 *   - `llm_model_ms`         total time an LLM call was in flight inside the
 *                            wait. `ms - llm_model_ms` is client time:
 *                            queueing, turn builds, inline tools (web search
 *                            included), emit
 *   - `say_ready_ms`         (261224, T789) the reply's say() input was
 *                            complete in the streamed response. Absent on a
 *                            provider that does not stream. With `say_emit`
 *                            'stream' the line went out right then, so
 *                            `ms` and `llm_model_ms` end there too.
 *   - `llm_calls`            COUNT of LLM requests after the line, the reply's
 *                            own included (tool rounds, retries)
 *   - `llm_aborted`          COUNT of calls in the wait that were aborted or
 *                            timed out (preempt restarts, timeout retries)
 *   - `llm_rate_limited`     COUNT of calls the bot's client-side rate limit
 *                            dropped in the wait (no request went out)
 *   - `typing_wait_ms`       (261227) DURATION, not an offset, and not part of
 *                            `ms`: from her decision to the line in the
 *                            in-game chat. See BOT_TYPING_SENT.
 *   - `ollama_*`             (261231, T891) only for a model on the player's
 *                            computer, Ollama's own numbers for the call that
 *                            carried the reply: DURATIONS `ollama_load_ms`,
 *                            `ollama_prompt_ms` (reading what was not cached),
 *                            `ollama_output_ms`; COUNTS `ollama_prompt_tokens`
 *                            (the whole prompt), `ollama_cached_tokens`
 *                            (absent = Ollama older than 2026-09),
 *                            `ollama_output_tokens`
 * plus `busy_at_line` (BOT_BUSY_AT_LINE): what the brain was doing when the
 * line came in.
 */
export const BOT_PHASE_KEYS = [
  'dispatch_ms',
  'llm_request_ms',
  'llm_last_request_ms',
  'llm_response_ms',
  'llm_model_ms',
  'say_ready_ms',
  'llm_calls',
  'llm_aborted',
  'llm_rate_limited',
  'typing_wait_ms',
  'ollama_load_ms',
  'ollama_prompt_tokens',
  'ollama_cached_tokens',
  'ollama_prompt_ms',
  'ollama_output_tokens',
  'ollama_output_ms',
] as const;
export type BotPhaseKey = (typeof BOT_PHASE_KEYS)[number];
export type BotPhases = Partial<Record<BotPhaseKey, number>>;
export const BOT_BUSY_AT_LINE = ['idle', 'llm', 'action', 'turn'] as const;
export type BotBusyAtLine = (typeof BOT_BUSY_AT_LINE)[number];

export interface ReplyLatencySample {
  surface: ReplySurface;
  path: ReplyPath;
  /** 1-based turn number within the surface's session. */
  turn: number;
  ms: number;
  outcome: ReplyOutcome;
  via?: ReplyVia;
  /**
   * Where the turn's time went: voice (VOICE_PHASE_KEYS), app-path chat
   * (CHAT_PHASE_KEYS) or a bot-timed turn (BOT_PHASE_KEYS).
   */
  phases?: VoicePhases | ChatPhases | BotPhases;
  /** 261226 (T810), app-path chat only: why the world check took its time (lanWatcher.ts LAN_WAITS). */
  lanWait?: LanWait;
  /** Voice only (261215): VOICE_COUNT_KEYS. */
  counts?: VoiceCounts;
  /** Bot-timed turns only: what the brain was doing when the line came in. */
  busyAtLine?: BotBusyAtLine;
  /** 261213, voice 'aborted' turns only: why, and how far the reply had got. */
  abortCause?: (typeof VOICE_ABORT_CAUSES)[number];
  abortStage?: (typeof VOICE_ABORT_STAGES)[number];
  /** 261218 (T715), voice only: whose transcript the turn used. */
  sttProvider?: (typeof STT_PROVIDERS)[number];
  /** 261222 (T774), voice only: the cloud STT upload format, and whether a
   * FLAC route fell back to WAV for this clip. */
  sttUploadFormat?: (typeof STT_UPLOAD_FORMATS)[number];
  sttFlacFallback?: boolean;
  /** 261225 (T796), voice only (see VOICE_LINE_FROM). */
  lineFrom?: (typeof VOICE_LINE_FROM)[number];
  turnInFlight?: (typeof VOICE_TURN_IN_FLIGHT)[number];
  screenSttFlush?: (typeof SCREEN_STT_FLUSHES)[number];
  /** 261228 (T843): what a ready answer waited behind. */
  ownVoiceWaitOn?: (typeof OWN_VOICE_WAITS)[number];
  /** 261230 (T871), group calls (replyClock.ts). */
  askedFirst?: (typeof ASKED_FIRST)[number];
  /** 261216, bot-timed turns only (see BOT_REPLY_KINDS). */
  replyKind?: (typeof BOT_REPLY_KINDS)[number];
  addressed?: (typeof BOT_ADDRESSED)[number];
  otherHumans?: boolean;
  lineShape?: (typeof BOT_LINE_SHAPES)[number];
  /** 261224 (T789), bot-timed say() replies only (see BOT_SAY_EMITS). */
  sayEmit?: (typeof BOT_SAY_EMITS)[number];
  sayEarlySkip?: (typeof BOT_SAY_EARLY_SKIPS)[number];
  /** 261227 (T820), bot-timed turns only: tries at the line, and why it was given up (BOT_OWED_ENDS). */
  attempts?: number;
  owedEnd?: (typeof BOT_OWED_ENDS)[number];
  /** 261227, bot-timed say() replies shown in the game's chat (see BOT_TYPING_SENT). */
  typingSent?: (typeof BOT_TYPING_SENT)[number];
  typingReason?: (typeof BOT_TYPING_REASONS)[number];
}
export const VOICE_ABORT_CAUSES = ['next_utterance', 'call_reset', 'call_end', 'interrupt_button'] as const;
/**
 * 261225 (T796), voice (lib/voice/replyClock.ts): whose main stamps the
 * turn's first queued line carried ('none' = no stamps), what Backseat's loop
 * was running when the player's tick arrived, and how its screen-audio flush
 * ended.
 */
export const VOICE_LINE_FROM = [...SPOKEN_REPLY_PATHS, 'none'] as const;
export const VOICE_TURN_IN_FLIGHT = SPOKEN_TURN_IN_FLIGHT;
export const SCREEN_STT_FLUSHES = ['skipped', 'settled', 'timeout'] as const;
export const OWN_VOICE_WAITS = ['answer', 'comment', 'other'] as const;
/** 261230 (T871), voice: a name in the line decided who was asked first, or all were asked at once. */
export const ASKED_FIRST = ['named', 'everyone'] as const;
/** 261218 (T715), voice: whose transcript the turn used (renderer sttTiming.ts). */
export { STT_PROVIDERS };
/**
 * 261216 (T701), bot-timed turns: what answered a replied line (bot
 * actionStats.js REPLY_KINDS), who the line was for, and its shape (computed
 * in the bot from the text; only the enum crosses the port).
 */
export const BOT_REPLY_KINDS = ['say', 'action_same_turn', 'action_later', 'say_suppressed'] as const;
export const BOT_ADDRESSED = ['named', 'direct', 'only_companion', 'no'] as const;
export const BOT_LINE_SHAPES = ['question', 'short_ack', 'yes_no', 'other'] as const;
/**
 * 261224 (T789), bot-timed say() replies (bot actionStats.js SAY_EMITS /
 * SAY_EARLY_SKIPS): did the line go out at its say() block's close in the
 * stream ('stream', the early say) or after the whole response
 * ('response'), and, when a line that was ready mid-stream still waited,
 * why. `say_emit: 'stream'` share is the success signal; `say_early_skip`
 * the fallback classes.
 */
export const BOT_SAY_EMITS = ['stream', 'response'] as const;
export const BOT_SAY_EARLY_SKIPS = ['death', 'line_before', 'no_text', 'settled', 'stale'] as const;
/**
 * 261227 (T820), bot-timed turns with no answer: how the line ended (bot
 * actionStats.js OWED_ENDS, where each value is explained).
 */
export const BOT_OWED_ENDS = ['declined', 'acted', 'replaced', 'attempts', 'expired', 'refused', 'terminal', 'stopped', 'still_trying'] as const;
/**
 * 261227, bot-timed say() replies in the game's chat: how the line waited for
 * "realistic typing" (bot typingPolicy.js TYPING_SENT and BUSY_REASONS, where
 * each value is explained). `waited` = the calm typing feel.
 */
export const BOT_TYPING_SENT = ['off', 'at_once', 'waited', 'released'] as const;
export const BOT_TYPING_REASONS = ['dying', 'action', 'errand', 'threat', 'just_acted', 'low_health', 'player_low_health', 'following', 'unknown', 'player_line'] as const;
export const VOICE_ABORT_STAGES = ['before_line', 'line_queued'] as const;

function clampMs(v: number): number {
  return Math.min(REPLY_MS_MAX, Math.max(0, Math.round(Number.isFinite(v) ? v : 0)));
}

export function turnIndexBucket(turn: number): TurnIndexBucket {
  if (turn <= 1) return 'first';
  if (turn <= FULL_SAMPLE_TURNS) return '2-5';
  return '6+';
}

/** How many turns one sent event for this turn stands for; 0 = not sent. */
export function sampleRate(turn: number): 0 | 1 | 10 {
  if (!Number.isInteger(turn) || turn < 1) return 0;
  if (turn <= FULL_SAMPLE_TURNS) return 1;
  return turn % LATE_SAMPLE_EVERY === 0 ? LATE_SAMPLE_EVERY : 0;
}

/** The event props for a sample, or null when this turn is not sampled. */
export function replyLatencyProps(s: ReplyLatencySample): Record<string, string | number | boolean> | null {
  const rate = sampleRate(s.turn);
  if (rate === 0) return null;
  const props: Record<string, string | number | boolean> = {
    surface: s.surface,
    path: s.path,
    ms: clampMs(s.ms),
    outcome: s.outcome,
    turn_index_bucket: turnIndexBucket(s.turn),
    sample_rate: rate,
    ...(s.surface === 'minecraft' && s.via ? { via: s.via } : {}),
  };
  const botTimed = s.surface === 'minecraft' || (s.surface === 'chat' && s.path === 'in_game');
  const keys: readonly string[] | null =
    s.surface === 'voice'
      ? VOICE_PHASE_KEYS
      : s.surface === 'chat' && s.path === 'app'
        ? CHAT_PHASE_KEYS
        : botTimed
          ? BOT_PHASE_KEYS
          : null;
  if (keys && s.phases) {
    const phases = s.phases as Record<string, number | undefined>;
    for (const k of keys) {
      const v = phases[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) props[k] = clampMs(v);
    }
  }
  if (s.surface === 'chat' && s.path === 'app' && s.lanWait) props.lan_check_reason = s.lanWait;
  if (s.surface === 'voice' && s.counts) {
    const counts = s.counts as Record<string, number | undefined>;
    for (const k of VOICE_COUNT_KEYS) {
      const v = counts[k];
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= COUNT_MAX) props[k] = v;
    }
  }
  if (botTimed && s.busyAtLine && (BOT_BUSY_AT_LINE as readonly string[]).includes(s.busyAtLine)) {
    props.busy_at_line = s.busyAtLine;
  }
  if (botTimed) {
    if (s.outcome === 'replied' && s.replyKind && (BOT_REPLY_KINDS as readonly string[]).includes(s.replyKind)) {
      props.reply_kind = s.replyKind;
    }
    if (s.addressed && (BOT_ADDRESSED as readonly string[]).includes(s.addressed)) props.addressed = s.addressed;
    if (typeof s.otherHumans === 'boolean') props.other_humans = s.otherHumans;
    if (s.lineShape && (BOT_LINE_SHAPES as readonly string[]).includes(s.lineShape)) props.line_shape = s.lineShape;
    if (s.outcome === 'replied' && s.sayEmit && (BOT_SAY_EMITS as readonly string[]).includes(s.sayEmit)) {
      props.say_emit = s.sayEmit;
      if (s.sayEmit === 'response' && s.sayEarlySkip && (BOT_SAY_EARLY_SKIPS as readonly string[]).includes(s.sayEarlySkip)) {
        props.say_early_skip = s.sayEarlySkip;
      }
    }
    if (s.outcome === 'replied' && s.typingSent && (BOT_TYPING_SENT as readonly string[]).includes(s.typingSent)) {
      props.typing_sent = s.typingSent;
      if ((s.typingSent === 'at_once' || s.typingSent === 'released') && s.typingReason && (BOT_TYPING_REASONS as readonly string[]).includes(s.typingReason)) {
        props.typing_reason = s.typingReason;
      }
    }
    if (typeof s.attempts === 'number' && Number.isInteger(s.attempts) && s.attempts >= 1 && s.attempts <= COUNT_MAX) props.attempts = s.attempts;
    if (s.outcome !== 'replied' && s.owedEnd && (BOT_OWED_ENDS as readonly string[]).includes(s.owedEnd)) props.owed_end = s.owedEnd;
  }
  if (s.surface === 'voice' && s.sttProvider && (STT_PROVIDERS as readonly string[]).includes(s.sttProvider)) {
    props.stt_provider = s.sttProvider;
  }
  if (s.surface === 'voice' && s.sttUploadFormat && (STT_UPLOAD_FORMATS as readonly string[]).includes(s.sttUploadFormat)) {
    props.stt_upload_format = s.sttUploadFormat;
  }
  if (s.surface === 'voice' && typeof s.sttFlacFallback === 'boolean') props.stt_flac_fallback = s.sttFlacFallback;
  if (s.surface === 'voice') {
    if (s.lineFrom && (VOICE_LINE_FROM as readonly string[]).includes(s.lineFrom)) props.line_from = s.lineFrom;
    if (s.turnInFlight && (VOICE_TURN_IN_FLIGHT as readonly string[]).includes(s.turnInFlight)) {
      props.turn_in_flight = s.turnInFlight;
    }
    if (s.screenSttFlush && (SCREEN_STT_FLUSHES as readonly string[]).includes(s.screenSttFlush)) {
      props.screen_stt_flush = s.screenSttFlush;
    }
    if (s.ownVoiceWaitOn && (OWN_VOICE_WAITS as readonly string[]).includes(s.ownVoiceWaitOn)) {
      props.own_voice_wait_on = s.ownVoiceWaitOn;
    }
    if (s.askedFirst && (ASKED_FIRST as readonly string[]).includes(s.askedFirst)) props.asked_first = s.askedFirst;
  }
  if (s.outcome === 'aborted' && s.abortCause) props.abort_cause = s.abortCause;
  if (s.outcome === 'aborted' && s.abortStage) props.abort_stage = s.abortStage;
  return props;
}

type CaptureFn = (event: string, props: Record<string, unknown>) => void;

/**
 * Send one sample if its turn is sampled. Fire-and-forget, never throws.
 * `capture` is a test seam; production uses the shared lazy analytics import.
 */
export function recordReplyLatency(s: ReplyLatencySample, capture?: CaptureFn): void {
  try {
    const props = replyLatencyProps(s);
    if (!props) return;
    if (capture) {
      capture(REPLY_LATENCY_EVENT, props);
      return;
    }
    void loadAnalytics()
      .then((a) => a.capture(REPLY_LATENCY_EVENT, props))
      .catch(() => {});
  } catch {
    /* analytics is never load-bearing */
  }
}

const TurnSchema = z.number().int().min(1).max(100_000);
const MsSchema = z.number().finite().min(0);

/**
 * The renderer's voice sample (analytics:track, event `reply_latency`). Only
 * the voice surface is measured there, so anything else is dropped; the props
 * are rebuilt from closed enums so nothing free-form can ride along.
 */
/** A bad phase drops only that phase, never the sample it rides on. */
const PhaseSchema = z.number().finite().min(0).optional().catch(undefined);
/** 261215: a bad count drops only that count. */
const CountSchema = z.number().int().min(0).max(COUNT_MAX).optional().catch(undefined);

const RendererSampleSchema = z.object({
  surface: z.literal('voice'),
  path: z.enum(REPLY_PATHS),
  turn: TurnSchema,
  ms: MsSchema,
  outcome: z.enum(REPLY_OUTCOMES),
  speech_end_to_final_ms: PhaseSchema,
  llm_request_ms: PhaseSchema,
  llm_first_token_ms: PhaseSchema,
  line_queued_ms: PhaseSchema,
  tts_first_chunk_ms: PhaseSchema,
  frames_ms: PhaseSchema,
  tick_sent_ms: PhaseSchema,
  tick_received_ms: PhaseSchema,
  llm_response_ms: PhaseSchema,
  line_sent_ms: PhaseSchema,
  endpoint_wait_ms: PhaseSchema,
  stt_wait_ms: PhaseSchema,
  continue_hold_ms: PhaseSchema,
  echo_gate_ms: PhaseSchema,
  filler_hold_ms: PhaseSchema,
  stt_request_ms: PhaseSchema,
  stt_eager_lead_ms: PhaseSchema,
  stt_local_ms: PhaseSchema,
  stt_cloud_ms: PhaseSchema,
  stt_cloud_encode_ms: PhaseSchema,
  stt_cloud_setup_ms: PhaseSchema,
  stt_cloud_upstream_ms: PhaseSchema,
  stt_audio_ms: PhaseSchema,
  seen_note_ms: PhaseSchema,
  llm_model_ms: PhaseSchema,
  screen_stt_flush_ms: PhaseSchema,
  screen_stt_lead_ms: PhaseSchema,
  own_voice_wait_ms: PhaseSchema,
  own_voice_wait_on: z.enum(OWN_VOICE_WAITS).optional().catch(undefined),
  llm_calls: CountSchema,
  companions: CountSchema,
  asked_first: z.enum(ASKED_FIRST).optional().catch(undefined),
  line_from: z.enum(VOICE_LINE_FROM).optional().catch(undefined),
  turn_in_flight: z.enum(VOICE_TURN_IN_FLIGHT).optional().catch(undefined),
  screen_stt_flush: z.enum(SCREEN_STT_FLUSHES).optional().catch(undefined),
  stt_upload_bytes: CountSchema,
  stt_local_queued: CountSchema,
  stt_provider: z.enum(STT_PROVIDERS).optional().catch(undefined),
  stt_upload_format: z.enum(STT_UPLOAD_FORMATS).optional().catch(undefined),
  stt_flac_fallback: z.boolean().optional().catch(undefined),
  image_count: CountSchema,
  image_bytes_total: CountSchema,
  input_tokens: CountSchema,
  cache_read_tokens: CountSchema,
  output_tokens: CountSchema,
  abort_cause: z.enum(VOICE_ABORT_CAUSES).optional().catch(undefined),
  abort_stage: z.enum(VOICE_ABORT_STAGES).optional().catch(undefined),
});

export function sanitizeRendererReplyLatency(raw: unknown): ReplyLatencySample | null {
  const r = RendererSampleSchema.safeParse(raw);
  if (!r.success) return null;
  const d = r.data;
  const phases: VoicePhases = {};
  for (const k of VOICE_PHASE_KEYS) {
    const v = d[k];
    if (v !== undefined) phases[k] = v;
  }
  const counts: VoiceCounts = {};
  for (const k of VOICE_COUNT_KEYS) {
    const v = d[k];
    if (v !== undefined) counts[k] = v;
  }
  return {
    surface: d.surface,
    path: d.path,
    turn: d.turn,
    ms: d.ms,
    outcome: d.outcome,
    ...(Object.keys(phases).length ? { phases } : {}),
    ...(Object.keys(counts).length ? { counts } : {}),
    ...(d.stt_provider ? { sttProvider: d.stt_provider } : {}),
    ...(d.stt_upload_format ? { sttUploadFormat: d.stt_upload_format } : {}),
    ...(d.stt_flac_fallback !== undefined ? { sttFlacFallback: d.stt_flac_fallback } : {}),
    ...(d.line_from ? { lineFrom: d.line_from } : {}),
    ...(d.turn_in_flight ? { turnInFlight: d.turn_in_flight } : {}),
    ...(d.screen_stt_flush ? { screenSttFlush: d.screen_stt_flush } : {}),
    ...(d.own_voice_wait_on ? { ownVoiceWaitOn: d.own_voice_wait_on } : {}),
    ...(d.asked_first ? { askedFirst: d.asked_first } : {}),
    ...(d.outcome === 'aborted' && d.abort_cause ? { abortCause: d.abort_cause } : {}),
    ...(d.outcome === 'aborted' && d.abort_stage ? { abortStage: d.abort_stage } : {}),
  };
}

/** The bot's {type:'reply-latency'} port message (a separate process: re-validated). */
const BotSampleSchema = z.object({
  type: z.literal('reply-latency'),
  /** 'game' = a line typed in the game's own chat; 'app' = a Sei chat message routed in. */
  origin: z.enum(['game', 'app']),
  turn: TurnSchema,
  ms: MsSchema,
  outcome: z.enum(REPLY_OUTCOMES),
  via: z.enum(REPLY_VIAS).optional(),
  // 261126: phases (BOT_PHASE_KEYS). A bad one drops alone, never the sample.
  dispatch_ms: PhaseSchema,
  llm_request_ms: PhaseSchema,
  llm_last_request_ms: PhaseSchema,
  llm_response_ms: PhaseSchema,
  llm_model_ms: PhaseSchema,
  say_ready_ms: PhaseSchema,
  llm_calls: z.number().int().min(0).max(10_000).optional().catch(undefined),
  llm_aborted: z.number().int().min(0).max(10_000).optional().catch(undefined),
  llm_rate_limited: z.number().int().min(0).max(10_000).optional().catch(undefined),
  // 261231 (T891): numbers from Ollama. Counts share the phases' ceiling.
  ollama_load_ms: PhaseSchema,
  ollama_prompt_tokens: PhaseSchema,
  ollama_cached_tokens: PhaseSchema,
  ollama_prompt_ms: PhaseSchema,
  ollama_output_tokens: PhaseSchema,
  ollama_output_ms: PhaseSchema,
  busy_at_line: z.enum(BOT_BUSY_AT_LINE).optional().catch(undefined),
  // 261216 (T701): closed enums; a bad one drops alone.
  reply_kind: z.enum(BOT_REPLY_KINDS).optional().catch(undefined),
  addressed: z.enum(BOT_ADDRESSED).optional().catch(undefined),
  other_humans: z.boolean().optional().catch(undefined),
  line_shape: z.enum(BOT_LINE_SHAPES).optional().catch(undefined),
  // 261224 (T789): early say success / fallback class.
  say_emit: z.enum(BOT_SAY_EMITS).optional().catch(undefined),
  say_early_skip: z.enum(BOT_SAY_EARLY_SKIPS).optional().catch(undefined),
  // 261227 (T820): tries at the line, and why it was given up.
  attempts: z.number().int().min(1).max(COUNT_MAX).optional().catch(undefined),
  owed_end: z.enum(BOT_OWED_ENDS).optional().catch(undefined),
  // 261227: how the line waited to be typed.
  typing_wait_ms: PhaseSchema,
  typing_sent: z.enum(BOT_TYPING_SENT).optional().catch(undefined),
  typing_reason: z.enum(BOT_TYPING_REASONS).optional().catch(undefined),
});

export function parseBotReplyLatency(raw: unknown): ReplyLatencySample | null {
  const r = BotSampleSchema.safeParse(raw);
  if (!r.success) return null;
  const d = r.data;
  const phases: BotPhases = {};
  for (const k of BOT_PHASE_KEYS) {
    const v = d[k];
    if (v !== undefined) phases[k] = v;
  }
  const extra = {
    ...(Object.keys(phases).length ? { phases } : {}),
    ...(d.busy_at_line ? { busyAtLine: d.busy_at_line } : {}),
    ...(d.outcome === 'replied' && d.reply_kind ? { replyKind: d.reply_kind } : {}),
    ...(d.addressed ? { addressed: d.addressed } : {}),
    ...(typeof d.other_humans === 'boolean' ? { otherHumans: d.other_humans } : {}),
    ...(d.line_shape ? { lineShape: d.line_shape } : {}),
    ...(d.outcome === 'replied' && d.say_emit ? { sayEmit: d.say_emit } : {}),
    ...(d.outcome === 'replied' && d.say_emit === 'response' && d.say_early_skip ? { sayEarlySkip: d.say_early_skip } : {}),
    ...(d.attempts !== undefined ? { attempts: d.attempts } : {}),
    ...(d.outcome !== 'replied' && d.owed_end ? { owedEnd: d.owed_end } : {}),
    ...(d.typing_sent ? { typingSent: d.typing_sent } : {}),
    ...(d.typing_reason ? { typingReason: d.typing_reason } : {}),
  };
  // A chat typed in the app and answered by the live game session is still a
  // chat-surface wait (the reply shows in the chat window); its path says who
  // answered it.
  return d.origin === 'app'
    ? { surface: 'chat', path: 'in_game', turn: d.turn, ms: d.ms, outcome: d.outcome, ...extra }
    : { surface: 'minecraft', path: 'in_game', turn: d.turn, ms: d.ms, outcome: d.outcome, ...(d.via ? { via: d.via } : {}), ...extra };
}

/** One chat turn's clock (main side). Every method after the first that resolves is a no-op. */
export interface ChatReplyClock {
  /** A companion bubble reached the renderer. */
  replied(): void;
  /**
   * Stamp a phase (CHAT_PHASE_KEYS). `at` is a Date.now() wall-clock time
   * (default now), stored as ms since the clock started; `llm_calls` takes
   * the count itself. A later mark of the same key overwrites; marks after
   * the turn finished are ignored, so a phase always describes the wait the
   * player saw.
   */
  mark(key: ChatPhaseKey, at?: number): void;
  /** Why the turn's world check took its time (261226, T810). */
  lanWait(why: LanWait): void;
  /** The turn ended: the send's result or rejection. */
  settle(result: { replies: unknown[]; routed?: boolean } | null, err?: unknown): void;
}

export function isChatAbortError(err: unknown): boolean {
  const e = err as { name?: string; message?: string; code?: string } | null;
  return e?.code === 'CHAT_ABORTED' || e?.message === 'CHAT_ABORTED' || e?.name === 'AbortError';
}

export function startChatReplyClock(opts: {
  turn: number;
  startedAt: number;
  now?: () => number;
  record?: (s: ReplyLatencySample) => void;
}): ChatReplyClock {
  const now = opts.now ?? Date.now;
  const record = opts.record ?? ((s: ReplyLatencySample) => recordReplyLatency(s));
  let done = false;
  const phases: ChatPhases = {};
  let lanWait: LanWait | undefined;
  const finish = (outcome: ReplyOutcome): void => {
    if (done) return;
    done = true;
    record({
      surface: 'chat',
      path: 'app',
      turn: opts.turn,
      ms: now() - opts.startedAt,
      outcome,
      ...(Object.keys(phases).length ? { phases: { ...phases } } : {}),
      ...(lanWait ? { lanWait } : {}),
    });
  };
  return {
    replied: () => finish('replied'),
    mark: (key, at) => {
      if (done) return;
      if (key === 'llm_calls') {
        if (typeof at === 'number' && Number.isInteger(at) && at >= 0) phases.llm_calls = at;
        return;
      }
      const t = at ?? now();
      if (Number.isFinite(t)) phases[key] = Math.max(0, t - opts.startedAt);
    },
    lanWait: (why) => {
      lanWait = why;
    },
    settle: (result, err) => {
      if (done) return;
      if (result) {
        // Routed into a live game: the bot times that wait (origin 'app').
        if (result.routed) {
          done = true;
          return;
        }
        finish(result.replies.length > 0 ? 'replied' : 'silent');
        return;
      }
      finish(isChatAbortError(err) ? 'aborted' : 'error');
    },
  };
}
