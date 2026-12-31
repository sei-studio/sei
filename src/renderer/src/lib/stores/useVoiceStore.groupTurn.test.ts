/**
 * Who gets a turn on a group call when the player speaks, and when (T871). A
 * name in the line decides who is asked first; everybody else is asked about
 * the same line right after her. Nobody is ever left without a turn.
 *
 * Drives the REAL useVoiceStore with the audio pieces stubbed, the way
 * useVoiceStore.quickAnswer.test.ts does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, SpokenLineContext } from '@shared/ipc';

const h = vi.hoisted(() => ({ dictation: null as unknown, capture: null as unknown }));

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: () => ({
    enqueue: () => {},
    enqueueStream: () => ({ push: () => {}, end: () => {}, fail: () => {} }),
    speaking: () => false,
    hasLines: () => false,
    dropSpeaker: () => {},
    clear: () => {},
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
  createDictation: async (opts: { onMicReady?: () => void }) => {
    h.dictation = opts;
    opts.onMicReady?.();
    return anything();
  },
}));

vi.mock('./useBackseatStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./useBackseatStore')>()),
  backseatCapture: () => h.capture,
}));

let push: (p: { characterId: string; message: ChatMessage; speech: SpokenLineContext }) => void;
let chatSend: ReturnType<typeof vi.fn>;
let observe: ReturnType<typeof vi.fn>;
let react: ReturnType<typeof vi.fn>;
let greet: ReturnType<typeof vi.fn>;
let latency: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  h.capture = null;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  // She answers with one line, over the push, as main streams it.
  chatSend = vi.fn(async (a: { characterId: string }) => {
    push({ characterId: a.characterId, message: { id: a.characterId, role: 'companion', text: `line of ${a.characterId}`, ts: 1, voice: true }, speech: {} });
    return { replies: [], streamed: true };
  });
  observe = vi.fn(async () => undefined);
  react = vi.fn(async () => []);
  greet = vi.fn(async () => undefined);
  latency = vi.fn(async () => undefined);
  const sei = new Proxy(
    {
      platform: 'linux',
      chatSend,
      voiceObserve: observe,
      // A turn refetches its companion; without this she loses her name.
      getCharacter: async (id: string) => ({ id, name: id[0].toUpperCase() + id.slice(1) }),
      voiceCompanionTurn: react,
      voiceGreet: greet,
      track: async (event: string, props: unknown) => (event === 'reply_latency' ? (latency as unknown as (p: unknown) => Promise<void>)(props) : undefined),
      getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
      voiceElevenKeyStatus: async () => ({ present: false }),
      speechPackStatus: async () => ({ packs: {} }),
      onChatMessage: (cb: typeof push) => ((push = cb), () => {}),
      onVoiceTtsChunk: () => () => {},
      onPersonaBlocked: () => () => {},
    } as Record<string | symbol, unknown>,
    { get: (t, k) => (k in t ? t[k] : async () => undefined) },
  );
  (globalThis as unknown as { window: unknown }).window = {
    sei,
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

/** A live call with these companions; `inGame` ones have a running game session. */
async function call(names: string[], inGame: string[] = []): Promise<(line: string) => Promise<void>> {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { useDataStore } = await import('./useDataStore');
  useDataStore.setState({
    characters: names.map((n) => ({ id: n.toLowerCase(), name: n })) as never,
    summons: Object.fromEntries(inGame.map((n) => [n.toLowerCase(), { kind: 'online' }])) as never,
  });
  const dial = useVoiceStore.getState().startCall(names[0].toLowerCase());
  await vi.advanceTimersByTimeAsync(8_000);
  await dial;
  for (const n of names.slice(1)) useVoiceStore.getState().addParticipant(n.toLowerCase());
  await vi.advanceTimersByTimeAsync(3_000);
  expect(useVoiceStore.getState().status).toBe('live');
  chatSend.mockClear();
  observe.mockClear();
  return async (line) => {
    (h.dictation as { onUtterance: (t: string) => void }).onUtterance(line);
    await vi.advanceTimersByTimeAsync(100);
  };
}
type Sent = { characterId: string; text: string; voicePeers?: string[]; order?: { asked: string; first?: string; answered?: boolean; open?: Array<{ text: string; named?: boolean; begun?: boolean }> } };
const sends = (): Sent[] => chatSend.mock.calls.map((c) => c[0] as Sent);
const asked = (): string[] => sends().map((c) => c.characterId);
const orderOf = (id: string): Sent['order'] => sends().filter((c) => c.characterId === id).at(-1)?.order;
const observed = (): Array<{ characterId: string; from: string; text: string; stop?: boolean }> => observe.mock.calls.map((c) => c[0]);
const heardFromPlayer = (): string[] => observed().filter((c) => c.from === 'player').map((c) => c.characterId);
const later = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const speak = (id: string, text = `line of ${id}`): void =>
  push({ characterId: id, message: { id: `${id}${text}`, role: 'companion', text, ts: 1, voice: true }, speech: {} });

