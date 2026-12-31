/**
 * 261231 (T879): a companion who hangs up on a group call says goodbye once and
 * leaves when it has been heard; the others go on. Drives the REAL
 * useVoiceStore; the queue plays each line for as long as it takes to say, and
 * every turn takes 1.2 s and always has an answer. The same call then shows how
 * often the others react to what one of them says (T885).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SpokenLineContext } from '@shared/ipc';

type DictationOpts = {
  onMicReady?: () => void;
  onUtterance: (t: string, span?: { t0: number; t1: number }) => void;
  onBargeIn: () => void;
};
type Slot = { id: string; text: string; ready: boolean; at: number; timer?: ReturnType<typeof setTimeout>; onDone?: (full: boolean) => void };
type Heard = { id: string; text: string; at: number; full: boolean };
const h = vi.hoisted(() => ({
  dictation: null as unknown,
  heard: [] as Heard[],
  tts: null as null | ((p: { streamId: string; chunk?: ArrayBuffer; done?: boolean }) => void),
}));

/** How long a line takes to say. */
const sayMs = (text: string): number => Math.max(900, text.length * 70);

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: (playhead: (s: boolean, c: string | null, t?: string) => void, audible: (c: string, t?: string) => void) => {
    let slots: Slot[] = [];
    const next = (): void => {
      const s = slots[0];
      if (!s) return playhead(false, null);
      if (!s.ready || s.timer) return;
      s.at = Date.now();
      playhead(true, s.id, s.text);
      audible(s.id, s.text);
      s.timer = setTimeout(() => over([s], true), sayMs(s.text));
    };
    const over = (gone: Slot[], full: boolean): void => {
      slots = slots.filter((s) => !gone.includes(s));
      for (const s of gone) {
        clearTimeout(s.timer);
        if (s.timer) h.heard.push({ id: s.id, text: s.text, at: s.at, full });
        s.onDone?.(full);
      }
      next();
    };
    return {
      enqueue: () => {},
      enqueueStream: (id: string, text = '', _rate?: number, opts?: { onDone?: (full: boolean) => void }) => {
        const slot: Slot = { id, text, ready: false, at: 0, onDone: opts?.onDone };
        slots.push(slot);
        return {
          push: () => {
            slot.ready = true;
            next();
          },
          end: () => {},
          fail: () => over([slot], false),
        };
      },
      speaking: () => slots.length > 0,
      hasLines: (id: string) => slots.some((s) => s.id === id),
      dropSpeaker: (id: string) => over(slots.filter((s) => s.id === id), false),
      clear: () => over(slots, false),
      duck: () => {},
      setOutputMuted: () => {},
      stop: () => over(slots, false),
    };
  },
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

const TURN_MS = 1200;
/** 5.7 s, and 11.2 s. */
const BYE = 'okay, I really have to go now, it was so nice to talk to you two, bye bye!!!!!!!';
const LONG_ANSWER = 'well, '.repeat(26);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const quiet = { replies: [], streamed: true };

/** Every turn anyone was given, in order: "who < what". */
let turns: string[];
let peersOf: Record<string, string[]>;
let greeted: Array<[string, string[]]>;
let push: (id: string, text: string, ctx?: SpokenLineContext) => void;
let answerMs: number;
/** Off while the call is being set up, so no hellos go back and forth. */
let talkative: boolean;

