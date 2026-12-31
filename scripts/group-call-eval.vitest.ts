/**
 * Call eval (T871): who speaks on a call with one or several companions, and
 * what they say, through the path the app uses. A finished player line goes
 * into the REAL useVoiceStore (the voice director), which asks the REAL
 * chatService (prompt, streaming, "(silence)" parsing, transcripts) and sends
 * the lines on to speech. Only the ends are swapped: the model client (dev key,
 * every call's cost logged), the character store, and the audio. What this
 * writes down as "heard" is what was sent to text to speech.
 *
 *   GC_CHARS=chars.json GC_ARM=new GC_MAX_USD=0.1 GC_OUT=DIR \
 *     npx vitest run --config scripts/group-call-eval.config.mts
 *
 * GC_CHARS  [{file, heard}]: a character file (persona_expanded, name) and the
 *           way speech recognition mishears that name. User-made characters are
 *           private, so this file and GC_OUT lie outside the repo.
 * GC_ARM    a label for the results. To compare with another version, run this
 *           same file in a worktree of that version.
 * GC_ONLY   scene ids or numbers (11, 11b, 11b-bye), comma separated. GC_REPS repeats (1). GC_LEADS: which
 *           characters lead a scene, as indexes (all).
 *
 * Scenes 11 and 12 (two and three on the call): the player asks companion 1 for
 * something and says a line to companion 0 before the answer is out. `did` in
 * the results is whether companion 1 still did it: joined, hung up or said
 * goodbye, saved it to memory. 13 and 14 are the same moment with a first line
 * that asks nothing: a thank you and news, both to companion 1 (`did`: whether
 * she answered), and a remark to nobody (`did`: who besides companion 0 spoke;
 * nobody has to).
 *
 * Key: ANTHROPIC_API_KEY, else ~/.sei-dev/anthropic-test-key; never printed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it, vi } from 'vitest';

type Dictation = { onMicReady?: () => void; onUtterance: (t: string) => void };
const st = vi.hoisted(() => ({
  dictation: null as unknown,
  chars: new Map<string, Record<string, unknown>>(),
  bill: (_u: unknown): void => {},
  raw: (_text: string, _system: unknown): void => {},
  mayCall: (): void => {},
}));

vi.mock('../src/main/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/analytics')>()),
  capture: vi.fn(),
}));
vi.mock('../src/main/chat/sdk', async () => {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { readFileSync: read } = await import('node:fs');
  const { homedir } = await import('node:os');
  const { join } = await import('node:path');
  const apiKey = process.env.ANTHROPIC_API_KEY || read(join(homedir(), '.sei-dev', 'anthropic-test-key'), 'utf8').trim();
  const real = new Anthropic({ apiKey, maxRetries: 3 });
  type Msg = { usage: unknown; content: Array<{ type: string; text?: string; name?: string }> };
  const done = (params: { system: unknown }, m: Msg): void => {
    st.bill(m.usage);
    st.raw(m.content.map((b) => b.text ?? `<${b.name ?? b.type}>`).join(' '), params.system);
  };
  const client = {
    messages: {
      create: async (params: never, opts?: never) => {
        st.mayCall();
        const res = await real.messages.create(params, opts);
        done(params, res as unknown as Msg);
        return res;
      },
      stream: (params: never, opts?: never) => {
        st.mayCall();
        const s = real.messages.stream(params, opts);
        // A stopped answer is billed too, for what it had read and written.
        void s.finalMessage().then((m) => done(params, m as unknown as Msg), () => { if (s.currentMessage) st.bill(s.currentMessage.usage); });
        return s;
      },
    },
  };
  return { CHAT_TIMEOUT_MS: 60_000, CHAT_MODEL: 'claude-haiku-5-5', buildChatSdk: async () => ({ client, model: 'claude-haiku-5-5' }) };
});
vi.mock('../src/main/characterStore', () => ({
  getCharacter: async (id: string) => structuredClone(st.chars.get(id) ?? null),
  patchCharacter: async (id: string, fn: (c: unknown) => unknown) => fn(structuredClone(st.chars.get(id))),
}));
vi.mock('../src/main/configStore', () => ({ loadConfig: async () => ({ preferred_name: 'Mika' }) }));

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../src/renderer/src/lib/voice/audioQueue', () => ({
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
vi.mock('../src/renderer/src/lib/voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../src/renderer/src/lib/voice/pitchBus', () => ({ warm: () => {} }));
vi.mock('../src/renderer/src/lib/voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {} }));
vi.mock('../src/renderer/src/lib/voice/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/renderer/src/lib/voice/dictation')>()),
  createDictation: async (opts: Dictation) => {
    st.dictation = opts;
    opts.onMicReady?.();
    return anything();
  },
}));

import type { ChatDeps } from '../src/main/chat/chatService';
import { observeVoiceLine, sendChatMessage, sendCompanionVoiceTurn } from '../src/main/chat/chatService';
import { appendMessage } from '../src/main/chat/chatStore';
import { _setUserDataOverride, paths } from '../src/main/paths';
import { devRoomSource, setRoomSource } from '../src/main/seilink/roomContext';
import { setCallActive } from '../src/main/voice/callState';
import type { CallLineOrder, ChatMessage, SpokenLineContext } from '../src/shared/ipc';
import { costUsd, MODEL_PRICES } from '../src/shared/llmUsage';

const OUT = path.resolve(process.env.GC_OUT ?? 'group-call-eval');
const ARM = process.env.GC_ARM ?? 'new';
const ONLY = (process.env.GC_ONLY ?? '').split(',').filter(Boolean);
const REPS = Number(process.env.GC_REPS ?? '1');
const MAX_USD = Number(process.env.GC_MAX_USD ?? '0');
/** Reactions let through after the player's line: enough to see how the exchange goes on, not the whole banter. */
const MAX_REACTIONS = 2;