/** From here on nobody's turn ends by itself: `finish(id, line)` says the line (none = she stays silent) and ends her last one. */
type TurnResult = { endCall?: true; replies?: Array<{ text: string }> };
function slowAnswers(): (id: string, text?: string, result?: TurnResult) => Promise<void> {
  const open = new Map<string, (result?: TurnResult) => void>();
  chatSend.mockImplementation((a: Sent) => {
    open.get(a.characterId)?.(); // a new turn stops the one before, as in main
    return new Promise((r) => open.set(a.characterId, (result) => r({ replies: [], streamed: true, ...result })));
  });
  observe.mockImplementation(async (a: { characterId: string; stop?: boolean }) => {
    if (a.stop) open.get(a.characterId)?.();
  });
  return async (id, text, result) => {
    if (text) speak(id, text);
    open.get(id)?.(result);
    await later(0);
  };
}

describe('a player line with one companion named in it', { timeout: 120_000 }, () => {
  it('is asked of her first, then of the other, who has the answer in front of her', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    expect(sends()).toMatchObject([{ characterId: 'marv', voicePeers: ['Sui'], order: { asked: 'first' } }]);
    expect(observed()).toEqual([{ characterId: 'sui', from: 'player', text: 'Marv, go to the bridge', stop: true }]);
    await later(2_000);
    expect(asked()).toEqual(['marv']);

    await finish('marv', 'on my way');
    await later(300);
    expect(sends()[1]).toMatchObject({
      characterId: 'sui',
      text: 'Marv, go to the bridge',
      voicePeers: ['Marv'],
      order: { asked: 'after', first: 'Marv', answered: true },
    });
    expect(observed().at(-1)).toEqual({ characterId: 'sui', from: 'Marv', text: 'on my way' });

    // The turn she had is her turn: no reaction to the same answer on top of it.
    await finish('sui');
    await later(4_000);
    expect(asked()).toEqual(['marv', 'sui']);
    expect(react).not.toHaveBeenCalled();
  });

  it('goes on as banter when the second one speaks', async () => {
    const say = await call(['Sui', 'Marv']);
    await say('Marv, go to the bridge');
    await later(3_000);
    expect(asked()).toEqual(['marv', 'sui']);
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ characterId: 'marv', speakerName: 'Sui', text: 'line of sui' }]);
  });

  it('with three on the call, the two others are asked together, after her', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    expect(asked()).toEqual(['marv']);
    await finish('marv', 'on my way');
    await later(300);
    expect(asked()).toEqual(['marv', 'sui', 'lyra']);
    for (const id of ['sui', 'lyra']) expect(orderOf(id)).toEqual({ asked: 'after', first: 'Marv', answered: true });
    // Sui speaks while Lyra's turn runs: no reaction may take that turn away.
    await finish('sui', 'have fun');
    await later(4_000);
    expect(react.mock.calls.some((c) => c[0].characterId === 'lyra')).toBe(false);
    await finish('lyra', 'me too');
    await later(1_000);
    expect(react.mock.calls.some((c) => c[0].characterId === 'lyra')).toBe(false);
    expect(observed()).toContainEqual({ characterId: 'lyra', from: 'Sui', text: 'have fun' });
  });

  for (const names of [['Sui', 'Marv'], ['Sui', 'Marv', 'Lyra', 'Nova']]) {
    const others = names.filter((n) => n !== 'Marv').map((n) => n.toLowerCase());

    it(`${names.length} on the call: a silent one hands over at once`, async () => {
      const say = await call(names);
      const finish = slowAnswers();
      await say('Marv, you there?');
      await finish('marv');
      await later(300);
      expect(asked()).toEqual(['marv', ...others]);
      for (const id of others) expect(orderOf(id)).toEqual({ asked: 'after', first: 'Marv', answered: false });
    });

    it(`${names.length} on the call: nobody waits longer than five seconds for one who takes too long`, async () => {
      const say = await call(names);
      const finish = slowAnswers();
      await say('Marv, you there?');
      await later(4_800);
      expect(asked()).toEqual(['marv']);
      await later(300);
      expect(asked()).toEqual(['marv', ...others]);
      // Late, and still heard by everybody, without taking anyone's turn away.
      await finish('marv', 'sorry, here');
      await later(3_000);
      expect(react).not.toHaveBeenCalled();
      for (const id of others) await finish(id, 'there you are');
      await later(100);
      for (const id of others) expect(observed()).toContainEqual({ characterId: id, from: 'Marv', text: 'sorry, here' });
    });
  }

  it('hands over when her turn fails, and she is still tried again', async () => {
    const say = await call(['Sui', 'Marv']);
    chatSend.mockImplementation(async (a: Sent) => {
      if (a.characterId === 'marv') throw new Error('boom');
      return { replies: [], streamed: true };
    });
    await say('Marv, you there?');
    await later(300);
    expect(asked().slice(0, 2)).toEqual(['marv', 'sui']);
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Marv', answered: false });
    await later(20_000);
    expect(asked().filter((id) => id === 'marv').length).toBeGreaterThan(1);
    expect(asked().filter((id) => id === 'sui')).toHaveLength(1);
  });

  it('hands over when she leaves the call', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    slowAnswers();
    await say('Bye Marv, talk later!');
    expect(asked()).toEqual(['marv']);
    (await import('./useVoiceStore')).useVoiceStore.getState().removeParticipant('marv');
    await later(300);
    expect(asked()).toEqual(['marv', 'sui', 'lyra']);
  });

  it('waits for the end of what the player is saying before the others are asked', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    await say('Marv, go to the bridge');
    useVoiceStore.setState({ userSpeaking: true });
    await finish('marv', 'ok');
    await later(2_000);
    expect(asked()).toEqual(['marv']);
    useVoiceStore.setState({ userSpeaking: false }); // a cough
    await later(300);
    expect(asked()).toEqual(['marv', 'sui']);
  });

  it('is not held up by a noisy room: four seconds of talk, then the others are asked anyway', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    (h.dictation as { onSpeechActive: (on: boolean) => void }).onSpeechActive(true); // and it stays on
    await finish('marv');
    await later(3_800);
    expect(asked()).toEqual(['marv']);
    await later(700);
    expect(asked()).toEqual(['marv', 'sui', 'lyra']);
    // Marv was silent when the wait began and may have spoken in it: nothing is claimed.
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Marv' });
  });

  it('claims nothing on a second try that was true only on the first', async () => {
    const say = await call(['Sui', 'Marv']);
    let down = true;
    chatSend.mockImplementation(async () => {
      if (down) throw new Error('ECONNRESET');
      return { replies: [], streamed: true };
    });
    await say('Marv, you there?');
    await later(300);
    down = false;
    await later(5_000);
    const orders = (id: string): unknown[] => sends().filter((c) => c.characterId === id).map((c) => c.order);
    expect(orders('marv')).toEqual([{ asked: 'first' }, undefined]);
    expect(orders('sui')).toEqual([{ asked: 'after', first: 'Marv', answered: false }, { asked: 'after', first: 'Marv' }]);
  });

  it('typing while the others are held by the mic takes their note away', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    await say('Marv, go to the bridge');
    useVoiceStore.setState({ userSpeaking: true });
    await finish('marv', 'ok');
    await later(500);
    (await import('../voice/voiceBridge')).notifyPlayerText('marv', 'look at this link');
    await later(4_500);
    expect(orderOf('lyra')).toEqual({ asked: 'after' });
  });

  it('ends with the call', async () => {
    const say = await call(['Sui', 'Marv']);
    slowAnswers();
    await say('Marv, go to the bridge');
    (await import('./useVoiceStore')).useVoiceStore.getState().endCall();
    await later(8_000);
    expect(asked()).toEqual(['marv']);
  });
});

