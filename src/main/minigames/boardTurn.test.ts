/**
 * runWithAttempts (261127): the retry policy of a board-game character turn.
 * A turn is retried a few times, then stops in a clear failed state; there is
 * never a made-up move. The services' own tests cover the runner end to end.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../characterStore', () => ({ getCharacter: vi.fn() }));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({})) }));

import {
  runWithAttempts,
  turnLimits,
  TurnClock,
  TURN_MS,
  MIN_ATTEMPT_MS,
  alreadyMovedResult,
  BoardTurnTimeout,
  MOVE_ATTEMPTS,
  RETRY_BACKOFF_MS,
  buildGameThread,
  unansweredNote,
  chatReplyRule,
  turnShape,
  readReply,
  LONGER_HELP_REPLIES,
  type BoardTurnResult,
} from './boardTurn';
import type { ChatMessage } from '../../shared/ipc';

const noMove = (over: Partial<BoardTurnResult> = {}): BoardTurnResult => ({
  moved: false,
  spoken: [],
  hops: 1,
  illegal: 0,
  noToolHops: 1,
  lastRejection: null,
  ...over,
});

function harness(attempt: (i: number, note: string | null) => Promise<BoardTurnResult>, live = () => true) {
  const sleeps: number[] = [];
  const notes: Array<string | null> = [];
  return {
    sleeps,
    notes,
    run: () =>
      runWithAttempts({
        attempt: (i, note) => {
          notes.push(note);
          return attempt(i, note);
        },
        isLive: live,
        onUsageLimit: async () => null,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
  };
}

describe('runWithAttempts', () => {
  it('a move on the second attempt is a move, with the reason folded into that attempt', async () => {
    const h = harness(async (i) => (i === 0 ? noMove() : alreadyMovedResult()));
    const out = await h.run();
    expect(out).toMatchObject({ kind: 'moved', attempts: 2 });
    expect(h.notes[0]).toBeNull();
    expect(h.notes[1]).toMatch(/did not make a move/);
    expect(h.sleeps).toEqual([]); // no backoff after a model answer, only after errors
  });

  it('illegal moves on every attempt fail as illegal_move and count each rejection', async () => {
    const h = harness(async () => noMove({ illegal: 1, lastRejection: 'Column 4 is full.' }));
    const out = await h.run();
    expect(out).toEqual({
      kind: 'failed',
      failure: { reason: 'illegal_move', attempts: MOVE_ATTEMPTS },
      errorClass: null,
      illegal: MOVE_ATTEMPTS,
    });
    expect(h.notes[1]).toContain('Column 4 is full.');
  });

  it('timeouts back off and end as timeout', async () => {
    const h = harness(async () => {
      throw new BoardTurnTimeout(90_000);
    });
    const out = await h.run();
    expect(out).toMatchObject({ kind: 'failed', failure: { reason: 'timeout', attempts: MOVE_ATTEMPTS } });
    expect(h.sleeps).toEqual([...RETRY_BACKOFF_MS]);
  });

  it('a config class error stops at once', async () => {
    const h = harness(async () => {
      throw new Error('ollama_model_missing: qwen3');
    });
    const out = await h.run();
    expect(out).toMatchObject({ kind: 'failed', failure: { reason: 'provider_error', attempts: 1 }, errorClass: 'model_not_found' });
  });

  it("a spent own key stops at once and says whose key it was (T727, T823)", async () => {
    const h = harness(async () => {
      throw Object.assign(new Error('BYOK_QUOTA[gemini]: 429 quota exceeded'), { status: 429, code: 'BYOK_QUOTA' });
    });
    const out = await h.run();
    expect(out).toMatchObject({
      kind: 'failed',
      failure: { reason: 'provider_error', attempts: 1, ownKey: { kind: 'gemini', reason: 'no_credit' } },
    });
  });

  it('a usage limit stops with the wall the popup reported', async () => {
    const out = await runWithAttempts({
      attempt: async () => {
        throw Object.assign(new Error('429 rate limited'), { status: 429 });
      },
      isLive: () => true,
      onUsageLimit: async () => 'rate_limited',
      sleep: async () => {},
    });
    expect(out).toMatchObject({ kind: 'failed', failure: { reason: 'rate_limited', attempts: 1 } });
  });

  it('a turn that stops mattering is aborted, not failed', async () => {
    let live = true;
    const h = harness(async () => {
      live = false;
      throw new Error('500 server error');
    }, () => live);
    expect(await h.run()).toEqual({ kind: 'aborted' });
  });
});

describe('turnLimits and TurnClock (T829)', () => {
  it('one turn is under a minute on cloud and on an own key, whatever the provider', () => {
    expect(turnLimits({ kind: 'anthropic', backend: 'cloud-proxy' })).toEqual({ callMs: 20_000, turnMs: 55_000, quietMs: null });
    expect(turnLimits({ kind: 'openai', backend: 'local' })).toEqual({ callMs: 30_000, turnMs: 55_000, quietMs: null });
  });

  it('a local model is watched for output, and two silent minutes are not yet stuck', () => {
    expect(turnLimits({ kind: 'ollama', backend: 'local' })).toEqual({ callMs: 240_000, turnMs: 240_000, quietMs: 120_000 });
  });

  it('no further attempt starts without room for one', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    try {
      const clock = new TurnClock();
      let tries = 0;
      const out = await runWithAttempts({
        clock,
        attempt: async () => {
          tries++;
          vi.setSystemTime(Date.now() + (TURN_MS - MIN_ATTEMPT_MS) + 1);
          throw new BoardTurnTimeout(1);
        },
        isLive: () => true,
        onUsageLimit: async () => null,
        sleep: async () => {},
      });
      expect(tries).toBe(1);
      expect(out).toMatchObject({ kind: 'failed', failure: { reason: 'timeout', attempts: 1 } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a persona refusal is final: no second try, no wall popup', async () => {
    let tries = 0;
    const onUsageLimit = vi.fn(async () => null);
    const out = await runWithAttempts({
      attempt: async () => {
        tries++;
        throw new Error('CLOUD_PERSONA_FLAGGED: no');
      },
      isLive: () => true,
      onUsageLimit,
      sleep: async () => {},
    });
    expect(tries).toBe(1);
    expect(out).toMatchObject({ kind: 'failed', failure: { attempts: 1 } });
  });
});

describe('replayableContent', () => {
  it('turns an empty reply into a placeholder the API accepts', async () => {
    const { replayableContent } = await import('./boardTurn');
    expect(replayableContent([])).toEqual([{ type: 'text', text: '(no reply)' }]);
    expect(replayableContent([{ type: 'text', text: '  \n ', citations: null } as never])).toEqual([
      { type: 'text', text: '(no reply)' },
    ]);
  });

  it('drops blank text blocks and keeps the rest', async () => {
    const { replayableContent } = await import('./boardTurn');
    const tool = { type: 'tool_use', id: 't1', name: 'drop', input: { column: 3 } };
    expect(replayableContent([{ type: 'text', text: ' ' } as never, tool as never])).toEqual([tool]);
    const said = { type: 'text', text: 'hmm' };
    expect(replayableContent([said as never])).toEqual([said]);
  });
});

describe('chat-reply thread and quoting (261128 eval: chat sent during her move read as answered)', () => {
  const player: ChatMessage = { id: 'p1', role: 'user', text: 'can you teach me?', ts: 100 };
  const said: ChatMessage = { id: 'c1', role: 'companion', text: 'center or nothing', ts: 300 };
  const log = [{ ts: 200, text: '(game) Move 1: you dropped a red piece in column 4.' }];

  it('keeps time order without unanswered ids', () => {
    expect(buildGameThread([player, said], log).map((m) => m.text)).toEqual([
      'can you teach me?',
      log[0].text,
      'center or nothing',
    ]);
    expect(buildGameThread([player], []).map((m) => m.id)).toEqual(['p1']);
  });

  it('moves the unanswered player lines after the move log and her own move line', () => {
    const later: ChatMessage = { id: 'p2', role: 'user', text: 'hello?', ts: 150 };
    const thread = buildGameThread([player, later, said], log, ['p1', 'p2']);
    expect(thread.map((m) => m.id)).toEqual(['game-200-0', 'c1', 'p1', 'p2']);
  });

  it('quotes the unanswered line(s) and says whose "you" and "I" are in them', () => {
    const names = { player: 'Ren', me: 'Sui' };
    const one = unansweredNote(['  can you   teach me?  '], names);
    expect(one).toMatch(/^Ren just said to you: "can you teach me\?"\. You have not answered this yet\./);
    expect(one).toContain('In Ren\'s words "you" is you, Sui, and "I" is Ren.');
    const many = unansweredNote(['a', 'b', 'c', 'd'], names);
    expect(many).toContain('"b", then "c", then "d"');
    expect(many).not.toContain('"a"');
    expect(many).toContain('answered these yet');
    expect(unansweredNote(['x'.repeat(400)], names)).toContain(`"${'x'.repeat(280)}..."`);
    expect(unansweredNote([], { player: 'the player', me: 'Sui' })).toBe('The player just said something to you.');
  });

  it('the longer help replies are on (product call 261128); off keeps one short line', () => {
    expect(LONGER_HELP_REPLIES).toBe(true);
    const [call, text] = [{ answer: true }, { answer: false }];
    for (const shape of [call, text]) {
      expect(chatReplyRule(shape)).toBe(chatReplyRule(shape, true));
      expect(chatReplyRule(shape, false)).toMatch(/One short line, or nothing\.$/);
    }
    expect(chatReplyRule(call)).toContain('answer with answer()');
    expect(chatReplyRule(text)).not.toContain('answer()');
    for (const shape of [call, text]) expect(chatReplyRule(shape)).toMatch(/^When they talk to you.*One short line, or nothing\. When they ask how to play, or ask for help or the rules, you can use two or three short lines to explain\.$/);
  });
});

describe('which way a model is asked (T829)', () => {
  const llm = (kind: string, model = 'm', refused = false) => ({ kind, model, toolsRefused: () => refused });
  it('look and answer() for every backend that takes tools', () => {
    for (const kind of ['anthropic', 'chatgpt', 'gemini', 'openai', 'deepseek', 'openrouter', 'ollama']) {
      expect(turnShape(llm(kind))).toEqual({ look: true, answer: true });
    }
    expect(turnShape({ kind: 'anthropic', model: 'm' })).toEqual({ look: true, answer: true });
  });
  it('Mistral gets the table as a note, wherever it is hosted: no user message after a tool result there', () => {
    expect(turnShape(llm('mistral', 'mistral-large-latest'))).toEqual({ look: false, answer: true });
    expect(turnShape(llm('openrouter', 'mistralai/ministral-8b'))).toEqual({ look: false, answer: true });
  });
  it('a model without tools keeps the way before T829', () => {
    expect(turnShape(llm('ollama', 'gemma3:4b', true))).toEqual({ look: false, answer: false });
    expect(turnShape(llm('perplexity'))).toEqual({ look: false, answer: false });
  });
});

describe('readReply', () => {
  const text = (t: string) => ({ type: 'text', text: t });
  const call = (input: unknown) => ({ type: 'tool_use', id: 't', name: 'answer', input });
  it('takes the line of the call, or the plain text when there is no call', () => {
    expect(readReply({ content: [text('Sui has A1'), call({ facts: 'A1', line: 'nope' })], stopReason: 'tool_use' }).line).toBe('nope');
    expect(readReply({ content: [text('nope')], stopReason: 'end_turn' }).line).toBe('nope');
    expect(readReply({ content: [call({ facts: 'A1', line: '' })], stopReason: 'tool_use' }).line).toBe('');
  });
  it('has nothing to say for a refused, empty or unreadable reply', () => {
    for (const stopReason of ['refusal', 'content_filter', 'SAFETY']) {
      expect(readReply({ content: [text('We need to work out')], stopReason }).line).toBeNull();
    }
    expect(readReply({ content: [], stopReason: 'end_turn' }).line).toBeNull();
    expect(readReply({ content: [text('  ')], stopReason: 'end_turn' }).line).toBeNull();
    expect(readReply({ content: [text('answer(facts="carrier A1')], stopReason: 'max_tokens' }).line).toBeNull();
    expect(readReply({ content: [call({ facts: 'A1' })], stopReason: 'max_tokens' }).line).toBeNull();
  });
});