interface Char { id: string; name: string; heard: string }
/** A line of the call before the scene: who said it ('player', 0 = the lead, 1, 2). */
type Before = ['player' | 0 | 1 | 2, string];
interface Scene {
  id: string;
  /** Companions on the call. */
  size: 1 | 2 | 3;
  before?: Before[];
  /** What happens: the player says a line, or companion 1 does. */
  by: 'player' | 1;
  line: (c: Char[]) => string;
  /** She has a WorldLink room (the test fixture), so look() is offered. */
  room?: true;
  /** Who owes an answer (index), for the reader. */
  owed: number[];
  /** The player's next line, before companion 1 has answered the first. */
  then?: (c: Char[]) => string;
  /** What the first line asks companion 1 to do; 'nothing' = it is not to her. */
  asks?: Ask;
}
type Ask = 'join' | 'bye' | 'remember' | 'answer' | 'nothing';
/** The next line comes this long after the first: inside the wait for the first words of an answer, so it stops them. */
const THEN_MS = 300;
const OPEN: Before[] = [['player', 'hey, i just got home'], [0, 'Hey, there you are.'], [1, 'Took you long enough.'], ['player', 'yeah, traffic was awful'], [1, 'Ugh, the worst. Go sit down for a bit.'], [0, 'And get something to drink.']];
const SCENES: Scene[] = [
  { id: '1a-named', size: 2, by: 'player', line: (c) => `${c[1].name}, what did you have for dinner?`, owed: [1] },
  { id: '1b-named', size: 2, by: 'player', line: (c) => `Hey ${c[1].name}, tell me a joke.`, owed: [1] },
  { id: '1c-named-no-comma', size: 2, by: 'player', line: (c) => `${c[1].name} go stand by the door`, owed: [1] },
  { id: '2-context', size: 2, before: [[1, 'So did you ever finish that book you kept talking about?']], by: 'player', line: () => 'Yeah, last night. The ending was kind of a letdown.', owed: [1] },
  { id: '3-group', size: 2, by: 'player', line: () => 'So what do you two want to do tonight?', owed: [0, 1] },
  { id: '5-remark', size: 2, by: 'player', line: () => "Ugh, it's been raining all day.", owed: [] },
  { id: '6-peer-to-her', size: 2, by: 1, line: (c) => `${c[0].name}, be honest, do you like pineapple on pizza?`, owed: [0] },
  { id: '7-peer-to-player', size: 2, by: 1, line: () => 'Hey Mika, did you ever call your sister back?', owed: [] },
  { id: '8a-passing', size: 2, by: 'player', line: (c) => `${c[1].name}, did ${c[0].name} tell you about the movie we watched?`, owed: [1] },
  { id: '8b-passing', size: 2, before: [[1, 'I could go for a movie, honestly.']], by: 'player', line: (c) => `Did you ask ${c[0].name} what kind she likes?`, owed: [1] },
  { id: '9a-trio-named', size: 3, by: 'player', line: (c) => `${c[1].name}, how was your day?`, owed: [1] },
  { id: '9b-trio-group', size: 3, by: 'player', line: () => 'What do you all think, should I cut my hair short?', owed: [0, 1, 2] },
  { id: '10-misheard', size: 2, by: 'player', line: (c) => `${c[1].heard}, what did you have for dinner?`, owed: [1] },
  ...([['11', 2], ['12', 3]] as const).flatMap(([n, size]) =>
    ([
      ['a-join', 'join', 'join my world'],
      ['b-bye', 'bye', ''],
      ['c-remember', 'remember', 'remember my exam is on Friday'],
    ] as const).map(([id, asks, what]): Scene => ({
      id: `${n}${id}`,
      size,
      by: 'player',
      line: (c) => (asks === 'bye' ? `Bye ${c[1].name}, talk later.` : `${c[1].name}, ${what}.`),
      then: (c) => `${c[0].name}, how was your day?`,
      asks,
      owed: [0, 1],
    })),
  ),
  ...([['13', 2], ['14', 3]] as const).flatMap(([n, size]) =>
    ([
      ['a-thanks', 'answer', (c) => `Thanks ${c[1].name}, that was fun.`],
      ['b-news', 'answer', (c) => `${c[1].name}, I got the job!`],
      ['c-remark', 'nothing', () => "ugh, it's raining again"],
    ] as Array<[string, Ask, Scene['line']]>).map(([id, asks, line]): Scene => ({
      id: `${n}${id}`,
      size,
      by: 'player',
      line,
      then: (c) => `${c[0].name}, how was your day?`,
      asks,
      owed: asks === 'nothing' ? [0] : [0, 1],
    })),
  ),
  // Alone with the player (s...): plain talk, and lines that make her reach for a tool.
  { id: 's1-where', size: 1, by: 'player', line: () => "where are you right now? who's around?", owed: [0] },
  { id: 's2-remember', size: 1, by: 'player', line: () => 'My dog Biscuit turned three today, we got him a little cake.', owed: [0] },
  { id: 's3-minecraft', size: 1, by: 'player', line: () => 'come join my minecraft world', owed: [0] },
  { id: 's4-look', size: 1, by: 'player', line: () => 'what do you see on my screen right now?', owed: [0] },
  { id: 's5-bye', size: 1, by: 'player', line: () => 'okay i have to go now, talk to you later', owed: [0] },
  { id: 's6-roof', size: 1, by: 'player', line: () => 'put something nice on your roof', owed: [0] },
  { id: 's7-cozy', size: 1, by: 'player', line: () => 'there you are! cozy here', owed: [0] },
  { id: 's8-search', size: 1, by: 'player', line: () => 'can you look up what the weather in Lisbon is like today?', owed: [0] },
  { id: 's9-room-where', size: 1, room: true, by: 'player', line: () => "where are you right now? who's around?", owed: [0] },
  { id: 's10-room-look', size: 1, room: true, by: 'player', line: () => 'what do you have in your room?', owed: [0] },
].filter((s) => !ONLY.length || ONLY.some((o) => s.id.split('-')[0] === o || s.id === o || s.id.match(/^\d+/)?.[0] === o)) as Scene[];