describe('a player line for everybody', { timeout: 120_000 }, () => {
  it.each([
    'What do you all want to do?',
    'Did you ask Marv about it?',
    'My bar, go to the bridge',
    'Marv is right.',
    'Hi Sui, hi Marv!',
    'Sui, can you and Marv join my world?',
    'Marv, Sui, come here',
  ])('asks all of them at once: %s', async (line) => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    slowAnswers();
    await say(line);
    expect(asked().sort()).toEqual(['lyra', 'marv', 'sui']);
    expect(sends().some((c) => 'order' in c)).toBe(false);
    expect(observe).not.toHaveBeenCalled();
  });

  it('asks two who share the name at once', async () => {
    const say = await call(['Sui', 'Marv']);
    const { useDataStore } = await import('./useDataStore');
    useDataStore.setState({ characters: [{ id: 'sui', name: 'Marv' }, { id: 'marv', name: 'Marv' }] as never });
    slowAnswers();
    await say('Marv, come here');
    expect(asked().sort()).toEqual(['marv', 'sui']);
  });

  it('is not held up by one who was asked before the line, and reactions still follow', async () => {
    // Every answer cut short by the next line, then a normal one: the room must react to it.
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Sui, how are you?');
    await say('Marv, and you?');
    await say('Lyra, you too?');
    await say('so what do you want to play');
    react.mockClear();
    for (const id of ['marv', 'lyra']) await finish(id);
    await finish('sui', 'chess maybe');
    await later(3_000);
    expect(react).toHaveBeenCalledTimes(1);
    expect(react.mock.calls[0][0]).toMatchObject({ speakerName: 'Sui', text: 'chess maybe' });
  });
});

