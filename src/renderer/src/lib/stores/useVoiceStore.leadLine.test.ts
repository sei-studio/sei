/**
 * 261231: "let me check" is spoken while the search still runs, so on a group
 * call the others must wait for the answer. A reaction to that line alone would
 * talk about nothing, and handing the floor back to her would cancel the
 * search. Drives the REAL useVoiceStore.startCall and useChatStore.send; the
 * audio pieces are stubbed as in useVoiceStore.quickAnswer.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SpokenLineContext } from '@shared/ipc';

type DictationOpts = {
  onMicReady?: () => void;
  onUtterance: (t: string, span?: { t0: number; t1: number }) => void;
  onBargeIn: () => void;
};
const h = vi.hoisted(() => ({ dictation: null as unknown, spoken: [] as string[] }));

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: (playhead: (s: boolean, c: string | null) => void) => ({
    enqueue: () => {},
    enqueueStream: (id: string, text?: string) => {
      h.spoken.push(`${id}: ${text}`);
      return { push: () => {}, end: () => {}, fail: () => {} };
    },
    speaking: () => false,
    clear: () => playhead(false, null),
    duck: () => {},
    setOutputMuted: () => {},
    stop: () => {},
  }),
}));
vi.mock('../voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../voice/pitchBus', () => ({ warm: () => {} }));
vi.mock('../voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {} }));
vi.mock('../voice/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../voice/dictation')>()),
  createDictation: async (opts: DictationOpts) => {
    h.dictation = opts;
    opts.onMicReady?.();
    return anything();
  },
}));

const SEARCH_MS = 6000;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let push: (characterId: string, text: string, speech?: SpokenLineContext) => void;
let sei: Record<string, unknown>;
/** What each companion was asked to react to. */
let reactions: string[];
let nudge: (id: string) => Promise<{ messages: Array<{ text: string }> }>;
let react: (a: { characterId: string; text: string }) => Promise<Array<{ text: string }>>;
let send: (a: { characterId: string }) => Promise<unknown>;

