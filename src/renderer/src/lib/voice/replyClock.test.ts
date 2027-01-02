/**
 * Voice reply clock (261106): utterance -> first audible clip, per call.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createVoiceReplyClock,
  VOICE_REPLY_GIVE_UP_MS,
  VOICE_SETTLE_GRACE_MS,
  type VoiceReplySample,
} from './replyClock';

let t = 0;
/** Wall clock (Date.now stand-in), kept at a fixed offset from `t`. */
const WALL_OFFSET = 1_700_000_000_000;
let timers: { at: number; fn: () => void; id: number }[] = [];
let nextId = 1;
let samples: VoiceReplySample[] = [];

function advance(ms: number): void {
  const until = t + ms;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const next = timers[0];
    if (!next || next.at > until) break;
    timers.shift();
    t = next.at;
    next.fn();
  }
  t = until;
}

function make() {
  return createVoiceReplyClock({
    now: () => t,
    wallNow: () => t + WALL_OFFSET,
    report: (s) => samples.push(s),
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimer: (h) => {
      timers = timers.filter((x) => x.id !== h);
    },
  });
}

beforeEach(() => {
  t = 1000;
  timers = [];
  samples = [];
});

describe('voice reply clock', () => {
  it('replied at the first audible clip, numbered within the call', () => {
    const c = make();
    c.reset();
    c.utterance(1, 'app');
    advance(1800);
    c.lineQueued();
    advance(600);
    c.audible();
    c.audible(); // a second clip of the same reply is not another turn
    c.utterance(2, 'app');
    advance(1000);
    c.audible();
    expect(samples).toEqual([
      { surface: 'voice', path: 'app', turn: 1, ms: 2400, outcome: 'replied', line_queued_ms: 1800, line_from: 'none' },
      { surface: 'voice', path: 'app', turn: 2, ms: 1000, outcome: 'replied' },
    ]);
    expect(timers).toHaveLength(0);
  });

  it('a barge-in utterance aborts the waiting turn', () => {
    const c = make();
    c.utterance(1, 'in_game');
    advance(700);
    c.utterance(2, 'in_game');
    expect(samples).toEqual([
      { surface: 'voice', path: 'in_game', turn: 1, ms: 700, outcome: 'aborted', abort_cause: 'next_utterance', abort_stage: 'before_line' },
    ]);
  });

  it('the interrupt button aborts, whatever was queued, and is not a failure (T871)', () => {
    const c = make();
    c.utterance(1, 'app');
    c.lineQueued();
    advance(300);
    c.stopped();
    c.settled(1);
    advance(60_000);
    expect(samples).toMatchObject([{ turn: 1, outcome: 'aborted', ms: 300, abort_cause: 'interrupt_button', abort_stage: 'line_queued' }]);
  });

  it('hanging up aborts; a new call restarts the turn count', () => {
    const c = make();
    c.utterance(1, 'app');
    c.audible();
    c.utterance(2, 'app');
    advance(300);
    c.end();
    expect(samples[1]).toMatchObject({ turn: 2, outcome: 'aborted', ms: 300, abort_cause: 'call_end' });
    expect(samples[0]).not.toHaveProperty('abort_cause');
    c.reset();
    c.utterance(5, 'app');
    c.audible();
    expect(samples[2].turn).toBe(1);
  });

  it('settled with nothing queued is silent after the grace', () => {
    const c = make();
    c.utterance(1, 'app');
    advance(1200);
    c.settled(1);
    advance(VOICE_SETTLE_GRACE_MS - 1);
    expect(samples).toEqual([]);
    advance(1);
    expect(samples).toEqual([{ surface: 'voice', path: 'app', turn: 1, ms: 1200 + VOICE_SETTLE_GRACE_MS, outcome: 'silent' }]);
  });

  it('a straggler line inside the grace keeps the turn open for its audio', () => {
    const c = make();
    c.utterance(1, 'app');
    c.settled(1);
    advance(500);
    c.lineQueued();
    advance(VOICE_SETTLE_GRACE_MS);
    expect(samples).toEqual([]);
    advance(400);
    c.audible();
    expect(samples[0]).toMatchObject({ outcome: 'replied', ms: 900 + VOICE_SETTLE_GRACE_MS });
  });

  it('a settle or failure for a stale turn is ignored', () => {
    const c = make();
    c.utterance(1, 'app');
    c.utterance(2, 'app'); // turn 1 aborted
    c.failed(1);
    c.settled(1);
    advance(VOICE_SETTLE_GRACE_MS);
    expect(samples.map((s) => s.outcome)).toEqual(['aborted']);
    c.audible();
    expect(samples[1]).toMatchObject({ turn: 2, outcome: 'replied' });
  });

  it('the director giving up = error', () => {
    const c = make();
    c.utterance(1, 'app');
    c.failed(1);
    c.settled(1);
    advance(VOICE_SETTLE_GRACE_MS);
    expect(samples[0]).toMatchObject({ outcome: 'error' });
  });

  it('give-up timer: silent with nothing queued (in-game), error when a queued line never played', () => {
    const c = make();
    c.utterance(1, 'in_game');
    advance(VOICE_REPLY_GIVE_UP_MS);
    expect(samples[0]).toMatchObject({ outcome: 'silent', ms: VOICE_REPLY_GIVE_UP_MS });
    c.utterance(2, 'app');
    c.lineQueued();
    advance(VOICE_REPLY_GIVE_UP_MS);
    expect(samples[1]).toMatchObject({ outcome: 'error', turn: 2 });
  });

  it('audio with no pending turn (a greeting, a reaction) reports nothing', () => {
    const c = make();
    c.reset();
    c.lineQueued();
    c.audible();
    c.end();
    expect(samples).toEqual([]);
  });

  // 261123 (O5): where the wait went.
  describe('phases', () => {
    it('stamps every phase of a cloud turn, from the same dispatch', () => {
      const c = make();
      const wall = (): number => t + WALL_OFFSET;
      const spokeUntil = wall() - 300; // the player stopped talking 300ms ago...
      advance(0);
      c.utterance(1, 'app', spokeUntil - 650); // ...plus the 650ms the mic + STT took
      const dispatched = wall();
      advance(1600);
      const firstAudio = c.lineQueued({ llmStartAt: dispatched + 12, firstTokenAt: dispatched + 1100 });
      expect(firstAudio).toBeTypeOf('function');
      advance(500);
      firstAudio!();
      advance(150);
      firstAudio!(); // once only
      c.audible();
      expect(samples).toEqual([
        {
          surface: 'voice',
          path: 'app',
          turn: 1,
          ms: 2250,
          outcome: 'replied',
          speech_end_to_final_ms: 950,
          llm_request_ms: 12,
          llm_first_token_ms: 1100,
          line_queued_ms: 1600,
          line_from: 'none',
          tts_first_chunk_ms: 2100,
        },
      ]);
    });

    // 261215 (T696): where a Backseat reply's extra wait goes.
    it('a backseat turn: renderer stages, main stamps and counts, all from the same dispatch', () => {
      const c = make();
      const wall = (): number => t + WALL_OFFSET;
      c.utterance(7, 'backseat', wall() - 1300);
      const dispatched = wall();
      advance(180);
      c.stage(7, 'frames_ms');
      advance(40);
      c.stage(7, 'tick_sent_ms');
      advance(10);
      c.stage(7, 'tick_sent_ms'); // first stamp kept
      c.stage(6, 'frames_ms'); // another turn's stage is ignored
      advance(2500);
      const firstAudio = c.lineQueued({
        tickAt: dispatched + 260,
        llmStartAt: dispatched + 330,
        llmResponseAt: dispatched + 2600,
        lineSentAt: dispatched + 2690,
        imageCount: 3,
        imageBytes: 412_000,
        inputTokens: 2100,
        cacheReadTokens: 9800,
        outputTokens: 41,
      });
      advance(700);
      firstAudio!();
      advance(100);
      c.audible();
      expect(samples).toEqual([
        {
          surface: 'voice',
          path: 'backseat',
          turn: 1,
          ms: 3530,
          outcome: 'replied',
          speech_end_to_final_ms: 1300,
          frames_ms: 180,
          tick_sent_ms: 220,
          tick_received_ms: 260,
          llm_request_ms: 330,
          llm_response_ms: 2600,
          line_sent_ms: 2690,
          line_queued_ms: 2730,
          line_from: 'none',
          tts_first_chunk_ms: 3430,
          image_count: 3,
          image_bytes_total: 412_000,
          input_tokens: 2100,
          cache_read_tokens: 9800,
          output_tokens: 41,
        },
      ]);
      const s = samples[0];
      // The phases are in the order the turn passes through them.
      const order = [
        s.frames_ms,
        s.tick_sent_ms,
        s.tick_received_ms,
        s.llm_request_ms,
        s.llm_response_ms,
        s.line_sent_ms,
        s.line_queued_ms,
        s.tts_first_chunk_ms,
        s.ms,
      ] as number[];
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    // 261225 (T796): whose stamps, what was in flight, model time, the
    // look note and the screen-audio flush.
    it('a streamed backseat turn: line_from, turn_in_flight, seen note, model time and the flush', () => {
      const c = make();
      const wall = (): number => t + WALL_OFFSET;
      c.utterance(4, 'backseat', wall() - 1200);
      const dispatched = wall();
      advance(60);
      c.stage(4, 'frames_ms');
      advance(348);
      c.stage(4, 'tick_sent_ms');
      c.screenFlush(4, 'timeout', 401, 1_100);
      c.screenFlush(4, 'settled', 5); // first report kept
      c.screenFlush(3, 'skipped', 0); // another turn's report is ignored
      advance(1112);
      const firstAudio = c.lineQueued({
        path: 'backseat',
        turnInFlight: 'screen',
        tickAt: dispatched + 411,
        llmStartAt: dispatched + 426,
        firstTokenAt: dispatched + 1146,
        seenClosedAt: dispatched + 1390,
        lineSentAt: dispatched + 1518,
        llmCalls: 1,
        llmModelMs: 1092,
      });
      advance(252);
      firstAudio!();
      advance(61);
      c.audible();
      expect(samples).toEqual([
        {
          surface: 'voice',
          path: 'backseat',
          turn: 1,
          ms: 1833,
          outcome: 'replied',
          speech_end_to_final_ms: 1200,
          frames_ms: 60,
          tick_sent_ms: 408,
          screen_stt_flush_ms: 401,
          screen_stt_lead_ms: 1100,
          tick_received_ms: 411,
          llm_request_ms: 426,
          llm_first_token_ms: 1146,
          seen_note_ms: 1390,
          line_sent_ms: 1518,
          line_queued_ms: 1520,
          tts_first_chunk_ms: 1772,
          llm_model_ms: 1092,
          llm_calls: 1,
          line_from: 'backseat',
          turn_in_flight: 'screen',
          screen_stt_flush: 'timeout',
        },
      ]);
    });

    it("another companion's app line answering first is labelled, and junk T796 values drop", () => {
      const c = make();
      c.utterance(1, 'backseat');
      const dispatched = t + WALL_OFFSET;
      advance(1700);
      c.lineQueued({
        path: 'app',
        llmStartAt: dispatched + 22,
        firstTokenAt: dispatched + 1100,
        llmCalls: -1,
        llmModelMs: Number.NaN,
        turnInFlight: 'busy' as never,
      });
      c.audible();
      expect(samples[0]).toEqual({
        surface: 'voice',
        path: 'backseat',
        turn: 1,
        ms: 1700,
        outcome: 'replied',
        llm_request_ms: 22,
        llm_first_token_ms: 1100,
        line_queued_ms: 1700,
        line_from: 'app',
      });
    });

    it('junk counts and stamps from before the dispatch are left out', () => {
      const c = make();
      c.utterance(1, 'backseat');
      const dispatched = t + WALL_OFFSET;
      advance(900);
      c.lineQueued({ tickAt: dispatched - 5, llmResponseAt: Number.NaN, imageCount: -1, imageBytes: 1.5, outputTokens: 12 });
      c.audible();
      expect(samples[0]).toEqual({
        surface: 'voice',
        path: 'backseat',
        turn: 1,
        ms: 900,
        outcome: 'replied',
        line_queued_ms: 900,
        line_from: 'none',
        output_tokens: 12,
      });
    });

    it('a stage after the turn ended stamps nothing', () => {
      const c = make();
      c.utterance(1, 'backseat');
      advance(100);
      c.end();
      c.stage(1, 'frames_ms');
      expect(samples[0]).not.toHaveProperty('frames_ms');
    });

    it('only the first line of a turn is timed', () => {
      const c = make();
      c.utterance(1, 'app');
      advance(1000);
      expect(c.lineQueued()).toBeTypeOf('function');
      advance(200);
      expect(c.lineQueued({ llmStartAt: t + WALL_OFFSET, firstTokenAt: t + WALL_OFFSET })).toBeNull();
      c.audible();
      expect(samples[0]).toEqual({ surface: 'voice', path: 'app', turn: 1, ms: 1200, outcome: 'replied', line_queued_ms: 1000, line_from: 'none' });
    });

    it('stamps from before the dispatch (a stale line, a stepped clock) are dropped, not zeroed', () => {
      const c = make();
      const before = t + WALL_OFFSET - 50;
      c.utterance(1, 'app', t + WALL_OFFSET + 10); // "speech ended" after the dispatch: clock stepped
      advance(400);
      c.lineQueued({ llmStartAt: before, firstTokenAt: Number.NaN });
      c.audible();
      expect(samples[0]).toEqual({ surface: 'voice', path: 'app', turn: 1, ms: 400, outcome: 'replied', line_queued_ms: 400, line_from: 'none' });
    });

    it('an aborted turn keeps the phases it reached', () => {
      const c = make();
      c.utterance(1, 'app', t + WALL_OFFSET - 700);
      advance(1500);
      const firstAudio = c.lineQueued({ llmStartAt: t + WALL_OFFSET - 1490, firstTokenAt: t + WALL_OFFSET - 300 });
      advance(300);
      c.utterance(2, 'app'); // barge-in before anything played
      firstAudio!(); // the superseded line's bytes landing late stamp nothing
      expect(samples[0]).toEqual({
        surface: 'voice',
        path: 'app',
        turn: 1,
        ms: 1800,
        outcome: 'aborted',
        abort_cause: 'next_utterance',
        abort_stage: 'line_queued',
        speech_end_to_final_ms: 700,
        llm_request_ms: 10,
        llm_first_token_ms: 1200,
        line_queued_ms: 1500,
        line_from: 'none',
      });
      c.audible();
      expect(samples[1]).toEqual({ surface: 'voice', path: 'app', turn: 2, ms: 0, outcome: 'replied' });
    });
  });
});

describe('own_voice_wait (261228, T843)', () => {
  /** A companion line, as useVoiceStore queues one. */
  const line = (c: ReturnType<typeof make>) => c.clip(c.lineQueued() !== null);

  it('the wait of the first line, and what it waited behind', () => {
    const c = make();
    c.utterance(1, 'backseat');
    advance(3_000);
    const first = line(c);
    const second = line(c);
    advance(5_000);
    first({ ms: 4_200.4, behind: 'answer' });
    c.audible();
    second({ ms: 9_000, behind: 'answer' });
    c.audible();
    c.utterance(2, 'backseat');
    advance(2_000);
    line(c)({ ms: 0 });
    c.audible();
    expect(samples).toEqual([
      expect.objectContaining({ turn: 1, ms: 8_000, outcome: 'replied', own_voice_wait_ms: 4_200, own_voice_wait_on: 'answer' }),
      expect.objectContaining({ turn: 2, ms: 2_000, outcome: 'replied', own_voice_wait_ms: 0 }),
    ]);
    expect(samples[1]).not.toHaveProperty('own_voice_wait_on');
  });

  it("the next sentence of an older answer ends ms as before; the answer's own wait is still sent", () => {
    const c = make();
    c.utterance(1, 'backseat');
    const a1 = line(c);
    const a2 = line(c);
    a1({ ms: 0 });
    c.audible();
    c.utterance(2, 'backseat');
    advance(300);
    a2({ ms: 0 });
    c.audible();
    expect(samples).toHaveLength(1);
    advance(2_700);
    const b = line(c);
    advance(1_000);
    b({ ms: 800, behind: 'answer' });
    c.audible();
    expect(samples).toHaveLength(2);
    expect(samples[1]).toEqual({
      surface: 'voice', path: 'backseat', turn: 2, ms: 300, outcome: 'replied', own_voice_wait_ms: 800, own_voice_wait_on: 'answer',
    });
    expect(timers).toEqual([]);
  });

  it('...and is sent as it was when that answer never comes', () => {
    for (const finish of ['next', 'end', 'give_up'] as const) {
      samples = [];
      timers = [];
      const c = make();
      c.utterance(1, 'backseat');
      const a2 = line(c);
      c.audible();
      c.utterance(2, 'backseat');
      advance(300);
      a2({ ms: 0 });
      c.audible();
      if (finish === 'next') c.utterance(3, 'backseat');
      else if (finish === 'end') c.end();
      else advance(VOICE_REPLY_GIVE_UP_MS);
      expect(samples[1], finish).toEqual({ surface: 'voice', path: 'backseat', turn: 2, ms: 300, outcome: 'replied' });
    }
  });
});