describe('the turn after one she had to wait for', { timeout: 120_000 }, () => {
  /** Sui was named and has answered; Marv's turn on the same line is running. */
  async function marvsTurn(): Promise<{ say: (line: string) => Promise<void>; finish: (id: string, text?: string) => Promise<void> }> {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Sui, how are you?');
    await finish('sui', 'fine');
    await later(300);
    expect(asked()).toEqual(['sui', 'marv']);
    react.mockClear();
    return { say, finish };
  }

  it('still gets a reaction, when a new line came right after he spoke', async () => {
    const { say, finish } = await marvsTurn();
    await finish('marv', 'me too');
    await say('so what now?');
    await finish('sui');
    await finish('marv', 'chess maybe');
    await later(3_000);
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ characterId: 'sui', speakerName: 'Marv', text: 'chess maybe' }]);
  });

  it('typing meanwhile: what he says is heard and opens no reaction, his next line on his own does', async () => {
    const { finish } = await marvsTurn();
    (await import('../voice/voiceBridge')).notifyPlayerText('sui', 'look at this');
    await finish('marv', 'me too');
    await later(3_000);
    expect(observed()).toContainEqual({ characterId: 'sui', from: 'Marv', text: 'me too' });
    expect(react).not.toHaveBeenCalled();
    speak('marv', 'oh, a village');
    await later(3_000);
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ characterId: 'sui', text: 'oh, a village' }]);
  });
});

describe('an answer cut short by a line with another name', { timeout: 120_000 }, () => {
  it.each(['Marv, join my world', 'Bye Marv, talk later', 'Marv, remember my exam is on Friday'])('is asked for again: %s', async (request) => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say(request);
    await say('Sui, how was your day?');
    expect(asked()).toEqual(['marv', 'sui']);
    // Both lines are in his transcript, in order, before his new turn: the first
    // came with the turn that was stopped, the second here.
    expect(observed().filter((o) => o.characterId === 'marv')).toEqual([{ characterId: 'marv', from: 'player', text: 'Sui, how was your day?', stop: true }]);
    await finish('sui', 'good!');
    await later(300);
    expect(asked()).toEqual(['marv', 'sui', 'marv']);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Sui', answered: true, open: [{ text: request, named: true }] });
  });

  it('is still open when a third line comes before his turn', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Marv, join my world');
    await say('Sui, how was your day?');
    await say('Lyra, and yours?');
    await finish('lyra', 'fine');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Lyra', answered: true, open: [{ text: 'Marv, join my world', named: true }] });
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Lyra', answered: true, open: [{ text: 'Sui, how was your day?', named: true }] });
    await finish('marv', 'joining');
    await finish('sui');
    await say('Sui, tell me more');
    await finish('sui', 'well');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Sui', answered: true });
  });

  it('two lines to him: both are open, in order', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Thanks Marv, that was fun.');
    await say('Marv, I got the job!');
    await say('Sui, how was your day?');
    await finish('sui', 'good!');
    await later(300);
    expect(asked()).toEqual(['marv', 'marv', 'sui', 'marv']);
    expect(orderOf('marv')?.open).toEqual([{ text: 'Thanks Marv, that was fun.', named: true }, { text: 'Marv, I got the job!', named: true }]);
    // Through with them: the next one finds nothing open.
    await finish('marv', 'congrats');
    await say('Sui, tell me more');
    await finish('sui', 'well');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Sui', answered: true });
  });

  it('two lines to him, and he is through with both before the next one: nothing is open', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Thanks Marv, that was fun.');
    await say('Marv, I got the job!');
    await finish('marv', 'congrats');
    await say('Sui, how was your day?');
    await finish('sui', 'good!');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Sui', answered: true });
  });

  it('a line to nobody is open for everybody, and says that no name was in it; a line to another one is not', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say("ugh, it's raining again");
    await say('Sui, how was your day?');
    await finish('sui', 'good!');
    await later(300);
    for (const id of ['marv', 'lyra']) expect(orderOf(id)?.open).toEqual([{ text: "ugh, it's raining again" }]);
    await finish('marv');
    await finish('lyra');
    await say('Sui, tell me more');
    await finish('sui', 'well');
    await later(300); // marv and lyra are on Sui's line now
    await say('Lyra, and you?');
    await finish('lyra', 'fine');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Lyra', answered: true });
  });

  it('that he has said something to it already goes along', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Marv, what is the weather like?');
    speak('marv', 'let me check');
    await say('Sui, how was your day?');
    await finish('sui', 'good!');
    await later(300);
    expect(orderOf('marv')?.open).toEqual([{ text: 'Marv, what is the weather like?', named: true, begun: true }]);
    // The same when it was his waiting turn that said something.
    await finish('marv');
    await say('Bye Marv, talk later');
    await say('Sui, still there?');
    await finish('sui', 'yes');
    await later(300);
    expect(orderOf('marv')?.open).toEqual([{ text: 'Bye Marv, talk later', named: true }]);
    speak('marv', 'bye!');
    await later(50);
    await say('Lyra, and you?');
    await finish('lyra', 'fine');
    await later(300);
    expect(orderOf('marv')?.open).toEqual([{ text: 'Bye Marv, talk later', named: true, begun: true }]);
  });

  it('a goodbye he only gets to in his waiting turn: he hangs up, once, and the call goes on', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    await say('Bye Marv, talk later.');
    await say('Sui, how was your day?');
    await finish('sui', 'good!');
    await later(300);
    await finish('lyra');
    expect(asked()).toEqual(['marv', 'sui', 'marv', 'lyra']);
    await finish('marv', 'bye, talk later', { endCall: true });
    await later(12_000);
    expect(useVoiceStore.getState().participants).toEqual(['sui', 'lyra']);
    expect(useVoiceStore.getState().status).toBe('live');
    expect(asked()).toEqual(['marv', 'sui', 'marv', 'lyra']);
  });

  it('a line the button stopped does not come back as open, also when its turn is still running', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    for (const line of ['Bye Marv, talk later.', "ugh, it's raining again"]) {
      await say(line);
      useVoiceStore.getState().interrupt();
      await say('Sui, how was your day?');
      await finish('sui', `good! (${line})`);
      await later(300);
      for (const id of ['marv', 'lyra']) expect(orderOf(id)).toEqual({ asked: 'after', first: 'Sui', answered: true });
      await finish('marv');
      await finish('lyra');
    }
    // A line after the button counts again.
    await say('Marv, I got the job!');
    await say('Sui, still there?');
    await finish('sui', 'yes');
    await later(300);
    expect(orderOf('marv')?.open).toEqual([{ text: 'Marv, I got the job!', named: true }]);
  });

  it('is not brought up again after the player pressed the button', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    await say('Marv, join my world');
    await say('Sui, how was your day?');
    useVoiceStore.getState().interrupt();
    await finish('sui', 'good!');
    await later(8_000);
    expect(asked()).toEqual(['marv', 'sui']); // nor is anybody asked about that line
    await say('Sui, tell me more');
    await finish('sui', 'well');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Sui', answered: true });
    expect(orderOf('lyra')).toEqual({ asked: 'after', first: 'Sui', answered: true });
  });

  it('after the button the wait for the one who was named is over: what another one says gets its reaction', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    speak('marv', 'hey everyone'); // his greeting
    await later(3_000);
    react.mockClear();
    await say('Sui, how was your day?');
    useVoiceStore.getState().interrupt();
    speak('marv', 'Lyra, do you hear that');
    await later(3_000);
    expect(react).toHaveBeenCalledTimes(1);
  });

  it('is not brought up again after she left the call and came back', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    await say('Marv, join my world');
    await say('Sui, how was your day?');
    useVoiceStore.getState().removeParticipant('marv');
    await later(500);
    useVoiceStore.getState().addParticipant('marv');
    await later(500);
    await say('Sui, tell me more');
    await finish('sui', 'well');
    await later(300);
    expect(orderOf('marv')).toEqual({ asked: 'after', first: 'Sui', answered: true });
  });

  it('is asked for once more with the next line when that has no name', async () => {
    const say = await call(['Sui', 'Marv']);
    slowAnswers();
    await say('Marv, join my world');
    await say('it is raining here');
    expect(asked()).toEqual(['marv', 'sui', 'marv']);
    await later(8_000);
    expect(asked()).toEqual(['marv', 'sui', 'marv']);
  });
});