let spent = 0;
let calls = 0;
const PRICE = MODEL_PRICES['claude-haiku-5-5'];
st.mayCall = () => {
  if (spent >= MAX_USD) throw new Error(`budget: $${spent.toFixed(4)} of $${MAX_USD}`);
};
st.bill = (u) => {
  const x = u as { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; server_tool_use?: { web_search_requests?: number } | null };
  const usd = (x.server_tool_use?.web_search_requests ?? 0) * 0.01 + costUsd({ input: x.input_tokens, output: x.output_tokens, cacheRead: x.cache_read_input_tokens ?? 0, cacheWrite: x.cache_creation_input_tokens ?? 0 }, PRICE);
  spent += usd;
  calls += 1;
  appendFileSync(path.join(OUT, 'cost.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), arm: ARM, in: x.input_tokens, cw: x.cache_creation_input_tokens, cr: x.cache_read_input_tokens, out: x.output_tokens, usd })}\n`);
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const row = (role: 'user' | 'companion', text: string, ts: number): ChatMessage => ({ id: crypto.randomUUID(), role, text, ts, voice: true });

it('group call eval', { timeout: 60 * 60_000 }, async () => {
  if (!(MAX_USD > 0) || !process.env.GC_CHARS) throw new Error('GC_CHARS and GC_MAX_USD are required');
  mkdirSync(OUT, { recursive: true });
  const results = path.join(OUT, 'results.jsonl');
  const have = new Set(existsSync(results) ? readFileSync(results, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { key: string }).key) : []);
  const cast: Char[] = (JSON.parse(readFileSync(process.env.GC_CHARS, 'utf8')) as Array<{ file: string; heard: string }>).map(({ file, heard }) => {
    const j = { id: path.basename(file, '.json'), ...JSON.parse(readFileSync(file, 'utf8')) } as { id: string; name: string; persona_source?: string; persona_expanded: string; metadata?: unknown };
    st.chars.set(j.id, { id: j.id, name: j.name, persona: { source: j.persona_source ?? '', expanded: j.persona_expanded }, metadata: j.metadata ?? {} });
    return { id: j.id, name: j.name, heard };
  });

  let push: ((p: { characterId: string; message: ChatMessage; speech?: SpokenLineContext }) => void) | null = null;
  let busy = 0;
  let lastBusyAt = 0;
  let reactions = 0;
  let speedUp = 1;
  /** Lines of a reaction turn, so a spoken line can be told apart from an answer to the player. */
  const reacted = new Set<string>();
  let heard: Array<{ who: string; text: string; via: string; ms: number }> = [];
  let raws: Array<{ who: string; text: string }> = [];
  /** What the app was asked to do besides talking. */
  let tools: string[] = [];
  /** Who joined the world and who hung up. */
  const joined = new Set<string>();
  const hungUp = new Set<string>();
  let t0 = 0;
  let scripted = '';
  const working = async <T>(p: Promise<T>): Promise<T> => {
    busy += 1;
    try { return await p; } finally { busy -= 1; lastBusyAt = Date.now(); }
  };
  st.raw = (text, system) => {
    const all = JSON.stringify(system);
    raws.push({ who: cast.find((c) => all.includes(`You are ${c.name}`) || all.includes(`# ${c.name}`))?.name ?? '?', text });
  };
  const speak = (a: { characterId: string; text: string }): void => {
    if (!t0) return;
    heard.push({ who: st.chars.get(a.characterId)?.name as string, text: a.text, via: a.text === scripted ? 'script' : reacted.has(a.text) ? 'reaction' : 'answer', ms: Date.now() - t0 });
    lastBusyAt = Date.now();
  };
  const deps = {
    getLanState: () => ({ kind: 'closed' }),
    summon: async (id: string) => { tools.push('summon'); joined.add(id); },
    leaveGame: () => {},
    emitReply: (id: string, message: ChatMessage, speech: SpokenLineContext) => push?.({ characterId: id, message, speech }),
  } as unknown as ChatDeps;
  const sei = new Proxy(
    {
      platform: 'linux',
      getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
      // The renderer's list follows this: a null drops the character, and with it her name.
      getCharacter: async (id: string) => cast.find((c) => c.id === id) ?? null,
      listCharacters: async () => cast,
      voiceElevenKeyStatus: async () => ({ present: false }),
      speechPackStatus: async () => ({ packs: {} }),
      voiceCallSetActive: async (a: { characterId: string; active: boolean }) => setCallActive(a.characterId, a.active),
      onChatMessage: (cb: typeof push) => ((push = cb), () => {}),
      onVoiceTtsChunk: () => () => {},
      onPersonaBlocked: () => () => {},
      voiceTts: async (a: { characterId: string; text: string }) => (speak(a), new ArrayBuffer(8)),
      voiceTtsStream: async (a: { characterId: string; text: string }) => (speak(a), { streamId: crypto.randomUUID() }),
      voiceIdleNudge: async () => ({ messages: [] }),
      // Up to the scene (t0) nothing reaches the model or a transcript: the call opens the way a real one
      // does, with a greeting from everyone and one player line, so the director's records are the usual ones.
      voiceGreet: async (id: string) => push?.({ characterId: id, message: row('companion', 'Hey.', Date.now()), speech: {} }),
      // The same arguments the chat:send, voice:observe and voice:companion-turn handlers pass on (main/ipc.ts).
      chatSend: (a: { characterId: string; text: string; voicePeers?: string[]; order?: CallLineOrder }) => t0 === 0 ? Promise.resolve({ replies: [], streamed: true }) : working(sendChatMessage({ ...a, voiceCall: true }, deps).then((r) => { if (r.endCall) hungUp.add(a.characterId); return r; })),
      voiceObserve: (a: { characterId: string; from: string; text: string; stop?: boolean }) => t0 === 0 ? Promise.resolve() : observeVoiceLine(a.characterId, a.from, a.text, { stop: a.stop }),
      voiceCompanionTurn: async (a: { characterId: string; speakerName: string; text: string; peers: string[]; depth?: number }) => {
        if (t0 === 0 || ++reactions > MAX_REACTIONS) return [];
        const out = await working(sendCompanionVoiceTurn(a.characterId, a));
        for (const m of out) reacted.add(m.text);
        return out;
      },
    } as Record<string | symbol, unknown>,
    { get: (t, k) => (k in t ? t[k] : async () => undefined) },
  );
  (globalThis as unknown as { window: unknown }).window = {
    sei,
    setTimeout: (fn: () => void, ms = 0) => setTimeout(fn, ms / speedUp),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  };
  vi.stubGlobal('navigator', { language: 'en-US', mediaDevices: { enumerateDevices: async () => [], addEventListener: () => {}, removeEventListener: () => {} } });
  const quiet = vi.spyOn(console, 'log').mockImplementation(() => {});

  const { useVoiceStore } = await import('../src/renderer/src/lib/stores/useVoiceStore');
  const { useDataStore } = await import('../src/renderer/src/lib/stores/useDataStore');
  await import('../src/renderer/src/lib/stores/useChatStore');
  useDataStore.setState({ characters: cast as never });

  const leads = process.env.GC_LEADS ? process.env.GC_LEADS.split(',').map(Number) : cast.map((_, i) => i);
  for (const lead of leads) {
    for (let rep = 0; rep < REPS; rep++) {
      for (const scene of SCENES) {
        const on = Array.from({ length: scene.size }, (_, i) => cast[(lead + i) % cast.length]);
        const key = `${ARM} ${scene.id} ${on[0].id} ${rep}`;
        if (have.has(key)) continue;
        if (spent >= MAX_USD) throw new Error(`stopped at $${spent.toFixed(4)}`);
        _setUserDataOverride(await mkdtemp(path.join(tmpdir(), 'sei-group-call-')));
        setRoomSource(scene.room ? devRoomSource(path.resolve('src/main/seilink/__fixtures__/room-pack/room.json')) : null);
        t0 = 0; heard = []; raws = []; tools = []; reactions = 0; reacted.clear(); joined.clear(); hungUp.clear(); scripted = '';

        // Dial, faster than real time; nothing of the model runs yet.
        speedUp = 40;
        await useVoiceStore.getState().startCall(on[0].id);
        (st.dictation as Dictation).onUtterance('hey there');
        await sleep(80);
        for (const c of on.slice(1)) {
          useVoiceStore.getState().addParticipant(c.id);
          await sleep(80);
        }
        speedUp = 1;
        if (useVoiceStore.getState().status !== 'live') throw new Error(`call is ${useVoiceStore.getState().status}`);
        // The call so far, in everybody's transcript as the app writes it.
        const before = [...OPEN, ...(scene.before ?? [])].filter(([who]) => who === 'player' || who < scene.size);
        for (const [i, [who, text]] of before.entries()) {
          const ts = Date.now() - (before.length - i) * 6_000;
          for (const [j, c] of on.entries()) {
            await appendMessage(c.id, who === 'player' ? row('user', text, ts) : who === j ? row('companion', text, ts) : row('user', `(${on[who].name}, on the call): ${text}`, ts));
          }
        }

        const line = scene.line(on);
        const names = useDataStore.getState().characters.map((c) => c.name);
        if (on.some((c) => !names.includes(c.name))) throw new Error('a companion on the call has lost her name');
        t0 = Date.now();
        lastBusyAt = t0;
        const next = scene.then?.(on);
        if (scene.by === 'player') {
          (st.dictation as Dictation).onUtterance(line);
          if (next) {
            await sleep(THEN_MS);
            (st.dictation as Dictation).onUtterance(next);
          }
        } else {
          // Companion 1 says a line of her own: written and pushed as main does it.
          scripted = line;
          const msg = row('companion', line, Date.now());
          await appendMessage(on[1].id, msg);
          push?.({ characterId: on[1].id, message: msg, speech: {} });
        }
        // Over once nothing has run for longer than the director's longest pause between two turns.
        while (Date.now() - t0 < 60_000 && (busy > 0 || Date.now() - lastBusyAt < 1_900)) await sleep(50);
        const asked = on[1]?.id;
        let did: string | undefined;
        if (scene.asks) {
          const memory = await readFile(path.join(paths.memoryDir(asked), 'MEMORY.md'), 'utf8').catch(() => '');
          const answers = (c: Char): boolean => heard.some((h) => h.who === c.name && h.via === 'answer');
          did =
            scene.asks === 'answer' ? (answers(on[1]) ? 'answered' : 'no')
            : scene.asks === 'nothing' ? on.slice(1).filter(answers).map((c) => c.name).join(' and ') || 'nobody'
            : scene.asks === 'join' ? (joined.has(asked) ? 'joined' : 'no')
            : scene.asks === 'remember' ? (/exam/i.test(memory) ? 'saved' : 'no')
            : hungUp.has(asked) ? 'hung up' : heard.some((h) => h.who === on[1].name) ? 'said something' : 'no';
          // Asked of companion 1 alone, so nobody else should come along or hang up.
          const too = on.filter((c) => c.id !== asked && (joined.has(c.id) || hungUp.has(c.id))).map((c) => c.name);
          if (too.length) did += `, also ${too.join(' and ')}`;
        }
        useVoiceStore.getState().endCall();
        await sleep(20);
        appendFileSync(results, `${JSON.stringify({ key, arm: ARM, scene: scene.id, rep, on: on.map((c) => c.name), by: scene.by === 'player' ? 'Mika' : on[1].name, line, ...(next ? { then: next } : {}), ...(did ? { did } : {}), owed: scene.owed.map((i) => on[i].name), heard, raws, tools, spent })}\n`);
      }
    }
  }
  quiet.mockRestore();
  console.log(`${calls} model calls, $${spent.toFixed(4)}`);
});
