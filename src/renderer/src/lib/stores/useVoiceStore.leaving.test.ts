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