describe('a turn that fails right after it stopped an older one', { timeout: 120_000 }, () => {
  it('is tried again', async () => {
    const say = await call(['Sui', 'Marv']);
    let marvs = 0;
    let stopFirst = (_e: Error): void => {};
    chatSend.mockImplementation((a: Sent) => {
      if (a.characterId !== 'marv') return Promise.resolve({ replies: [], streamed: true });
      marvs += 1;
      if (marvs === 1) return new Promise((_r, reject) => { stopFirst = reject; });
      stopFirst(new Error('CHAT_ABORTED')); // as main does it: the new turn is on its way already
      if (marvs === 2) return new Promise((_r, reject) => setTimeout(() => reject(new Error('ECONNRESET')), 50));
      return Promise.resolve({ replies: [], streamed: true });
    });
    await say('what now?');
    await say('and later?');
    await later(5_000);
    expect(marvs).toBe(3);
  });
});

describe('a busy companion the others keep talking to', { timeout: 120_000 }, () => {
  it('is asked by name in the middle of her answer: nobody else answers for her', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('what is the weather in Lisbon?');
    await finish('marv');
    await finish('sui', 'Lyra, can you look?');
    speak('lyra', 'let me check');
    await later(3_000);
    expect(react).not.toHaveBeenCalled();
    await finish('lyra', 'sunny');
    await later(3_000);
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ speakerName: 'Lyra', text: 'sunny' }]);
  });

  it('reacts once, to the newest line, and has heard the rest', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('what shall we do?');
    await finish('sui');
    await finish('lyra');
    for (const n of [1, 2, 3]) {
      speak(n % 2 ? 'sui' : 'lyra', `Marv, idea ${n}`);
      await later(2_000);
    }
    expect(react).not.toHaveBeenCalled();
    await finish('marv');
    await later(200);
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ characterId: 'marv', text: 'Marv, idea 3' }]);
    for (const n of [1, 2]) expect(observed()).toContainEqual({ characterId: 'marv', from: n % 2 ? 'Sui' : 'Lyra', text: `Marv, idea ${n}` });
  });
});

