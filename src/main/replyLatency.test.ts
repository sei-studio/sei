/**
 * reply_latency (261106): sampling, props shape, the trust-boundary parsers
 * for the renderer and bot samples, and the chat clock's outcomes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { captureSpy } = vi.hoisted(() => ({ captureSpy: vi.fn() }));
vi.mock('./analytics', () => ({ capture: captureSpy }));

import { BUSY_REASONS, TYPING_SENT } from '../bot/brain/typingPolicy.js';
import {
  BOT_TYPING_REASONS,
  BOT_TYPING_SENT,
  REPLY_LATENCY_EVENT,
  REPLY_MS_MAX,
  parseBotReplyLatency,
  recordReplyLatency,
  replyLatencyProps,
  sampleRate,
  sanitizeRendererReplyLatency,
  startChatReplyClock,
  turnIndexBucket,
  type ReplyLatencySample,
} from './replyLatency';

beforeEach(() => captureSpy.mockClear());

describe('turnIndexBucket', () => {
  it('first / 2-5 / 6+', () => {
    expect(turnIndexBucket(1)).toBe('first');
    expect([2, 3, 4, 5].map(turnIndexBucket)).toEqual(['2-5', '2-5', '2-5', '2-5']);
    expect([6, 10, 99].map(turnIndexBucket)).toEqual(['6+', '6+', '6+']);
  });
});

describe('sampleRate', () => {
  it('sends every one of the first five turns, then every tenth', () => {
    const sent = Array.from({ length: 40 }, (_, i) => i + 1).filter((t) => sampleRate(t) > 0);
    expect(sent).toEqual([1, 2, 3, 4, 5, 10, 20, 30, 40]);
    expect(sampleRate(3)).toBe(1);
    expect(sampleRate(20)).toBe(10);
  });

  it('a bucket never mixes sample rates (per-bucket percentiles need no weights)', () => {
    const rates = (from: number, to: number): Set<number> => {
      const s = new Set<number>();
      for (let t = from; t <= to; t++) if (sampleRate(t) > 0) s.add(sampleRate(t));
      return s;
    };
    expect(rates(1, 5)).toEqual(new Set([1]));
    expect(rates(6, 500)).toEqual(new Set([10]));
  });

  it('rejects junk turn numbers', () => {
    expect(sampleRate(0)).toBe(0);
    expect(sampleRate(-1)).toBe(0);
    expect(sampleRate(1.5)).toBe(0);
    expect(sampleRate(Number.NaN)).toBe(0);
  });

  it('caps a long session at 5 + n/10 events', () => {
    const n = 200;
    let events = 0;
    for (let t = 1; t <= n; t++) if (sampleRate(t) > 0) events++;
    expect(events).toBe(5 + n / 10);
  });
});

describe('replyLatencyProps', () => {
  const base: ReplyLatencySample = { surface: 'chat', path: 'app', turn: 1, ms: 1234.6, outcome: 'replied' };

  it('shape only: closed enums, rounded raw ms, bucket and rate', () => {
    expect(replyLatencyProps(base)).toEqual({
      surface: 'chat',
      path: 'app',
      ms: 1235,
      outcome: 'replied',
      turn_index_bucket: 'first',
      sample_rate: 1,
    });
  });

  it('null for an unsampled turn', () => {
    expect(replyLatencyProps({ ...base, turn: 7 })).toBeNull();
  });

  it('clamps ms into [0, REPLY_MS_MAX]', () => {
    expect(replyLatencyProps({ ...base, ms: -5 })?.ms).toBe(0);
    expect(replyLatencyProps({ ...base, ms: 1e12 })?.ms).toBe(REPLY_MS_MAX);
    expect(replyLatencyProps({ ...base, ms: Number.NaN })?.ms).toBe(0);
  });

  it('via rides on minecraft only', () => {
    expect(replyLatencyProps({ ...base, surface: 'minecraft', path: 'in_game', via: 'action' })?.via).toBe('action');
    expect(replyLatencyProps({ ...base, via: 'say' })).not.toHaveProperty('via');
  });

  // 261123 (O5): where a voice turn's wait went.
  it('voice phases ride flat, rounded and clamped; voice only', () => {
    const phases = {
      speech_end_to_final_ms: 812.4,
      llm_request_ms: 14,
      llm_first_token_ms: 1190.5,
      line_queued_ms: 1620,
      tts_first_chunk_ms: 1e12,
    };
    expect(replyLatencyProps({ ...base, surface: 'voice', ms: 2400, phases })).toEqual({
      surface: 'voice',
      path: 'app',
      ms: 2400,
      outcome: 'replied',
      turn_index_bucket: 'first',
      sample_rate: 1,
      speech_end_to_final_ms: 812,
      llm_request_ms: 14,
      llm_first_token_ms: 1191,
      line_queued_ms: 1620,
      tts_first_chunk_ms: REPLY_MS_MAX,
    });
    // 261125: a chat sample carries only the chat keys (llm_* are shared).
    const chat = replyLatencyProps({ ...base, phases });
    expect(chat).not.toHaveProperty('speech_end_to_final_ms');
    expect(chat).not.toHaveProperty('line_queued_ms');
    expect(chat).not.toHaveProperty('tts_first_chunk_ms');
    expect(replyLatencyProps({ ...base, path: 'in_game', phases })).not.toHaveProperty('llm_first_token_ms');
  });

  it('a missing or junk phase is left out, never sent as 0', () => {
    const props = replyLatencyProps({
      ...base,
      surface: 'voice',
      phases: { line_queued_ms: Number.NaN, llm_request_ms: -3, tts_first_chunk_ms: 900 },
    });
    expect(props).not.toHaveProperty('line_queued_ms');
    expect(props).not.toHaveProperty('llm_request_ms');
    expect(props).not.toHaveProperty('llm_first_token_ms');
    expect(props?.tts_first_chunk_ms).toBe(900);
  });
});

describe('recordReplyLatency', () => {
  it('captures sampled turns through the lazy analytics import', async () => {
    recordReplyLatency({ surface: 'voice', path: 'app', turn: 2, ms: 900, outcome: 'replied' });
    await vi.waitFor(() => expect(captureSpy).toHaveBeenCalledTimes(1));
    expect(captureSpy).toHaveBeenCalledWith(REPLY_LATENCY_EVENT, {
      surface: 'voice',
      path: 'app',
      ms: 900,
      outcome: 'replied',
      turn_index_bucket: '2-5',
      sample_rate: 1,
    });
  });

  it('drops unsampled turns', () => {
    const capture = vi.fn();
    recordReplyLatency({ surface: 'voice', path: 'app', turn: 8, ms: 900, outcome: 'replied' }, capture);
    expect(capture).not.toHaveBeenCalled();
  });
});

describe('sanitizeRendererReplyLatency', () => {
  it('accepts the voice clock sample', () => {
    expect(
      sanitizeRendererReplyLatency({ surface: 'voice', path: 'in_game', turn: 3, ms: 2100, outcome: 'silent' }),
    ).toEqual({ surface: 'voice', path: 'in_game', turn: 3, ms: 2100, outcome: 'silent' });
  });

  it('keeps why an aborted voice turn was aborted (261213), and only on aborted turns', () => {
    const raw = { surface: 'voice', path: 'backseat', turn: 2, ms: 900, abort_cause: 'next_utterance', abort_stage: 'line_queued' };
    const ab = sanitizeRendererReplyLatency({ ...raw, outcome: 'aborted' })!;
    expect(ab).toMatchObject({ abortCause: 'next_utterance', abortStage: 'line_queued' });
    expect(replyLatencyProps(ab)).toMatchObject({ abort_cause: 'next_utterance', abort_stage: 'line_queued' });
    expect(sanitizeRendererReplyLatency({ ...raw, outcome: 'aborted', abort_cause: 'interrupt_button' })).toMatchObject({ abortCause: 'interrupt_button' });
    expect(sanitizeRendererReplyLatency({ ...raw, outcome: 'replied' })).not.toHaveProperty('abortCause');
    expect(sanitizeRendererReplyLatency({ ...raw, outcome: 'aborted', abort_cause: 'boredom' })).not.toHaveProperty('abortCause');
  });

  it('drops other surfaces, unknown enums, extra free text and bad numbers', () => {
    expect(sanitizeRendererReplyLatency({ surface: 'chat', path: 'app', turn: 1, ms: 1, outcome: 'replied' })).toBeNull();
    expect(sanitizeRendererReplyLatency({ surface: 'voice', path: 'app', turn: 1, ms: 1, outcome: 'great' })).toBeNull();
    expect(sanitizeRendererReplyLatency({ surface: 'voice', path: 'app', turn: 0, ms: 1, outcome: 'replied' })).toBeNull();
    expect(sanitizeRendererReplyLatency({ surface: 'voice', path: 'app', turn: 1, ms: -1, outcome: 'replied' })).toBeNull();
    expect(sanitizeRendererReplyLatency(undefined)).toBeNull();
    const extra = sanitizeRendererReplyLatency({ surface: 'voice', path: 'app', turn: 1, ms: 5, outcome: 'replied', text: 'hi there' });
    expect(extra).not.toHaveProperty('text');
  });

  it('keeps the voice phases; a bad phase drops only itself', () => {
    expect(
      sanitizeRendererReplyLatency({
        surface: 'voice',
        path: 'app',
        turn: 2,
        ms: 2600,
        outcome: 'replied',
        speech_end_to_final_ms: 900,
        llm_request_ms: 12,
        llm_first_token_ms: 1300,
        line_queued_ms: 1700,
        tts_first_chunk_ms: 'soon',
        llm_text: 'nope',
      }),
    ).toEqual({
      surface: 'voice',
      path: 'app',
      turn: 2,
      ms: 2600,
      outcome: 'replied',
      phases: { speech_end_to_final_ms: 900, llm_request_ms: 12, llm_first_token_ms: 1300, line_queued_ms: 1700 },
    });
    const neg = sanitizeRendererReplyLatency({ surface: 'voice', path: 'app', turn: 1, ms: 5, outcome: 'replied', line_queued_ms: -1 });
    expect(neg).toEqual({ surface: 'voice', path: 'app', turn: 1, ms: 5, outcome: 'replied' });
  });

  // 261215 (T696): the Backseat split.
  it('keeps the backseat phases and counts; counts are never clamped to REPLY_MS_MAX', () => {
    const raw = {
      surface: 'voice',
      path: 'backseat',
      turn: 3,
      ms: 4200,
      outcome: 'replied',
      speech_end_to_final_ms: 1300,
      frames_ms: 180,
      tick_sent_ms: 220,
      tick_received_ms: 260,
      llm_request_ms: 330,
      llm_response_ms: 2600,
      line_sent_ms: 2690,
      line_queued_ms: 2730,
      tts_first_chunk_ms: 3430,
      image_count: 3,
      image_bytes_total: 912_000,
      input_tokens: 2100,
      cache_read_tokens: 9800,
      output_tokens: 41,
    };
    const sample = sanitizeRendererReplyLatency(raw);
    expect(sample?.counts).toEqual({
      image_count: 3,
      image_bytes_total: 912_000,
      input_tokens: 2100,
      cache_read_tokens: 9800,
      output_tokens: 41,
    });
    const capture = vi.fn();
    recordReplyLatency(sample!, capture);
    const { surface: _s, path: _p, turn: _t, outcome: _o, ...rest } = raw;
    expect(capture).toHaveBeenCalledWith(REPLY_LATENCY_EVENT, {
      ...rest,
      surface: 'voice',
      path: 'backseat',
      outcome: 'replied',
      turn_index_bucket: '2-5',
      sample_rate: 1,
    });
    expect(REPLY_MS_MAX).toBeLessThan(912_000);
  });

  // 261225 (T796): whose stamps, what was in flight, model time and calls,
  // the screen-audio flush, the look note.
  it('keeps the T796 backseat fields end to end; bad enums and values drop alone', () => {
    const raw = {
      surface: 'voice',
      path: 'backseat',
      turn: 1,
      ms: 1840,
      outcome: 'replied',
      frames_ms: 60,
      tick_sent_ms: 408,
      tick_received_ms: 411,
      llm_request_ms: 426,
      llm_first_token_ms: 1146,
      seen_note_ms: 1390,
      line_sent_ms: 1518,
      line_queued_ms: 1520,
      tts_first_chunk_ms: 1772,
      llm_model_ms: 1092,
      screen_stt_flush_ms: 401,
      screen_stt_lead_ms: 1100,
      own_voice_wait_ms: 640,
      llm_calls: 1,
      line_from: 'backseat',
      turn_in_flight: 'screen',
      screen_stt_flush: 'timeout',
      own_voice_wait_on: 'comment',
    };
    const sample = sanitizeRendererReplyLatency(raw)!;
    expect(sample).toMatchObject({ lineFrom: 'backseat', turnInFlight: 'screen', screenSttFlush: 'timeout' });
    expect(sample.counts).toEqual({ llm_calls: 1 });
    const capture = vi.fn();
    recordReplyLatency(sample, capture);
    const { surface: _s, path: _p, turn: _t, outcome: _o, ...rest } = raw;
    expect(capture).toHaveBeenCalledWith(REPLY_LATENCY_EVENT, {
      ...rest,
      surface: 'voice',
      path: 'backseat',
      outcome: 'replied',
      turn_index_bucket: 'first',
      sample_rate: 1,
    });
    const bad = sanitizeRendererReplyLatency({
      ...raw,
      line_from: 'bot',
      turn_in_flight: 'busy',
      screen_stt_flush: 'slow',
      own_voice_wait_on: 'nice shot',
      llm_calls: 1.5,
      llm_model_ms: -3,
    })!;
    expect(bad).not.toHaveProperty('lineFrom');
    expect(bad).not.toHaveProperty('turnInFlight');
    expect(bad).not.toHaveProperty('screenSttFlush');
    expect(bad).not.toHaveProperty('ownVoiceWaitOn');
    expect(bad).not.toHaveProperty('counts');
    expect(bad.phases).not.toHaveProperty('llm_model_ms');
    expect(bad.phases).toMatchObject({ seen_note_ms: 1390, screen_stt_flush_ms: 401 });
    // The enums never ride a non-voice sample.
    const chat = replyLatencyProps({ surface: 'chat', path: 'app', turn: 1, ms: 5, outcome: 'replied', lineFrom: 'app', turnInFlight: 'none', screenSttFlush: 'settled' });
    expect(chat).not.toHaveProperty('line_from');
    expect(chat).not.toHaveProperty('turn_in_flight');
    expect(chat).not.toHaveProperty('screen_stt_flush');
  });

  it('keeps the T871 group-call fields end to end, and nothing that could name anybody', () => {
    const raw = { surface: 'voice', path: 'app', turn: 1, ms: 900, outcome: 'silent', companions: 3, asked_first: 'named' };
    const capture = vi.fn();
    recordReplyLatency(sanitizeRendererReplyLatency(raw)!, capture);
    expect(capture.mock.calls[0][1]).toMatchObject({ outcome: 'silent', companions: 3, asked_first: 'named' });
    const bad = replyLatencyProps(sanitizeRendererReplyLatency({ ...raw, companions: -1, asked_first: 'Marv', name: 'Marv' })!);
    expect(bad).not.toHaveProperty('companions');
    expect(bad).not.toHaveProperty('asked_first');
    expect(bad).not.toHaveProperty('name');
  });

  it('a bad count drops only itself; counts never ride on non-voice samples', () => {
    const s = sanitizeRendererReplyLatency({
      surface: 'voice',
      path: 'backseat',
      turn: 1,
      ms: 900,
      outcome: 'replied',
      image_count: 2.5,
      image_bytes_total: -4,
      output_tokens: 30,
      input_tokens: 'many',
    });
    expect(s?.counts).toEqual({ output_tokens: 30 });
    const chat = replyLatencyProps({ surface: 'chat', path: 'app', turn: 1, ms: 10, outcome: 'replied', counts: { image_count: 2 } });
    expect(chat).not.toHaveProperty('image_count');
  });

  it('a sanitized sample with phases reaches capture flat', () => {
    const capture = vi.fn();
    const s = sanitizeRendererReplyLatency({ surface: 'voice', path: 'app', turn: 1, ms: 2000, outcome: 'replied', line_queued_ms: 1500 });
    recordReplyLatency(s!, capture);
    expect(capture).toHaveBeenCalledWith(REPLY_LATENCY_EVENT, expect.objectContaining({ ms: 2000, line_queued_ms: 1500 }));
  });
});

describe('parseBotReplyLatency', () => {
  it('a game-chat line is the minecraft surface, with via', () => {
    expect(parseBotReplyLatency({ type: 'reply-latency', origin: 'game', turn: 1, ms: 1800, outcome: 'replied', via: 'say' })).toEqual({
      surface: 'minecraft',
      path: 'in_game',
      turn: 1,
      ms: 1800,
      outcome: 'replied',
      via: 'say',
    });
  });

  it('a Sei chat routed into the game is the chat surface on the in_game path', () => {
    expect(parseBotReplyLatency({ type: 'reply-latency', origin: 'app', turn: 2, ms: 3000, outcome: 'replied', via: 'say' })).toEqual({
      surface: 'chat',
      path: 'in_game',
      turn: 2,
      ms: 3000,
      outcome: 'replied',
    });
  });

  it('carries the bot phases (261126): a bad phase drops alone, never the sample', () => {
    const raw = {
      type: 'reply-latency', origin: 'game', turn: 1, ms: 9000, outcome: 'replied', via: 'say',
      dispatch_ms: 3, llm_request_ms: 40, llm_last_request_ms: 4100, llm_response_ms: 8900,
      llm_model_ms: 8700, llm_calls: 2, llm_aborted: 1, llm_rate_limited: 0, busy_at_line: 'action',
      // Junk: a negative phase, a fractional count, a free-form state, an unknown key.
      dispatch_extra_ms: 5, text: 'hello',
    };
    const s = parseBotReplyLatency(raw)!;
    expect(s.phases).toEqual({ dispatch_ms: 3, llm_request_ms: 40, llm_last_request_ms: 4100, llm_response_ms: 8900, llm_model_ms: 8700, llm_calls: 2, llm_aborted: 1, llm_rate_limited: 0 });
    expect(s.busyAtLine).toBe('action');
    const bad = parseBotReplyLatency({ ...raw, llm_response_ms: -1, llm_calls: 1.5, busy_at_line: 'typing hello' })!;
    expect(bad).not.toBeNull();
    expect(bad.phases).not.toHaveProperty('llm_response_ms');
    expect(bad.phases).not.toHaveProperty('llm_calls');
    expect(bad.busyAtLine).toBeUndefined();
    const props = replyLatencyProps(s)!;
    expect(props).toMatchObject({ surface: 'minecraft', ms: 9000, dispatch_ms: 3, llm_model_ms: 8700, llm_calls: 2, llm_aborted: 1, busy_at_line: 'action' });
    expect(props).not.toHaveProperty('text');
    expect(props).not.toHaveProperty('dispatch_extra_ms');
    // Routed app chat (chat / in_game) is bot-timed too.
    const routed = replyLatencyProps(parseBotReplyLatency({ ...raw, origin: 'app' })!)!;
    expect(routed).toMatchObject({ surface: 'chat', path: 'in_game', llm_request_ms: 40, busy_at_line: 'action' });
    // A bot key never rides a voice or app-chat sample (261225: llm_model_ms
    // is a voice key too since T796, so dispatch_ms stands in).
    const voice = replyLatencyProps({ surface: 'voice', path: 'app', turn: 1, ms: 2000, outcome: 'replied', phases: { dispatch_ms: 9 } as never, busyAtLine: 'idle' });
    expect(voice).not.toHaveProperty('dispatch_ms');
    expect(voice).not.toHaveProperty('busy_at_line');
  });

  it('carries reply_kind, addressed, other_humans and line_shape (261216, T701); junk drops alone', () => {
    const base = { type: 'reply-latency', origin: 'game', turn: 2, ms: 1500, outcome: 'replied', via: 'action' };
    const s = parseBotReplyLatency({ ...base, reply_kind: 'action_later', addressed: 'only_companion', other_humans: true, line_shape: 'short_ack' })!;
    expect(replyLatencyProps(s)).toMatchObject({
      surface: 'minecraft', via: 'action', reply_kind: 'action_later', addressed: 'only_companion', other_humans: true, line_shape: 'short_ack',
    });
    const junk = parseBotReplyLatency({ ...base, reply_kind: 'said hi', addressed: 'Steve', other_humans: 'yes', line_shape: 'get wood' })!;
    expect(junk).not.toBeNull();
    const jp = replyLatencyProps(junk)!;
    for (const k of ['reply_kind', 'addressed', 'other_humans', 'line_shape']) expect(jp).not.toHaveProperty(k);
    // reply_kind only on replied turns.
    const silent = replyLatencyProps(parseBotReplyLatency({ ...base, outcome: 'silent', via: undefined, reply_kind: 'say', line_shape: 'question' })!)!;
    expect(silent).not.toHaveProperty('reply_kind');
    expect(silent.line_shape).toBe('question');
    // A routed app chat keeps them (chat / in_game is bot-timed).
    const routed = replyLatencyProps(parseBotReplyLatency({ ...base, origin: 'app', via: 'say', reply_kind: 'say', addressed: 'direct' })!)!;
    expect(routed).toMatchObject({ surface: 'chat', path: 'in_game', reply_kind: 'say', addressed: 'direct' });
    // Never on a voice sample.
    const voice = replyLatencyProps({ surface: 'voice', path: 'in_game', turn: 1, ms: 9000, outcome: 'replied', replyKind: 'say', lineShape: 'other' });
    expect(voice).not.toHaveProperty('reply_kind');
    expect(voice).not.toHaveProperty('line_shape');
  });

  it('carries say_ready_ms, say_emit and say_early_skip (261224, T789); junk drops alone', () => {
    const base = { type: 'reply-latency', origin: 'game', turn: 1, ms: 900, outcome: 'replied', via: 'say', llm_model_ms: 880 };
    const early = replyLatencyProps(parseBotReplyLatency({ ...base, say_ready_ms: 895, say_emit: 'stream', say_early_skip: 'settled' })!)!;
    expect(early).toMatchObject({ surface: 'minecraft', say_ready_ms: 895, say_emit: 'stream', llm_model_ms: 880 });
    // A skip reason only rides a line that waited for the response.
    expect(early).not.toHaveProperty('say_early_skip');
    const late = replyLatencyProps(parseBotReplyLatency({ ...base, ms: 2400, say_ready_ms: 900, say_emit: 'response', say_early_skip: 'settled' })!)!;
    expect(late).toMatchObject({ say_emit: 'response', say_early_skip: 'settled', say_ready_ms: 900 });
    const junk = replyLatencyProps(parseBotReplyLatency({ ...base, say_ready_ms: -5, say_emit: 'soon', say_early_skip: 'coming!' })!)!;
    for (const k of ['say_ready_ms', 'say_emit', 'say_early_skip']) expect(junk).not.toHaveProperty(k);
    // Only on replied bot samples, never voice.
    const silent = replyLatencyProps(parseBotReplyLatency({ ...base, outcome: 'silent', via: undefined, say_emit: 'stream' })!)!;
    expect(silent).not.toHaveProperty('say_emit');
    const voice = replyLatencyProps({ surface: 'voice', path: 'in_game', turn: 1, ms: 900, outcome: 'replied', sayEmit: 'stream', phases: { say_ready_ms: 5 } as never });
    expect(voice).not.toHaveProperty('say_emit');
    expect(voice).not.toHaveProperty('say_ready_ms');
  });

  it('carries what Ollama measured for the call (261231, T891); junk drops alone', () => {
    const base = { type: 'reply-latency', origin: 'game', turn: 1, ms: 9000, outcome: 'replied', via: 'say' };
    const nums = {
      ollama_load_ms: 12, ollama_prompt_tokens: 17_800, ollama_cached_tokens: 14_600, ollama_prompt_ms: 5100,
      ollama_output_tokens: 38, ollama_output_ms: 2600,
    };
    expect(replyLatencyProps(parseBotReplyLatency({ ...base, ...nums })!)).toMatchObject(nums);
    const junk = replyLatencyProps(parseBotReplyLatency({ ...base, ...nums, ollama_load_ms: 'x', ollama_model: '/home/me' })!)!;
    expect(junk).not.toHaveProperty('ollama_load_ms');
    expect(junk).not.toHaveProperty('ollama_model');
    expect(junk.ollama_prompt_tokens).toBe(17_800);
  });

  it('carries how a line was sent on bot samples (261227); junk drops alone', () => {
    const base = { type: 'reply-latency', origin: 'game', turn: 1, ms: 900, outcome: 'replied', via: 'say' };
    const props = (o: object) => replyLatencyProps(parseBotReplyLatency({ ...base, ...o })!)!;
    expect([...BOT_TYPING_SENT]).toEqual([...TYPING_SENT]);
    expect([...BOT_TYPING_REASONS]).toEqual([...BUSY_REASONS]);
    expect(props({ typing_sent: 'at_once', typing_reason: 'action', typing_wait_ms: 0 })).toMatchObject({ typing_sent: 'at_once', typing_reason: 'action', typing_wait_ms: 0 });
    expect(props({ typing_sent: 'released', typing_reason: 'player_line', typing_wait_ms: 1200 })).toMatchObject({ typing_sent: 'released', typing_reason: 'player_line', typing_wait_ms: 1200 });
    const waited = props({ typing_sent: 'waited', typing_reason: 'action', typing_wait_ms: 3900 });
    expect(waited).toMatchObject({ typing_sent: 'waited', typing_wait_ms: 3900 });
    expect(waited).not.toHaveProperty('typing_reason');
    const junk = props({ typing_sent: 'later', typing_reason: 'near bob', typing_wait_ms: -1 });
    for (const k of ['typing_sent', 'typing_reason', 'typing_wait_ms']) expect(junk).not.toHaveProperty(k);
    expect(props({ outcome: 'silent', via: undefined, typing_sent: 'waited' })).not.toHaveProperty('typing_sent');
  });

  it('carries attempts and owed_end on bot samples (261227, T820); junk drops alone', () => {
    const base = { type: 'reply-latency', origin: 'game', turn: 1, ms: 21_000, outcome: 'silent' };
    for (const end of ['declined', 'acted', 'replaced', 'attempts', 'expired', 'terminal', 'stopped', 'still_trying']) {
      expect(replyLatencyProps(parseBotReplyLatency({ ...base, attempts: 4, owed_end: end })!)!).toMatchObject({ attempts: 4, owed_end: end });
    }
    const replied = replyLatencyProps(parseBotReplyLatency({ ...base, outcome: 'replied', via: 'say', attempts: 2, owed_end: 'attempts' })!)!;
    expect(replied.attempts).toBe(2);
    expect(replied).not.toHaveProperty('owed_end');
    const junk = replyLatencyProps(parseBotReplyLatency({ ...base, attempts: 0, owed_end: 'gave up on "hi"' })!)!;
    expect(junk.outcome).toBe('silent');
    for (const k of ['attempts', 'owed_end']) expect(junk).not.toHaveProperty(k);
    const voice = replyLatencyProps({ surface: 'voice', path: 'in_game', turn: 1, ms: 900, outcome: 'aborted', attempts: 2, owedEnd: 'stopped' });
    for (const k of ['attempts', 'owed_end']) expect(voice).not.toHaveProperty(k);
  });

  it('rejects anything malformed', () => {
    expect(parseBotReplyLatency({ type: 'reply-latency', origin: 'x', turn: 1, ms: 1, outcome: 'replied' })).toBeNull();
    expect(parseBotReplyLatency({ type: 'session-digest' })).toBeNull();
    expect(parseBotReplyLatency(null)).toBeNull();
  });
});

describe('startChatReplyClock', () => {
  function clock(turn = 1) {
    let t = 10_000;
    const samples: ReplyLatencySample[] = [];
    const c = startChatReplyClock({ turn, startedAt: t, now: () => t, record: (s) => samples.push(s) });
    return { c, samples, advance: (ms: number) => (t += ms) };
  }

  it('the returned reply stops the clock', () => {
    const { c, samples, advance } = clock(2);
    advance(2500);
    c.settle({ replies: [{}] });
    expect(samples).toEqual([{ surface: 'chat', path: 'app', turn: 2, ms: 2500, outcome: 'replied' }]);
  });

  it('an early pushed line (before a web lookup) stops it first; the settle is a no-op', () => {
    const { c, samples, advance } = clock();
    advance(900);
    c.replied();
    advance(4000);
    c.settle({ replies: [{}] });
    expect(samples).toEqual([{ surface: 'chat', path: 'app', turn: 1, ms: 900, outcome: 'replied' }]);
  });

  it('no replies = silent', () => {
    const { c, samples } = clock();
    c.settle({ replies: [] });
    expect(samples[0].outcome).toBe('silent');
  });

  it('a routed send records nothing (the bot times it)', () => {
    const { c, samples } = clock();
    c.settle({ replies: [], routed: true });
    c.replied();
    expect(samples).toEqual([]);
  });

  it('CHAT_ABORTED = aborted, any other rejection = error', () => {
    const a = clock();
    const e = new Error('CHAT_ABORTED');
    a.c.settle(null, e);
    expect(a.samples[0].outcome).toBe('aborted');
    const b = clock();
    b.c.settle(null, new Error('PROXY_HTTP_500'));
    expect(b.samples[0].outcome).toBe('error');
  });
});

describe('lan_check_reason (261226, T810)', () => {
  it('is sent for an app-path chat turn only', () => {
    const samples: ReplyLatencySample[] = [];
    const c = startChatReplyClock({ turn: 1, startedAt: 0, now: () => 5, record: (s) => samples.push(s) });
    c.lanWait('no_java');
    c.settle({ replies: [{}] });
    expect(samples[0].lanWait).toBe('no_java');
    expect(replyLatencyProps(samples[0])).toMatchObject({ surface: 'chat', lan_check_reason: 'no_java' });
    expect(replyLatencyProps({ ...samples[0], path: 'in_game' })).not.toHaveProperty('lan_check_reason');
    expect(replyLatencyProps({ surface: 'chat', path: 'app', turn: 1, ms: 1, outcome: 'replied' })).not.toHaveProperty('lan_check_reason');
  });
});

describe('chat phases (261125, O5)', () => {
  function clock(turn = 1) {
    let t = 10_000;
    const samples: ReplyLatencySample[] = [];
    const c = startChatReplyClock({ turn, startedAt: t, now: () => t, record: (s) => samples.push(s) });
    return { c, samples, advance: (ms: number) => (t += ms), at: () => t };
  }

  it('phases are ms since the clock started; llm_calls is a count; a later mark overwrites', () => {
    const { c, samples, advance, at } = clock();
    advance(5);
    c.mark('prompt_start_ms');
    advance(20);
    c.mark('prompt_built_ms');
    c.mark('llm_request_ms', at() + 2);
    c.mark('llm_calls', 1);
    advance(900);
    c.mark('llm_response_ms');
    c.mark('llm_calls', 2);
    advance(700);
    c.mark('llm_response_ms');
    advance(10);
    c.settle({ replies: [{}] });
    expect(samples[0]).toEqual({
      surface: 'chat',
      path: 'app',
      turn: 1,
      ms: 1635,
      outcome: 'replied',
      phases: { prompt_start_ms: 5, prompt_built_ms: 25, llm_request_ms: 27, llm_calls: 2, llm_response_ms: 1625 },
    });
  });

  it('marks after the bubble reached the renderer are ignored', () => {
    const { c, samples, advance } = clock();
    c.mark('llm_request_ms');
    advance(800);
    c.replied();
    advance(3000);
    c.mark('llm_response_ms');
    c.mark('llm_calls', 3);
    expect(samples[0].phases).toEqual({ llm_request_ms: 0 });
  });

  it('no marks = no phases key (unchanged sample shape)', () => {
    const { c, samples } = clock();
    c.settle({ replies: [{}] });
    expect(samples[0]).not.toHaveProperty('phases');
  });

  it('a bad llm_calls value is dropped', () => {
    const { c, samples } = clock();
    c.mark('llm_calls', 1.5);
    c.settle({ replies: [{}] });
    expect(samples[0]).not.toHaveProperty('phases');
  });

  it('props carry the chat phases on the app path only, clamped like ms', () => {
    const base = { surface: 'chat' as const, turn: 1, ms: 2000, outcome: 'replied' as const };
    const phases = { prompt_start_ms: 4.4, llm_request_ms: 30, llm_response_ms: 1900, llm_calls: 1, llm_first_token_ms: -5 };
    const app = replyLatencyProps({ ...base, path: 'app', phases });
    expect(app).toMatchObject({ prompt_start_ms: 4, llm_request_ms: 30, llm_response_ms: 1900, llm_calls: 1 });
    expect(app).not.toHaveProperty('llm_first_token_ms');
    // 261126: a chat routed into a live game is bot-timed: bot keys only.
    const inGame = replyLatencyProps({ ...base, path: 'in_game', phases });
    expect(inGame).not.toHaveProperty('prompt_start_ms');
    expect(inGame).toMatchObject({ llm_request_ms: 30, llm_response_ms: 1900, llm_calls: 1 });
    // A voice-only key never rides a chat sample, nor a chat-only key a voice one.
    const chatWithVoiceKey = replyLatencyProps({ ...base, path: 'app', phases: { tts_first_chunk_ms: 100 } });
    expect(chatWithVoiceKey).not.toHaveProperty('tts_first_chunk_ms');
    const voice = replyLatencyProps({ surface: 'voice', path: 'app', turn: 1, ms: 2000, outcome: 'replied', phases: { prompt_built_ms: 9 } as never });
    expect(voice).not.toHaveProperty('prompt_built_ms');
  });
});

describe('voice end-of-speech split (261218, T715)', () => {
  it('keeps the split, the STT counts and a known provider; drops an unknown provider alone', () => {
    const raw = {
      surface: 'voice',
      path: 'backseat',
      turn: 1,
      ms: 2300,
      outcome: 'replied',
      speech_end_to_final_ms: 1450,
      endpoint_wait_ms: 640,
      stt_wait_ms: 690,
      continue_hold_ms: 0,
      echo_gate_ms: 115,
      filler_hold_ms: 5,
      stt_request_ms: 1074,
      stt_eager_lead_ms: 384,
      stt_cloud_ms: 1074,
      stt_cloud_encode_ms: 1,
      stt_cloud_setup_ms: 3,
      stt_cloud_upstream_ms: 1040,
      stt_audio_ms: 2100,
      stt_local_ms: 'later',
      stt_upload_bytes: 67_244,
      stt_local_queued: 0,
      stt_provider: 'cloud_proxy',
    };
    const s = sanitizeRendererReplyLatency(raw)!;
    expect(s.sttProvider).toBe('cloud_proxy');
    const props = replyLatencyProps(s)!;
    expect(props).toMatchObject({
      endpoint_wait_ms: 640,
      stt_wait_ms: 690,
      continue_hold_ms: 0,
      echo_gate_ms: 115,
      filler_hold_ms: 5,
      stt_request_ms: 1074,
      stt_eager_lead_ms: 384,
      stt_cloud_upstream_ms: 1040,
      stt_audio_ms: 2100,
      stt_upload_bytes: 67_244,
      stt_local_queued: 0,
      stt_provider: 'cloud_proxy',
    });
    expect(props).not.toHaveProperty('stt_local_ms');
    const sum = ['endpoint_wait_ms', 'stt_wait_ms', 'continue_hold_ms', 'echo_gate_ms', 'filler_hold_ms'].reduce(
      (n, k) => n + (props[k] as number),
      0,
    );
    expect(sum).toBe(props.speech_end_to_final_ms);
    const odd = sanitizeRendererReplyLatency({ ...raw, stt_provider: 'carrier_pigeon' })!;
    expect(odd).not.toHaveProperty('sttProvider');
    expect(replyLatencyProps(odd)).not.toHaveProperty('stt_provider');
    expect(replyLatencyProps(odd)).toHaveProperty('endpoint_wait_ms', 640);
  });

  it('voice: stt_upload_format and stt_flac_fallback pass through, junk is dropped (261222, T774)', () => {
    const raw = { surface: 'voice', path: 'app', turn: 2, ms: 900, outcome: 'replied', stt_cloud_upstream_ms: 400 };
    const s = sanitizeRendererReplyLatency({ ...raw, stt_upload_format: 'flac', stt_flac_fallback: false })!;
    expect(replyLatencyProps(s)).toMatchObject({ stt_upload_format: 'flac', stt_flac_fallback: false, stt_cloud_upstream_ms: 400 });
    const back = sanitizeRendererReplyLatency({ ...raw, stt_upload_format: 'wav', stt_flac_fallback: true })!;
    expect(replyLatencyProps(back)).toMatchObject({ stt_upload_format: 'wav', stt_flac_fallback: true });
    const junk = sanitizeRendererReplyLatency({ ...raw, stt_upload_format: 'mp3', stt_flac_fallback: 'yes' })!;
    expect(replyLatencyProps(junk)).not.toHaveProperty('stt_upload_format');
    expect(replyLatencyProps(junk)).not.toHaveProperty('stt_flac_fallback');
    expect(replyLatencyProps(junk)).toHaveProperty('stt_cloud_upstream_ms', 400);
  });
});