beforeEach(() => {
  vi.resetModules();
  h.spoken = [];
  reactions = [];
  nudge = async () => ({ messages: [] });
  react = async () => [];
  send = async () => ({ replies: [], streamed: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  sei = {
    platform: 'linux',
    chatSend: (a: { characterId: string }) => send(a),
    voiceCompanionTurn: (a: { characterId: string; text: string }) => {
      reactions.push(`${a.characterId}: ${a.text}`);
      return react(a);
    },
    voiceGreet: async (id: string) => push(id, 'Hey.'),
    voiceIdleNudge: (a: { characterId: string }) => nudge(a.characterId),
    getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
    voiceElevenKeyStatus: async () => ({ present: false }),
    speechPackStatus: async () => ({ packs: {} }),
    onChatMessage: () => () => {},
    onVoiceTtsChunk: () => () => {},
    onPersonaBlocked: () => () => {},
  };
  (globalThis as unknown as { window: unknown }).window = {
    sei: new Proxy(sei, { get: (t, k) => (k in t ? t[k as string] : vi.fn(async () => undefined)) }),
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  };
  vi.stubGlobal('navigator', { language: 'en-US', mediaDevices: { enumerateDevices: async () => [] } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function groupCall() {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { notifyCompanionText } = await import('../voice/voiceBridge');
  push = (id, text, speech) => notifyCompanionText(id, text, speech ?? {});
  const dial = useVoiceStore.getState().startCall('x');
  await vi.advanceTimersByTimeAsync(8000);
  await dial;
  // One exchange before the second one joins, as calls go.
  send = async (a) => {
    push(a.characterId, 'Doing fine.');
    return { replies: [], streamed: true };
  };
  const dictation = h.dictation as DictationOpts;
  const asks = (t: string): void => dictation.onUtterance(t, { t0: Date.now() - 1000, t1: Date.now() });
  asks('hey how are you doing');
  await vi.advanceTimersByTimeAsync(3000);
  useVoiceStore.getState().addParticipant('y');
  await vi.advanceTimersByTimeAsync(8000);
  expect(useVoiceStore.getState().status).toBe('live');
  h.spoken = [];
  reactions = [];
  return {
    asks,
    cutsIn: () => dictation.onBargeIn(),
    end: () => useVoiceStore.getState().endCall(),
  };
}

describe('a group call while one of them searches', () => {
  // Every companion on the call gets a turn for what the player says.
  const quiet = { replies: [], streamed: true };
  const searches = async (id: string): Promise<unknown> => {
    push(id, 'Let me check.');
    await wait(SEARCH_MS);
    push(id, 'It is 15 degrees.');
    return quiet;
  };

  it('the others react to the answer, not to "let me check"', async () => {
    const c = await groupCall();
    send = async (a) => (a.characterId === 'x' ? searches('x') : quiet);
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(SEARCH_MS - 500);
    expect(h.spoken).toEqual(['x: Let me check.']);
    expect(reactions).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.spoken).toEqual(['x: Let me check.', 'x: It is 15 degrees.']);
    expect(reactions).toEqual(['y: It is 15 degrees.']);
    c.end();
  }, 30_000);

  it('what another one says meanwhile does not take the search away from her', async () => {
    const c = await groupCall();
    send = async (a) => {
      if (a.characterId === 'x') return searches('x');
      await wait(500);
      push('y', 'Ooh, I want to know too.');
      return quiet;
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(SEARCH_MS - 500);
    expect(h.spoken).toEqual(['x: Let me check.', 'y: Ooh, I want to know too.']);
    // A turn for x now would cancel the one that is searching.
    expect(reactions).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(reactions).toEqual(['y: It is 15 degrees.']);
    c.end();
  }, 30_000);

  it('the same when the other one spoke first', async () => {
    const c = await groupCall();
    send = async (a) => {
      if (a.characterId === 'y') {
        push('y', 'Ooh, I want to know too.');
        return quiet;
      }
      await wait(300);
      return searches('x');
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(SEARCH_MS - 500);
    expect(h.spoken).toEqual(['y: Ooh, I want to know too.', 'x: Let me check.']);
    expect(reactions).toEqual([]);
    c.end();
  }, 30_000);

  it('without a search the others react as soon as she is done', async () => {
    const c = await groupCall();
    send = async (a) => {
      if (a.characterId === 'x') push('x', 'It is 15 degrees.');
      return quiet;
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(3000);
    expect(reactions).toEqual(['y: It is 15 degrees.']);
    c.end();
  }, 30_000);

  it('without a search, one whose own turn ends without a word still reacts', async () => {
    const c = await groupCall();
    send = async (a) => {
      if (a.characterId === 'x') push('x', 'It is 15 degrees.');
      else await wait(2000);
      return quiet;
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(5000);
    expect(reactions).toEqual(['y: It is 15 degrees.']);
    c.end();
  }, 30_000);

  it('an answer that never comes: the others go on after 20 s, and so do the nudges', async () => {
    const c = await groupCall();
    const nudged: string[] = [];
    nudge = async (id) => {
      nudged.push(id);
      return { messages: [] };
    };
    send = async (a) => {
      if (a.characterId !== 'x') return quiet;
      push('x', 'Let me check.');
      return new Promise(() => {});
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(19_000);
    expect(reactions).toEqual([]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(reactions).toEqual(['y: Let me check.']);
    expect(nudged).toEqual([]);
    await vi.advanceTimersByTimeAsync(70_000);
    // Not x: main skips a nudge for one who has a turn running.
    expect(new Set(nudged)).toEqual(new Set(['y']));
    c.end();
  }, 30_000);

  it('the limit counts from her last line: an answer that keeps coming is waited for', async () => {
    const c = await groupCall();
    send = async (a) => {
      if (a.characterId !== 'x') return quiet;
      for (const line of ['Let me check.', 'Hm, one more place.', 'It is 15 degrees.']) {
        push('x', line);
        await wait(12_000);
      }
      return quiet;
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(35_000);
    expect(reactions).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(reactions).toEqual(['y: It is 15 degrees.']);
    c.end();
  }, 30_000);

  it('a reaction that searches: heard at once, and only its answer is reacted to', async () => {
    const c = await groupCall();
    react = async ({ characterId }) => {
      if (characterId !== 'y') return [];
      push('y', 'Let me check.', { lead: true });
      await wait(SEARCH_MS);
      return [{ text: 'It is 15 degrees.' }];
    };
    send = async (a) => {
      if (a.characterId === 'x') push('x', 'No idea, ask the other one.');
      return quiet;
    };
    c.asks('what is the weather like in Lisbon');
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.spoken).toEqual(['x: No idea, ask the other one.', 'y: Let me check.']);
    expect(reactions).toEqual(['y: No idea, ask the other one.']);
    await vi.advanceTimersByTimeAsync(8000);
    expect(h.spoken.slice(2)).toEqual(['y: It is 15 degrees.']);
    expect(reactions.slice(1)).toEqual(['x: It is 15 degrees.']);
    c.end();
  }, 30_000);

  it('a reaction the player talked over says neither its line nor its answer', async () => {
    const c = await groupCall();
    react = async () => {
      await wait(1000);
      push('y', 'Let me check.', { lead: true });
      await wait(SEARCH_MS);
      return [{ text: 'It is 15 degrees.' }];
    };
    send = async (a) => {
      if (a.characterId === 'x') push('x', 'No idea, ask the other one.');
      return quiet;
    };
    c.asks('what is the weather like in Lisbon');
    for (let i = 0; i < 100 && !reactions.length; i += 1) await vi.advanceTimersByTimeAsync(50);
    expect(reactions).toHaveLength(1);
    c.cutsIn();
    await vi.advanceTimersByTimeAsync(9000);
    expect(h.spoken).toEqual(['x: No idea, ask the other one.']);
    c.end();
  }, 30_000);
});