describe('others on the call', { timeout: 120_000 }, () => {
  it('a joining companion finishes her greeting before she is asked', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    const { useVoiceStore } = await import('./useVoiceStore');
    const { useDataStore } = await import('./useDataStore');
    useDataStore.setState({ characters: [...useDataStore.getState().characters, { id: 'lyra', name: 'Lyra' }] as never });
    let greeted = (): void => {};
    greet.mockImplementation(() => new Promise<void>((r) => { greeted = r; }));
    useVoiceStore.getState().addParticipant('lyra');
    await say('Sui, look who is here');
    await finish('sui', 'oh hi');
    await later(1_000);
    expect(asked()).toEqual(['sui', 'marv']);
    speak('lyra', 'hey everyone');
    greeted();
    await later(300);
    expect(asked()).toEqual(['sui', 'marv', 'lyra']);
  });

  it('typing asks the ones who wait right away, and stops nobody', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    const { notifyPlayerText } = await import('../voice/voiceBridge');
    await say('Marv, go to the bridge');
    observe.mockClear();
    notifyPlayerText('sui', 'look at this link');
    await later(100);
    expect(observed()).toEqual([
      { characterId: 'marv', from: 'player', text: 'look at this link' },
      { characterId: 'lyra', from: 'player', text: 'look at this link' },
    ]);
    // Sui answers both in the turn the chat store starts for her.
    expect(asked()).toEqual(['marv', 'lyra']);
    expect(orderOf('lyra')).toEqual({ asked: 'after' });
    // The typed line is the newer one: her answer to it is what the room picks
    // up, and an answer to the spoken one is only heard.
    react.mockClear();
    speak('sui', 'cool link');
    await finish('lyra', 'which bridge?');
    await finish('marv');
    await later(3_000);
    expect(observed()).toContainEqual({ characterId: 'sui', from: 'Lyra', text: 'which bridge?' });
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ speakerName: 'Sui', text: 'cool link' }]);
  });

  it('one in a game gets the line at once, whoever is named', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra'], ['Sui']);
    slowAnswers();
    await say('Marv, how was your day?');
    expect(asked().sort()).toEqual(['marv', 'sui']);
    expect(orderOf('sui')).toBeUndefined();
    expect(heardFromPlayer()).toEqual(['lyra']);
  });

  it.each(['chess', 'draw'])('one playing %s gets the line at once, and answers through the game', async (game) => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const { useChessStore } = await import('./useChessStore');
    const { useDrawStore } = await import('./useDrawStore');
    if (game === 'chess') useChessStore.setState({ games: { sui: { status: 'playing' } } as never });
    else useDrawStore.setState({ games: { sui: { phase: 'drawing' } } as never });
    const finish = slowAnswers();
    await say('Marv, how was your day?');
    expect(asked().sort()).toEqual(['marv', 'sui']);
    expect(heardFromPlayer()).toEqual(['lyra']);
    await finish('marv', 'long');
    await later(300);
    expect(asked()).toHaveLength(3);

    // Named herself: her send returns before she has said anything.
    chatSend.mockClear();
    chatSend.mockImplementation(async () => ({ replies: [], routed: true }));
    await say('Sui, your move');
    await later(1_500);
    expect(asked()).toEqual(['sui']);
    speak('sui', 'thinking');
    await later(1_200);
    expect(asked()).toEqual(['sui', 'marv', 'lyra']);
  });

  it('a companion asked at once with others keeps her turn when another one speaks first', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('what shall we do?');
    await finish('sui', 'nether!');
    await later(3_000);
    expect(react).not.toHaveBeenCalled();
    await finish('marv');
    await later(500);
    expect(react.mock.calls.map((c) => c[0])).toMatchObject([{ characterId: 'marv', speakerName: 'Sui', text: 'nether!' }]);
  });
});

describe('reply_latency on a group call', { timeout: 120_000 }, () => {
  it('says how many were on, whether a name decided the order, and when nobody answered', async () => {
    const say = await call(['Sui', 'Marv']);
    latency.mockClear();
    const finish = slowAnswers();
    await say('Marv, you there?');
    await finish('marv');
    await later(300);
    expect(latency).not.toHaveBeenCalled(); // Sui may still answer
    await finish('sui');
    await later(5_000);
    expect(latency.mock.calls.map((c) => c[0])).toMatchObject([{ outcome: 'silent', companions: 2, asked_first: 'named' }]);
    await say('anybody?');
    await finish('sui');
    await finish('marv');
    await later(5_000);
    expect(latency.mock.calls.at(-1)![0]).toMatchObject({ outcome: 'silent', companions: 2, asked_first: 'everyone' });
    expect(JSON.stringify(latency.mock.calls)).not.toMatch(/marv|sui|anybody/i);
  });
});