beforeEach(() => {
  vi.resetModules();
  h.heard = [];
  h.tts = null;
  turns = [];
  peersOf = {};
  greeted = [];
  answerMs = TURN_MS;
  talkative = false;
  let streams = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  const sei: Record<string, unknown> = {
    platform: 'linux',
    chatSend: async (a: { characterId: string; text: string; voicePeers?: string[] }) => {
      turns.push(`${a.characterId} < ${a.text}`);
      peersOf[a.characterId] = a.voicePeers ?? [];
      const n = turns.length;
      await wait(answerMs);
      push(a.characterId, `${a.characterId} answers, number ${n}`);
      return quiet;
    },
    voiceCompanionTurn: async (a: { characterId: string; text: string }) => {
      turns.push(`${a.characterId} < ${a.text}`);
      const n = turns.length;
      await wait(answerMs);
      return [{ text: `${a.characterId} says back, number ${n}` }];
    },
    voiceGreet: async (id: string, peers: string[] = []) => {
      greeted.push([id, peers]);
      if (talkative) push(id, 'Hey, how are you doing today?');
    },
    voiceIdleNudge: async () => ({ messages: [] }),
    voiceTtsStream: async () => {
      const streamId = `s${++streams}`;
      setTimeout(() => h.tts?.({ streamId, chunk: new ArrayBuffer(8) }), 300);
      setTimeout(() => h.tts?.({ streamId, done: true }), 500);
      return { streamId };
    },
    voiceTts: async () => {
      await wait(300);
      return new ArrayBuffer(8);
    },
    getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
    voiceElevenKeyStatus: async () => ({ present: false }),
    speechPackStatus: async () => ({ packs: {} }),
    onChatMessage: () => () => {},
    onVoiceTtsChunk: (cb: typeof h.tts) => {
      h.tts = cb;
      return () => {};
    },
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

/** A call with these, everything said so far played out. */
async function callWith(...ids: string[]) {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { useUiStore } = await import('./useUiStore');
  const { notifyCompanionText, requestRemoteEndCall } = await import('../voice/voiceBridge');
  push = (id, text, ctx) => notifyCompanionText(id, text, ctx ?? {});
  const call = useVoiceStore.getState;
  const run = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const dial = call().startCall(ids[0]);
  await run(8000);
  await dial;
  const mic = (): DictationOpts => h.dictation as DictationOpts;
  for (const id of ids.slice(1)) call().addParticipant(id);
  await run(500);
  expect([call().status, call().participants]).toEqual(['live', ids]);
  const t0 = Date.now();
  talkative = true;
  h.heard = [];
  turns = [];
  greeted = [];
  useUiStore.getState().navigate({ kind: 'voice-call', characterId: ids[0] });
  return {
    call,
    run,
    cutsIn: (): void => mic().onBargeIn(),
    asks: (t: string): void => mic().onUtterance(t, { t0: Date.now() - 1000, t1: Date.now() }),
    /** Both paths report it (the turn's result and the push). */
    hangsUp: (id: string): void => {
      requestRemoteEndCall(id);
      requestRemoteEndCall(id);
    },
    lateHangUp: requestRemoteEndCall,
    turnsOf: (id: string): string[] => turns.filter((x) => x.startsWith(`${id} <`)),
    heardOf: (id: string): Heard[] => h.heard.filter((x) => x.id === id),
    /** Run until `id` is off the call; how long that took since the start. */
    leftAfter: async (id: string): Promise<number> => {
      while (call().participants.includes(id) && Date.now() - t0 < 60_000) await run(50);
      return Date.now() - t0;
    },
    view: () => useUiStore.getState().view,
  };
}

describe('a companion who hangs up on a group call (261231, T879)', () => {
  it('the other says bye back: one goodbye, in full, and she is gone', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    const left = await c.leftAfter('x');
    expect(left).toBeGreaterThan(5700);
    expect(left).toBeLessThan(7000);
    expect(c.heardOf('x')).toMatchObject([{ text: BYE, full: true }]);
    await c.run(5000);
    expect(c.turnsOf('x')).toEqual([]);
    expect(c.turnsOf('y')).toEqual([`y < ${BYE}`]);
    expect(c.heardOf('y')).toMatchObject([{ full: true }]);
    expect(c.call()).toMatchObject({ participants: ['y'], status: 'live' });
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the bye back to a short goodbye is heard, though she is gone before it is ready', async () => {
    const c = await callWith('x', 'y');
    answerMs = 3000;
    push('x', 'bye bye!');
    c.hangsUp('x');
    expect(await c.leftAfter('x')).toBeLessThan(3000);
    await c.run(8000);
    expect(c.heardOf('y')).toMatchObject([{ full: true }]);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the player says bye, or her name: only the other one answers, as if alone', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(3000);
    c.asks('bye x, see you tomorrow');
    const left = await c.leftAfter('x');
    expect(left).toBeLessThan(7000);
    await c.run(6000);
    expect(c.turnsOf('x')).toEqual([]);
    expect(c.turnsOf('y')).toContain('y < bye x, see you tomorrow');
    expect(peersOf.y).toEqual([]);
    expect(c.heardOf('x')).toMatchObject([{ text: BYE, full: true }]);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the player talks over the goodbye: she leaves, the other one answers', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(3000);
    c.cutsIn();
    c.asks('wait, one more thing');
    expect(await c.leftAfter('x')).toBeLessThan(3500);
    await c.run(5000);
    expect(turns.filter((x) => x.endsWith('one more thing'))).toEqual(['y < wait, one more thing']);
    expect(c.heardOf('y').at(-1)).toMatchObject({ full: true });
    c.call().endCall('user_hangup');
  }, 30_000);

  it('a goodbye behind a long answer is heard to its end', async () => {
    const c = await callWith('x', 'y');
    push('y', LONG_ANSWER);
    await c.run(500);
    push('x', BYE);
    c.hangsUp('x');
    const left = await c.leftAfter('x');
    expect(left).toBeGreaterThan(16_000);
    expect(left).toBeLessThan(18_500);
    expect(c.heardOf('x').at(-1)).toMatchObject({ text: BYE, full: true });
    c.call().endCall('user_hangup');
  }, 30_000);

  it('her turn is still running: the goodbye it ends with is heard, later lines of hers are not', async () => {
    const c = await callWith('x', 'y');
    c.asks('I have to go now');
    c.hangsUp('x'); // the push comes while the turn still works on the goodbye
    answerMs = 4000;
    await c.run(1500);
    c.asks('okay bye');
    expect(c.turnsOf('x')).toEqual(['x < I have to go now']);
    await c.leftAfter('x');
    expect(c.heardOf('x')).toMatchObject([{ full: true }]);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('what she says on her own after the goodbye is not spoken', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(1000);
    push('x', 'oh, look at that thing on the screen', { ambientCapturedAt: Date.now() });
    await c.run(3000);
    push('x', 'I found some iron over here'); // her game goes on
    expect(await c.leftAfter('x')).toBeLessThan(7000);
    expect(c.heardOf('x')).toMatchObject([{ text: BYE }]);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('both leave at once: both goodbyes are heard, then the call is over', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    push('y', 'yeah, me too, bye!');
    c.hangsUp('y');
    await c.run(2000);
    c.asks('bye you two');
    await c.leftAfter('x');
    await c.leftAfter('y');
    expect(turns).toEqual([]);
    expect(h.heard).toMatchObject([{ id: 'x', full: true }, { id: 'y', full: true }]);
    expect(c.call()).toMatchObject({ status: 'idle', participants: [] });
    expect(c.view()).toEqual({ kind: 'chat', characterId: 'x' });
  }, 30_000);

  it('added again right after she left: she stays, and gets turns', async () => {
    const c = await callWith('x', 'y');
    const asked = Date.now();
    push('x', BYE);
    c.hangsUp('x');
    await c.leftAfter('x');
    c.call().addParticipant('x');
    c.lateHangUp('x', asked); // the turn that said goodbye reports only now
    await c.run(1000);
    c.cutsIn();
    await c.run(3000);
    turns = [];
    c.asks('welcome back');
    await c.run(20_000);
    expect(turns.slice(0, 2).sort()).toEqual(['x < welcome back', 'y < welcome back']);
    expect(c.call().participants).toEqual(['y', 'x']);
    // And she can hang up again.
    c.cutsIn();
    c.hangsUp('x');
    await c.run(3000);
    expect(c.call().participants).toEqual(['y']);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('three on the call, one leaves: the other two go on without her', async () => {
    const c = await callWith('x', 'y', 'z');
    push('x', BYE);
    c.hangsUp('x');
    expect(await c.leftAfter('x')).toBeLessThan(9000); // y may be first at the playhead
    expect(c.turnsOf('x')).toEqual([]);
    expect(c.heardOf('x')).toMatchObject([{ text: BYE, full: true }]);
    await c.run(6000);
    expect(c.turnsOf('y').length).toBeGreaterThan(0);
    expect(c.turnsOf('z').length).toBeGreaterThan(0);
    c.cutsIn();
    turns = [];
    c.asks('so it is just us three');
    await c.run(1000);
    expect(turns.sort()).toEqual(['y < so it is just us three', 'z < so it is just us three']);
    expect([c.call().participants, peersOf.y.length, peersOf.z.length]).toEqual([['y', 'z'], 1, 1]);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('a goodbye that never arrives: she leaves all the same', async () => {
    const c = await callWith('x', 'y');
    (window as unknown as { sei: Record<string, unknown> }).sei.voiceTtsStream = () => new Promise(() => {});
    push('x', BYE);
    c.hangsUp('x');
    const left = await c.leftAfter('x');
    expect(left).toBeGreaterThan(29_000);
    expect(left).toBeLessThan(31_000);
    expect(c.call()).toMatchObject({ participants: ['y'], status: 'live' });
    c.call().endCall('user_hangup');
  }, 30_000);
});

describe('who else is on the call changes while she leaves (261231, T879)', () => {
  it('the other one is taken off: the goodbye ends the call', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(1000);
    c.call().removeParticipant('y', 'persona_flagged');
    expect(c.call().participants).toEqual(['x']);
    c.asks('okay bye');
    const left = await c.leftAfter('x');
    expect(left).toBeGreaterThan(5700);
    expect(left).toBeLessThan(7000);
    expect(c.turnsOf('x')).toEqual([]);
    expect(c.heardOf('x')).toMatchObject([{ text: BYE, full: true }]);
    expect(c.call()).toMatchObject({ status: 'idle', participants: [] });
    expect(c.view()).toEqual({ kind: 'chat', characterId: 'x' });
  }, 30_000);

  it('a third one joins: greets only who stays, and the call goes on with those two', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(1000);
    c.call().addParticipant('z');
    expect(greeted.map(([id, peers]) => [id, peers.length])).toEqual([['z', 1]]);
    await c.leftAfter('x');
    expect(c.heardOf('x').at(-1)).toMatchObject({ text: BYE, full: true });
    expect(c.turnsOf('x')).toEqual([]);
    expect(c.call()).toMatchObject({ participants: ['y', 'z'], status: 'live' });
    c.call().endCall('user_hangup');
  }, 30_000);

  it('she was the only one, and the player adds another: only she leaves', async () => {
    const c = await callWith('x');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(1000);
    c.call().addParticipant('y');
    expect(greeted).toEqual([['y', []]]);
    const left = await c.leftAfter('x');
    expect(left).toBeLessThan(7000);
    expect(c.heardOf('x')).toMatchObject([{ text: BYE, full: true }]);
    await c.run(15_000);
    expect(c.turnsOf('x')).toEqual([]);
    expect(c.call()).toMatchObject({ participants: ['y'], status: 'live' });
    c.call().endCall('user_hangup');
  }, 30_000);

  it('hung up and called again while she was leaving: she is on the new call', async () => {
    const c = await callWith('x', 'y');
    push('x', BYE);
    c.hangsUp('x');
    await c.run(1000);
    c.call().endCall('user_hangup');
    const again = c.call().startCall('x');
    await c.run(8000);
    await again;
    await c.run(5000);
    turns = [];
    c.asks('hello again');
    await c.run(3000);
    expect(turns).toEqual(['x < hello again']);
    expect(c.call()).toMatchObject({ participants: ['x'], status: 'live' });
    c.call().endCall('user_hangup');
  }, 30_000);
});

describe('how often the others react (T885)', () => {
  /** A whole exchange: everyone always has an answer, so it runs to the chain's own limit. */
  const FULL = 15;
  type Call = Awaited<ReturnType<typeof callWith>>;
  /** The player asks (or `types`) something and lets them talk, or cuts in after `cutAt`. */
  const reactionsTo = async (c: Call, text: string, how: { cutAt?: number; types?: string } = {}): Promise<number> => {
    turns = [];
    if (how.types) void (await import('./useChatStore')).useChatStore.getState().send(how.types, text, undefined, undefined, { typed: true });
    else c.asks(text);
    await c.run(how.cutAt ?? 45_000);
    if (how.cutAt !== undefined) {
      c.cutsIn();
      await c.run(900);
    }
    return turns.filter((x) => !x.endsWith(text)).length;
  };
  /** The others join after the first exchange, as calls usually go. */
  const warmCall = async (...ids: string[]): Promise<Call> => {
    const c = await callWith(ids[0]);
    await reactionsTo(c, 'hello there');
    for (const id of ids.slice(1)) c.call().addParticipant(id);
    await c.run(45_000);
    return c;
  };

  it('nobody cuts in: the same after every question, spoken or typed', async () => {
    const c = await warmCall('x', 'y');
    expect(await reactionsTo(c, 'how was your day')).toBe(FULL);
    expect(await reactionsTo(c, 'and yesterday', { types: 'x' })).toBe(FULL);
    expect(await reactionsTo(c, 'and tomorrow')).toBe(FULL);
    c.call().endCall('user_hangup');
  }, 30_000);

  // 1.7 s: she has just answered, and the others are about to react.
  for (const ids of [['x', 'y'], ['x', 'y', 'z']]) {
    it(`${ids.length} on the call, one cut and two quick ones: none to what was cut, all to the next`, async () => {
      const c = await warmCall(...ids);
      expect(await reactionsTo(c, 'how was your day', { cutAt: 1700 })).toBe(0);
      expect(await reactionsTo(c, 'and yesterday')).toBe(FULL);
      for (const text of ['wait', 'no, listen']) expect(await reactionsTo(c, text, { cutAt: 1700 })).toBe(0);
      for (const text of ['go on', 'really']) expect(await reactionsTo(c, text)).toBe(FULL);
      c.call().endCall('user_hangup');
    }, 30_000);
  }

  it('what she says on her own after a cut gets reactions too', async () => {
    const c = await warmCall('x', 'y');
    await reactionsTo(c, 'how was your day', { cutAt: 1700 });
    turns = [];
    push('x', 'oh, I just remembered something');
    await c.run(45_000);
    expect(turns).toHaveLength(FULL);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('an answer the player cut in on while it was being written: heard, no reaction', async () => {
    const c = await warmCall('x', 'y');
    h.heard = [];
    expect(await reactionsTo(c, 'how was your day', { cutAt: 600 })).toBe(0);
    await c.run(8000);
    expect(turns).toHaveLength(2); // the question, to both
    expect(h.heard).toHaveLength(2);
    expect(await reactionsTo(c, 'and yesterday')).toBe(FULL);
    c.call().endCall('user_hangup');
  }, 30_000);

  for (const greets of [true, false]) {
    it(`a second one added before anything was said, ${greets ? 'after a greeting' : 'and no greeting'} (T881)`, async () => {
      const c = await callWith('x');
      if (greets) {
        c.call().endCall('user_hangup');
        const again = c.call().startCall('x'); // this one says hello
        await c.run(12_000);
        await again;
        expect(c.heardOf('x')).toHaveLength(1);
      }
      talkative = false;
      c.call().addParticipant('y');
      await c.run(1000);
      expect(await reactionsTo(c, 'how was your day')).toBe(FULL);
      expect(await reactionsTo(c, 'and yesterday')).toBe(FULL);
      c.call().endCall('user_hangup');
    }, 30_000);
  }

  it('a computer clock set back an hour does not keep her on the next call', async () => {
    const c = await callWith('x');
    c.call().endCall('user_hangup');
    vi.setSystemTime(Date.now() - 3_600_000);
    const again = c.call().startCall('x');
    await c.run(12_000);
    await again;
    c.lateHangUp('x', Date.now() - 1000);
    await c.run(4000);
    expect(c.call().status).toBe('idle');
  }, 30_000);
});

/**
 * T871, 261231: the player cuts in on the one who was named. The others were asked
 * as her voice started (or still wait), so none of theirs is in the queue to clear.
 */
describe('the player cuts in on the one who was named (T871)', () => {
  type Line = [at: number, text: string];
  const ANSWER = 'this is an answer of about forty-five letters';
  const KINDS: Record<string, Line[]> = {
    'one sentence': [[1200, ANSWER]],
    'three sentences': [[1200, ANSWER], [1900, ANSWER], [2600, ANSWER]],
    'a search first': [[1200, 'let me check'], [7000, ANSWER]],
  };
  const CUTS = Array.from({ length: 13 }, (_, i) => 1600 + 400 * i);
  type Mic = { onSpeechActive: (on: boolean) => void; onSpeechPause: (end: number, closed: boolean) => void; onNoWords: () => void; onContinuation: (kind: string) => void; onBargeSuspect: () => void; onBargeAbort: (why: string) => void };
  const mic = (): Mic => h.dictation as Mic;

  /** Xena, Yuri and Zoe. A turn is dropped for a newer one of hers, as in main. */
  let script: (id: string, text: string) => Line[];
  let told: string[];
  let started: Array<{ id: string; text: string; at: number }>;
  async function group() {
    const c = await callWith('x', 'y', 'z');
    const { useDataStore } = await import('./useDataStore');
    const names: Record<string, string> = { x: 'Xena', y: 'Yuri', z: 'Zoe' };
    useDataStore.setState({ characters: Object.entries(names).map(([id, name]) => ({ id, name })) as never });
    const running: Record<string, () => void> = {};
    const sei = (globalThis as unknown as { window: { sei: Record<string, unknown> } }).window.sei;
    told = [];
    started = [];
    sei.getCharacter = async (id: string) => ({ id, name: names[id] });
    sei.chatSend = (a: { characterId: string; text: string }) =>
      new Promise((done, fail) => {
        const { characterId: id, text } = a;
        running[id]?.();
        started.push({ id, text, at: Date.now() });
        const lines = script(id, text);
        const timers = lines.map(([at, line]) => setTimeout(() => push(id, line), at));
        timers.push(setTimeout(() => {
          delete running[id];
          done({ replies: lines.map(([, line]) => ({ text: line })), streamed: true });
        }, (lines.at(-1)?.[0] ?? 800) + 100));
        running[id] = () => {
          timers.forEach(clearTimeout);
          fail(Object.assign(new Error('CHAT_ABORTED'), { name: 'AbortError' }));
        };
      });
    sei.voiceObserve = async (a: { characterId: string; from: string; text: string; stop?: boolean }) => {
      if (a.from !== 'player') told.push(`${a.characterId} < ${a.from}: ${a.text}`);
      if (a.stop) {
        running[a.characterId]?.();
        delete running[a.characterId];
      }
    };
    sei.voiceCompanionTurn = async () => (await wait(900), []);
    const { useChatStore } = await import('./useChatStore');
    return {
      ...c,
      types: (id: string, text: string): void => void useChatStore.getState().send(id, text, undefined, undefined, { typed: true }),
      /** "Xena, go", and the player starts to talk 0.4 s before the cut. */
      cutAt: async (at: number, talksFor: number): Promise<number> => {
        h.heard = [];
        told = [];
        started = [];
        c.asks('Xena, go');
        await c.run(at - 400);
        mic().onSpeechActive(true);
        await c.run(400);
        c.cutsIn();
        const cut = Date.now();
        await c.run(talksFor);
        mic().onSpeechActive(false);
        mic().onSpeechPause(Date.now(), true); // it goes to speech recognition
        return cut;
      },
    };
  }
  const old = (kind: string) => (id: string, text: string): Line[] =>
    text === 'Xena, go' ? (id === 'x' ? KINDS[kind] : [[1200, `${id} on the old line, at some length`]]) : [[1200, `${id} on the new line`]];
  const heardSince = (at: number): string[] => h.heard.filter((l) => l.at > at && l.id !== 'x').map((l) => l.text);

  for (const kind of Object.keys(KINDS)) {
    for (const talks of [2500, 7000]) {
      it(`${kind}, and the player talks for ${talks / 1000} s: only the new line is answered, by all three`, async () => {
        const c = await group();
        script = old(kind);
        for (const at of CUTS) {
          const cut = await c.cutAt(at, talks);
          await c.run(1500); // his words are being transcribed
          c.asks('no wait');
          await c.run(20_000);
          expect([at, heardSince(cut).sort()]).toEqual([at, ['y on the new line', 'z on the new line']]);
          expect([at, h.heard.filter((l) => l.text === 'x on the new line' && l.full).length]).toEqual([at, 1]);
          // What was not said is not told to the others as if it had been.
          if (at < 2600) expect(told.filter((l) => l.includes('on the old line'))).toEqual([]);
        }
        c.call().endCall('user_hangup');
      }, 60_000);
    }
  }

  it('the next line names one of those who were cut off: she answers it, then the others', async () => {
    const c = await group();
    script = old('one sentence');
    await c.cutAt(2000, 1500);
    c.asks('Yuri, you go');
    await c.run(15_000);
    expect(h.heard.filter((l) => l.full).map((l) => l.text)).toEqual(['y on the new line', 'x on the new line', 'z on the new line']);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('a cough that was no cut silences nobody', async () => {
    const c = await group();
    script = old('one sentence');
    for (const at of [800, 1600, 2000, 2800]) {
      h.heard = [];
      started = [];
      c.asks('Xena, go');
      await c.run(at);
      mic().onSpeechActive(true);
      mic().onBargeSuspect();
      await c.run(1200);
      mic().onBargeAbort('no_word');
      mic().onSpeechActive(false);
      await c.run(15_000);
      expect(h.heard.map((l) => [l.id, l.full])).toEqual([['x', true], ['y', true], ['z', true]]);
      expect(started.map((l) => l.id)).toEqual(['x', 'y', 'z']);
    }
    c.call().endCall('user_hangup');
  }, 60_000);

  for (const how of ['no words come of it', 'only junk comes of it', 'speech recognition never answers']) {
    it(`the player cuts in and ${how}: what the others had to say is heard after all`, async () => {
      const c = await group();
      script = old('one sentence');
      for (const at of [1600, 2000, 2400]) {
        const cut = await c.cutAt(at, 800);
        await c.run(700);
        if (how === 'no words come of it') mic().onNoWords();
        if (how === 'only junk comes of it') c.asks('hhhhh');
        const quiet = Date.now();
        await c.run(20_000);
        const back = h.heard.filter((l) => l.at > cut);
        expect([at, back.map((l) => [l.id, l.full])]).toEqual([at, [['y', true], ['z', true]]]);
        expect(back.every((l) => l.text.includes('on the old line'))).toBe(true);
        expect(back[0].at - quiet).toBeLessThan(how === 'speech recognition never answers' ? 11_500 : 5000);
        expect(back[0].at - quiet).toBeGreaterThanOrEqual(3000);
        expect(told.filter((l) => l.includes('on the old line'))).toHaveLength(4); // now each was heard by two
        expect(started).toHaveLength(3);
      }
      c.call().endCall('user_hangup');
    }, 60_000);
  }

  for (const kind of Object.keys(KINDS)) {
    it(`${kind}, and the player presses the button: nobody says or is asked anything more`, async () => {
      const c = await group();
      script = old(kind);
      for (const at of [1300, ...CUTS]) {
        h.heard = [];
        told = [];
        started = [];
        c.asks('Xena, go');
        await c.run(at);
        c.call().interrupt();
        const cut = Date.now();
        const asked = started.length;
        await c.run(25_000);
        expect([at, h.heard.filter((l) => l.at > cut), started.length]).toEqual([at, [], asked]);
      }
      c.call().endCall('user_hangup');
    }, 60_000);
  }

  for (const lag of [1000, 2900, 3100, 3500, 6000, 8000]) {
    it(`the transcript of what the player said takes ${lag / 1000} s: no old answer, and the new ones come at once`, async () => {
      const c = await group();
      for (const kind of Object.keys(KINDS)) {
        script = old(kind);
        for (const at of [1600, 2000, 2400, 6400]) {
          const cut = await c.cutAt(at, 2000);
          await c.run(lag);
          expect([kind, at, heardSince(cut)]).toEqual([kind, at, []]);
          const said = Date.now();
          c.asks('no wait');
          await c.run(20_000);
          const back = h.heard.filter((l) => l.at > said && l.text.includes('on the '));
          expect([kind, at, back.map((l) => l.text).sort()]).toEqual([kind, at, ['x on the new line', 'y on the new line', 'z on the new line']]);
          // Only what Xena herself still had to say may come before them, as on a line for everybody.
          const own = h.heard.filter((l) => l.id === 'x' && l.text === ANSWER).map((l) => l.at + 70 * ANSWER.length);
          expect(back[0].at - Math.max(said, ...own)).toBeLessThan(2000);
        }
      }
      c.call().endCall('user_hangup');
    }, 60_000);
  }

  // They were asked before the cut and held back, or are asked after it (she is still at it).
  for (const kind of ['one sentence', 'a search first']) it(`the transcript comes when the old answers are playing after all: they stop, and the new ones come at once (${kind})`, async () => {
    const c = await group();
    script = old(kind);
    await c.cutAt(2000, 1000);
    for (let i = 0; i < 200 && c.call().speakingId !== 'y'; i++) await c.run(100);
    expect(c.call().speakingId).toBe('y'); // and z is next
    const said = Date.now();
    c.asks('no wait');
    expect(c.call().lastSpoken).toBe('');
    await c.run(15_000);
    expect(h.heard.filter((l) => l.at > said).map((l) => l.text)).toEqual(['x on the new line', 'y on the new line', 'z on the new line']);
    // Once they are through, a line stops nobody.
    await c.cutAt(2000, 1000);
    mic().onNoWords();
    await c.run(15_000);
    push('y', 'one more thing I wanted to tell you');
    await c.run(800);
    c.asks('oh?');
    await c.run(15_000);
    expect(h.heard.find((l) => l.text.startsWith('one more'))).toMatchObject({ full: true });
    c.call().endCall('user_hangup');
  }, 60_000);

  it('two stretches of speech after the cut, only the first without words: still waiting for the second', async () => {
    const c = await group();
    script = old('one sentence');
    const cut = await c.cutAt(2000, 500);
    await c.run(400);
    mic().onSpeechActive(true);
    await c.run(1000);
    mic().onSpeechActive(false);
    mic().onSpeechPause(Date.now(), true);
    mic().onNoWords();
    await c.run(6000);
    expect(heardSince(cut)).toEqual([]);
    c.asks('no wait');
    await c.run(15_000);
    expect(heardSince(cut)).toEqual(['y on the new line', 'z on the new line']);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the player goes on before the first part is transcribed, so the two are one, without words: three seconds', async () => {
    const c = await group();
    script = old('one sentence');
    const cut = await c.cutAt(2000, 500);
    await c.run(400);
    mic().onSpeechActive(true);
    mic().onContinuation('merged');
    await c.run(1000);
    mic().onSpeechActive(false);
    mic().onSpeechPause(Date.now(), true);
    await c.run(500);
    mic().onNoWords();
    await c.run(2900);
    expect(heardSince(cut)).toEqual([]);
    await c.run(4000);
    expect(heardSince(cut)).toHaveLength(1);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('muted in the middle of a word after the cut: nothing is transcribed, three seconds', async () => {
    const c = await group();
    script = old('one sentence');
    h.heard = [];
    c.asks('Xena, go');
    await c.run(1600);
    mic().onSpeechActive(true);
    await c.run(400);
    c.cutsIn();
    const cut = Date.now();
    mic().onSpeechActive(false);
    await c.run(4000);
    expect(heardSince(cut)).toEqual([]);
    await c.run(8000);
    expect(heardSince(cut)).toHaveLength(2);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the button stops every answer that is still being written, to a spoken, a typed or no line, and the next one is answered', async () => {
    const c = await group();
    script = old('one sentence');
    const all = ['x on the new line', 'y on the new line', 'z on the new line'];
    for (const begins of [
      () => c.asks('hey all'),
      () => c.types('y', 'hey you'),
      () => {
        const sei = (globalThis as unknown as { window: { sei: Record<string, unknown> } }).window.sei;
        sei.voiceGreet = async (id: string) => {
          await wait(1200);
          push(id, 'hello on the old line');
        };
        c.call().removeParticipant('z');
        c.call().addParticipant('z');
      },
    ]) {
      h.heard = [];
      begins();
      await c.run(600);
      c.call().interrupt();
      await c.run(9000);
      expect([begins.toString(), h.heard]).toEqual([begins.toString(), []]);
      c.asks('no wait');
      await c.run(12_000);
      expect(h.heard.map((l) => l.text).sort()).toEqual(all);
      h.heard = [];
      c.types('y', 'and you');
      await c.run(9000);
      expect(h.heard.map((l) => l.text)).toEqual(['y on the new line']);
    }
    c.call().endCall('user_hangup');
  }, 60_000);

  it('the button, and the next line in the same instant: it is answered', async () => {
    const c = await group();
    script = old('one sentence');
    for (const [next, ids] of [[() => c.asks('no wait'), ['x', 'y', 'z']], [() => c.types('y', 'no wait'), ['y']]] as const) {
      h.heard = [];
      c.asks('hey all');
      c.call().interrupt();
      next();
      await c.run(12_000);
      expect(h.heard.map((l) => l.text).sort()).toEqual(ids.map((id) => `${id} on the new line`));
    }
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the button, and a turn it stopped then fails: no second try, and nothing about an error', async () => {
    const c = await group();
    script = old('one sentence');
    const sei = (globalThis as unknown as { window: { sei: Record<string, unknown> } }).window.sei;
    let tries = 0;
    sei.chatSend = async () => {
      tries += 1;
      await wait(900);
      throw new Error('the model is down');
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const outcomes = (): string[] => log.mock.calls.map((l) => String(l[0]).match(/reply_latency turn=\d+ (\w+)/)?.[1] ?? '').filter(Boolean);
    c.asks('hey all');
    await c.run(400);
    c.call().interrupt();
    await c.run(40_000);
    expect(outcomes()).toEqual(['aborted']);
    expect([tries, c.call().callNotice, c.call().reconnecting]).toEqual([3, '', false]);
    // Without the button there are more tries, and it is said.
    c.asks('hey all');
    await c.run(40_000);
    expect(tries).toBeGreaterThan(6);
    expect(c.call().callNotice).toBe('Something went wrong. Try again.');
    log.mockRestore();
    c.call().endCall('user_hangup');
  }, 60_000);

  it('the button, and she hangs up in the turn it stopped: she still leaves', async () => {
    const c = await group();
    script = old('one sentence');
    h.heard = [];
    c.asks('hey all');
    await c.run(600);
    c.call().interrupt();
    c.hangsUp('y');
    await c.run(9000);
    expect(c.call().participants).toEqual(['x', 'z']);
    expect(h.heard).toEqual([]);
    c.call().endCall('user_hangup');
  }, 30_000);

  for (const speaks of [true, false]) {
    it(`a cut, then a typed line before the others were asked (${speaks ? 'she is still at it' : 'she is done'}): only that one is answered`, async () => {
      const c = await group();
      script = old(speaks ? 'a search first' : 'one sentence');
      // 0.2 s before they would have been asked, or long before.
      await c.cutAt(1500, 300);
      started = [];
      c.types('x', 'typed');
      mic().onNoWords();
      await c.run(20_000);
      expect(started.map((l) => [l.id, l.text])).toEqual([['x', 'typed']]);
      expect(h.heard.filter((l) => l.full).map((l) => l.text)).toEqual(['x on the new line']);
      c.asks('Yuri, you go');
      await c.run(15_000);
      expect(started).toHaveLength(4);
      c.call().endCall('user_hangup');
    }, 30_000);
  }

  it('one companion alone: a cut by voice leaves an answer still being written as it is, the button drops it', async () => {
    const c = await callWith('x');
    for (const [button, heard] of [[false, 1], [true, 0]] as const) {
      h.heard = [];
      c.asks('how are you');
      await c.run(600);
      if (button) c.call().interrupt();
      else c.cutsIn();
      await c.run(8000);
      expect([button, h.heard.length]).toEqual([button, heard]);
      c.asks('and now');
      await c.run(8000);
      expect([button, h.heard.length]).toEqual([button, heard + 1]);
    }
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the button after a cut by voice: what was held back is dropped, too', async () => {
    const c = await group();
    script = old('one sentence');
    const cut = await c.cutAt(2000, 800);
    await c.run(1000);
    c.call().interrupt();
    await c.run(20_000);
    expect(heardSince(cut)).toEqual([]);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the button, then a new line: all three answer it, with a name in it or without', async () => {
    const c = await group();
    script = old('a search first');
    // The others still wait / are at it; she has answered / is looking it up.
    for (const at of [500, 1600, 5500, 7600]) {
      for (const line of ['no wait', 'Yuri, you go', 'Xena, again']) {
        for (const after of [0, 700, 4000]) {
          h.heard = [];
          c.asks('Xena, go');
          await c.run(at);
          c.call().interrupt();
          await c.run(after);
          const said = Date.now();
          c.asks(line);
          await c.run(20_000);
          expect([at, line, after, h.heard.filter((l) => l.at > said && l.full).map((l) => l.text).sort()]).toEqual([
            at, line, after, ['x on the new line', 'y on the new line', 'z on the new line'],
          ]);
        }
      }
    }
    c.call().endCall('user_hangup');
  }, 60_000);

  it('the player cuts in while the others still wait, and nothing comes of it: they are asked', async () => {
    const c = await group();
    script = old('a search first');
    const cut = await c.cutAt(6400, 3000);
    mic().onNoWords();
    await c.run(2700);
    // Hers goes on, as it does for a line to everybody.
    expect(h.heard.filter((l) => l.at > cut).map((l) => l.id)).toEqual(['x']);
    expect(started.map((l) => l.id)).toEqual(['x']);
    await c.run(500);
    expect(started.map((l) => l.id)).toEqual(['x', 'y', 'z']);
    await c.run(10_000);
    expect(heardSince(cut)).toHaveLength(2);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('nothing comes of the cut, one is taken off and the other is still looking something up: all of hers is heard', async () => {
    const c = await group();
    script = (id, text) => (id === 'z' ? [[1200, 'z looks it up'], [8000, 'z has it']] : old('one sentence')(id, text));
    const cut = await c.cutAt(2000, 800);
    mic().onNoWords();
    await c.run(1500);
    c.call().removeParticipant('y');
    await c.run(15_000);
    expect(heardSince(cut)).toEqual(['z looks it up', 'z has it']);
    c.call().endCall('user_hangup');
  }, 30_000);

  it('the room stays loud after a cut: eighteen seconds, then they are heard anyway', async () => {
    const c = await group();
    script = old('one sentence');
    const cut = await c.cutAt(2000, 17_500);
    mic().onNoWords();
    mic().onSpeechActive(true);
    expect(heardSince(cut)).toEqual([]);
    await c.run(10_000);
    expect(heardSince(cut)).toHaveLength(2);
    c.call().endCall('user_hangup');
  }, 60_000);

  it('the player types to one who was cut off: her answer to that is heard, the old ones are not', async () => {
    const c = await group();
    script = old('one sentence');
    const cut = await c.cutAt(2000, 500);
    c.types('y', 'typed');
    await c.run(15_000);
    expect(heardSince(cut)).toEqual(['y on the new line']);
    c.call().endCall('user_hangup');
  }, 30_000);
});

describe('the interrupt button and a companion who is in a game (T888)', () => {
  /** What each game session is told. Like the real one it hears the others, but not the button. */
  let told: string[];
  let observed: string[];
  /** Her first line, before each test begins. */
  let hello = true;

  /** x is in a game, y (and z) in the app. */
  async function inGame(...ids: string[]) {
    talkative = false;
    const c = await callWith(...ids);
    const { useDataStore } = await import('./useDataStore');
    useDataStore.setState({ summons: { x: { kind: 'online' } } } as never);
    told = [];
    observed = [];
    const sei = (globalThis as unknown as { window: { sei: Record<string, (a: { characterId: string; text: string; from?: string }) => Promise<unknown>> } }).window.sei;
    const inApp = sei.chatSend;
    sei.chatSend = async (a) => {
      if (a.characterId !== 'x') return inApp(a);
      told.push(a.text);
      return { replies: [], routed: true };
    };
    sei.voiceObserve = async (a) => {
      observed.push(`${a.characterId} < ${a.from}: ${a.text}`);
      return undefined;
    };
    if (hello) {
      push('x', 'hi, i am in the game', { causedAt: Date.now() - 1000 });
      await c.run(20_000);
      for (const l of [h.heard, turns, observed]) l.length = 0;
    }
    return {
      ...c,
      /** Her session sends a line about something from `since`. */
      sends: (text: string, since: number): void => push('x', text, { causedAt: since }),
      press: async (): Promise<void> => {
        c.call().interrupt();
        await c.run(10);
      },
      heard: (): Array<[string, string]> => h.heard.map((l) => [l.id, l.text]),
      over: (): void => c.call().endCall('user_hangup'),
    };
  }

  it('thought up: her line comes after the press, is not played, and nobody reacts to it', async () => {
    for (const ids of [['x'], ['x', 'y']]) {
      const c = await inGame(...ids);
      const asked = Date.now();
      c.asks('Xena, how is it going');
      await c.run(300);
      const before = turns.length;
      await c.press();
      await c.run(2200);
      c.sends('pretty good over here', asked);
      await c.run(15_000);
      expect(c.heard()).toEqual([]);
      expect(turns.length).toBe(before);
      expect(observed.filter((l) => l.includes('pretty good'))).toEqual([]);
      c.over();
      vi.resetModules();
    }
  }, 60_000);

  it('sent, and in the last moment before the press', async () => {
    const c = await inGame('x', 'y');
    c.sends('pretty good over here', Date.now() - 2000);
    await c.press();
    await c.run(15_000);
    expect(h.heard.filter((l) => l.full)).toEqual([]);
    expect(c.turnsOf('y')).toEqual([]);
    c.over();
  }, 30_000);

  it('on its way as speech, playing, or waiting behind another line', async () => {
    for (const at of [200, 1000]) {
      const c = await inGame('x', 'y');
      const since = Date.now() - 2000;
      c.sends('pretty good over here, i found some iron', since);
      c.sends('and the house is nearly done as well', since);
      await c.run(at);
      await c.press();
      await c.run(15_000);
      expect([at, h.heard.filter((l) => l.full)]).toEqual([at, []]);
      expect([at, c.turnsOf('y')]).toEqual([at, []]);
      c.over();
      vi.resetModules();
    }
  }, 60_000);

  it('what comes of something new is played, and the room has its turn on it', async () => {
    const c = await inGame('x', 'y');
    await c.press();
    await c.run(1000);
    const sei = (globalThis as unknown as { window: { sei: Record<string, (a: object) => Promise<unknown>> } }).window.sei;
    const asked: object[] = [];
    for (const k of ['voiceTtsStream', 'voiceTts']) {
      const real = sei[k];
      sei[k] = (a) => (asked.push(a), real(a));
    }
    c.sends('creeper behind you', Date.now() - 500);
    await c.run(6000);
    expect(asked[0]).toMatchObject({ characterId: 'x', text: 'creeper behind you' });
    expect(asked[0]).not.toHaveProperty('causedAt');
    expect(c.heard()[0]).toEqual(['x', 'creeper behind you']);
    expect(c.turnsOf('y')).toEqual(['y < creeper behind you']);
    c.over();
  }, 30_000);

  it('her first hello was cut off by the press: the room has its turn on the next line', async () => {
    hello = false;
    const c = await inGame('x', 'y');
    hello = true;
    const since = Date.now();
    await c.run(500);
    await c.press();
    c.sends('hi, i am in the game', since);
    await c.run(3000);
    expect(c.heard()).toEqual([]);
    c.sends('creeper behind you', Date.now());
    await c.run(6000);
    expect(c.heard()[0]).toEqual(['x', 'creeper behind you']);
    expect(c.turnsOf('y')).toEqual(['y < creeper behind you']);
    c.over();
  }, 30_000);

  it('both answer the next line of the player', async () => {
    const c = await inGame('x', 'y');
    const first = Date.now();
    c.asks('how is it going');
    await c.run(300);
    await c.press();
    await c.run(500);
    const second = Date.now();
    c.asks('what do you see');
    await c.run(700);
    c.sends('pretty good over here', first);
    c.sends('trees, mostly', second);
    await c.run(15_000);
    expect(told).toEqual(['how is it going', 'what do you see']);
    const heard = h.heard.filter((l) => l.full).map((l) => l.text);
    expect(heard).toContain('trees, mostly');
    expect(heard).not.toContain('pretty good over here');
    expect(h.heard.some((l) => l.id === 'y' && l.full)).toBe(true);
    c.over();
  }, 30_000);

  it('pressed twice, and pressed while nobody speaks', async () => {
    const c = await inGame('x', 'y');
    await c.press();
    await c.run(2000);
    const between = Date.now();
    await c.run(500);
    await c.press();
    c.sends('pretty good over here', between);
    await c.run(5000);
    expect(c.heard()).toEqual([]);
    c.sends('i am home', Date.now() - 100);
    await c.run(4000);
    expect(c.heard()[0]).toEqual(['x', 'i am home']);
    c.over();
  }, 30_000);

  it('the clock is set back after the press: she is not mute until it has caught up', async () => {
    const c = await inGame('x', 'y');
    await c.press();
    await c.run(500);
    vi.setSystemTime(Date.now() - 3_600_000);
    c.sends('trees, mostly', Date.now());
    await c.run(6000);
    expect(c.heard()[0]).toEqual(['x', 'trees, mostly']);
    c.over();
  }, 30_000);

  it('a cut by voice leaves her line as it was: the button is the wish for quiet', async () => {
    const c = await inGame('x', 'y');
    const asked = Date.now();
    c.asks('how is it going');
    await c.run(300);
    c.cutsIn();
    await c.run(500);
    c.sends('pretty good over here', asked);
    await c.run(6000);
    expect(c.heard()).toContainEqual(['x', 'pretty good over here']);
    c.over();
  }, 30_000);
});