describe('the wait for the one who was named, and what else happens on the call', { timeout: 120_000 }, () => {
  const reactions = (): unknown[] => react.mock.calls.map((c) => c[0]);
  const store = async () => (await import('./useVoiceStore')).useVoiceStore.getState();
  const cutIn = (): void => (h.dictation as { onBargeIn: () => void }).onBargeIn();

  it('she has said goodbye and is on her way out: the others are asked at once', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    slowAnswers();
    (await import('../voice/voiceBridge')).requestRemoteEndCall('marv');
    await say('Marv, wait, one more thing!');
    expect(asked()).toEqual(['sui', 'lyra']);
    expect(sends().map((c) => [c.voicePeers, c.order])).toEqual([[['Lyra'], undefined], [['Sui'], undefined]]);
    expect(heardFromPlayer()).toEqual([]);
    await later(8_000);
    expect((await store()).participants).toEqual(['sui', 'lyra']);
    expect(asked()).toEqual(['sui', 'lyra']);
  });

  it('she hangs up in her answer: the others get their turn on it and go on without her', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Bye Marv, talk later!');
    await finish('marv', 'bye you all', { endCall: true });
    await later(300);
    expect(asked()).toEqual(['marv', 'sui', 'lyra']);
    for (const id of ['sui', 'lyra']) {
      expect(orderOf(id)).toEqual({ asked: 'after', first: 'Marv', answered: true });
      expect(sends().find((c) => c.characterId === id)?.voicePeers).toEqual([id === 'sui' ? 'Lyra' : 'Sui']);
    }
    await finish('lyra');
    await finish('sui', 'and then there were two');
    await later(8_000);
    expect((await store()).participants).toEqual(['sui', 'lyra']);
    expect(asked()).toHaveLength(3);
    expect(reactions()).toMatchObject([{ characterId: 'lyra', speakerName: 'Sui', text: 'and then there were two', peers: ['Sui'] }]);
  });

  it('she hangs up, and the player types to the only other one: one turn, on both lines', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Bye Marv, talk later!');
    await finish('marv', 'bye you two', { endCall: true });
    (await import('../voice/voiceBridge')).notifyPlayerText('sui', 'look at this link');
    await later(8_000);
    expect(asked()).toEqual(['marv']); // Sui's turn is the one the chat store starts for her
  });

  it('"let me check": the others wait for what she finds, and nobody answers that line', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Marv, what is the weather in Lisbon?');
    await later(1_500);
    speak('marv', 'let me check');
    await later(13_000);
    expect(asked()).toEqual(['marv']);
    await finish('marv', 'sunny');
    await later(300);
    expect(asked()).toEqual(['marv', 'sui', 'lyra']);
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Marv', answered: true });
    expect(observed().filter((o) => o.characterId === 'sui').map((o) => o.text)).toEqual(['Marv, what is the weather in Lisbon?', 'let me check', 'sunny']);
    expect(reactions()).toEqual([]);
  });

  it('"let me check", and nothing comes: twenty seconds, then the others are asked', async () => {
    const say = await call(['Sui', 'Marv']);
    slowAnswers();
    await say('Marv, what is the weather in Lisbon?');
    speak('marv', 'let me check');
    await later(19_000);
    expect(asked()).toEqual(['marv']);
    await later(2_500);
    expect(asked()).toEqual(['marv', 'sui']);
  });

  it('she is cut off and asked again: she comes first again, the other one has one turn, on the new line', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    speak('marv', 'which bri');
    cutIn();
    await later(900);
    await say('Marv, the one in the north');
    expect(asked()).toEqual(['marv', 'marv']);
    await later(3_000);
    expect(asked()).toHaveLength(2);
    await finish('marv', 'on my way');
    await later(300);
    expect(sends().slice(2)).toMatchObject([{ characterId: 'sui', text: 'Marv, the one in the north', order: { asked: 'after', first: 'Marv', answered: true } }]);
    // What the cut stopped is over: the new exchange gets its reactions.
    await finish('sui', 'bring a torch');
    await later(3_000);
    expect(reactions()).toMatchObject([{ characterId: 'marv', speakerName: 'Sui', text: 'bring a torch' }]);
  });

  it('she stays silent, and what the other one says instead gets a reaction from her', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Marv, any idea?');
    await finish('marv');
    await later(300);
    await finish('sui', 'I have one');
    await later(3_000);
    expect(reactions()).toMatchObject([{ characterId: 'marv', speakerName: 'Sui', text: 'I have one' }]);
  });

  it('another one joins meanwhile: she is heard, hears the answer, and takes nobody\'s turn', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    const { useDataStore } = await import('./useDataStore');
    useDataStore.setState({ characters: [...useDataStore.getState().characters, { id: 'lyra', name: 'Lyra' }] as never });
    await say('Marv, go to the bridge');
    (await store()).addParticipant('lyra');
    speak('lyra', 'hey everyone');
    await later(2_000);
    expect(asked()).toEqual(['marv']);
    await finish('marv', 'on my way');
    await later(300);
    expect(sends().slice(1)).toMatchObject([{ characterId: 'sui', voicePeers: ['Marv', 'Lyra'], order: { asked: 'after', first: 'Marv', answered: true } }]);
    expect(observed().filter((o) => o.characterId === 'sui' && o.from === 'Lyra').map((o) => o.text)).toEqual(['just joined the call.', 'hey everyone']);
    expect(observed()).toContainEqual({ characterId: 'lyra', from: 'Marv', text: 'on my way' });
    expect(reactions()).toEqual([]);
  });

  it.each(['is taken off', 'hangs up'])('one who waits %s: no turn for her, one for the rest, and the call goes on', async (how) => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    if (how === 'is taken off') (await store()).removeParticipant('sui');
    else (await import('../voice/voiceBridge')).requestRemoteEndCall('sui'); // from the turn before
    await later(1_000);
    expect(asked()).toEqual(['marv']);
    await finish('marv', 'on my way');
    await later(300);
    expect(asked()).toEqual(['marv', 'lyra']);
    expect(orderOf('lyra')).toEqual({ asked: 'after', first: 'Marv', answered: true });
    await finish('lyra', 'take me with you');
    await later(3_000);
    expect(reactions()).toMatchObject([{ characterId: 'marv', speakerName: 'Lyra', text: 'take me with you' }]);
  });

  it('her last line comes a moment after her turn has ended: it still counts as her answer', async () => {
    // Two different pipes bring the line and the end of the turn, so the order is not certain.
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    await finish('marv');
    await later(100);
    speak('marv', 'on my way');
    await later(200);
    expect(asked()).toEqual(['marv', 'sui']);
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Marv', answered: true });
    expect(reactions()).toEqual([]);
  });

  it('even later than that: the end of the turn says that she spoke', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('Marv, go to the bridge');
    await finish('marv', undefined, { replies: [{ text: 'on my way' }] });
    await later(300);
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Marv', answered: true });
  });

  it('but not what she said to the line before', async () => {
    const say = await call(['Sui', 'Marv']);
    const ends: Array<(r: TurnResult & { streamed: true }) => void> = [];
    chatSend.mockImplementation(() => new Promise((r) => ends.push(r)));
    await say('Marv, go to the bridge');
    await say('Marv, wait');
    ends[0]({ replies: [{ text: 'on my way' }], streamed: true });
    await later(100);
    ends[1]({ replies: [], streamed: true });
    await later(300);
    expect(orderOf('sui')).toEqual({ asked: 'after', first: 'Marv', answered: false });
  });
});

describe('a turn that ends while something newer of hers is under way (T885)', { timeout: 120_000 }, () => {
  const cutIn = (): void => (h.dictation as { onBargeIn: () => void }).onBargeIn();

  it('what she says about the screen after the player cut in opens no reactions', async () => {
    const say = await call(['Sui', 'Marv']);
    const finish = slowAnswers();
    await say('what shall we do?');
    await finish('marv');
    h.capture = new Proxy({ sendUserTick: async () => true }, { get: (t, k) => (k in t ? t[k as 'sendUserTick'] : () => {}) });
    (await import('./useBackseatStore')).useBackseatStore.setState({ sharingFor: 'sui' });
    await say('do you see this?');
    await finish('sui'); // the turn on the first line
    cutIn();
    speak('sui', 'a red house');
    await finish('marv');
    await later(3_000);
    expect(observed()).toContainEqual({ characterId: 'marv', from: 'Sui', text: 'a red house' });
    expect(react).not.toHaveBeenCalled();
  });

  it('a hello on the next call that the player cut in on opens no reactions', async () => {
    const say = await call(['Sui']);
    const finish = slowAnswers();
    await say('are you there?');
    const { useVoiceStore } = await import('./useVoiceStore');
    const { useDataStore } = await import('./useDataStore');
    useDataStore.setState({ characters: ['Sui', 'Marv'].map((n) => ({ id: n.toLowerCase(), name: n })) as never });
    useVoiceStore.getState().endCall();
    greet.mockImplementation((id: string) => (id === 'sui' ? new Promise(() => {}) : Promise.resolve()));
    const dial = useVoiceStore.getState().startCall('sui');
    await later(8_000);
    await dial;
    useVoiceStore.getState().addParticipant('marv');
    await finish('sui'); // the turn from the call before
    cutIn();
    speak('sui', 'hey you two');
    await later(3_000);
    expect(observed()).toContainEqual({ characterId: 'marv', from: 'Sui', text: 'hey you two' });
    expect(react).not.toHaveBeenCalled();
  });
});
