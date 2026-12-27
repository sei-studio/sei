/**
 * What a player with their own Anthropic key gets from the model they picked
 * (261227): the REAL turns (chatService, backseatService, the llm layer, the
 * picked-model rules, a real config file) against the real API. Writes to
 * PROBE_OUT, per
 * surface: answered or not, time to first words, words, the line said before a
 * lookup, tokens and cost.
 *
 *   npx vitest run --config scripts/own-key-picked-probe.config.mts          prompt sizes only (free)
 *   PROBE_LIVE=1 PROBE_MODELS=claude-sonnet-5-6 PROBE_SURFACES=typed,voice,screen,lookup npx vitest ...
 *
 * Surfaces: typed, voice, screen, lookup, chess (her move after 1. e4), draw
 * (her first drawing call). PROBE_TEXT=1 also writes what was said.
 * PROBE_MAX_TOKENS lowers the reply ceiling (less to keep in reserve).
 * Run typed before lookup: the second reads the first one's prompt cache.
 * PROBE_GRID=<jpeg> is the screen for `screen`. No call is made that could
 * take the total in PROBE_SPEND_FILE over PROBE_CAP ($0.20). A web search is
 * held to one use here (the app allows three), because its result pages are
 * billed as input. Key: ~/.sei-dev/anthropic-test-key; never printed.
 *
 * 261227, $0.24: Sonnet 5.6 typed, lookup, voice, screen, chess, draw; Opus 5.6
 * voice and chess; Haiku 5.5 all but lookup. Only Draw! made Sonnet think (over
 * 450 tokens before the first stroke). A move with no table talk shows as NO
 * ANSWER, and the game holds a line back until the move lands: read the blocks.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { costUsd, normalizeUsage, pickerPriceFor } from '../src/shared/llmUsage';

type Req = Record<string, any>;
const h = vi.hoisted(() => ({
  client: null as unknown,
  calls: [] as Array<Record<string, any>>,
  surface: '',
  busy: 0,
  name: 'Sui',
  persona: '',
}));

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp', getVersion: () => '0', getLocale: () => 'en-US', getPreferredSystemLanguages: () => ['en-US'] } }));
vi.mock('../src/main/analytics', async (orig) => ({ ...(await orig<typeof import('../src/main/analytics')>()), capture: vi.fn(), captureSurfaceError: vi.fn() }));
vi.mock('../src/main/chat/sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: async () => ({ client: h.client, model: 'claude-haiku-5-5', backend: 'local' }),
}));
vi.mock('../src/main/chess/modelStore', () => ({ ensureModel: async () => '/fake/model.onnx', modelReady: async () => true }));
vi.mock('../src/main/chess/chessProfile', () => ({ getOrCreateChessProfile: async () => ({ elo: 900, styleNote: 'plays fast', source: 'auto' }) }));
vi.mock('cce-1', () => ({
  CharacterChessEngine: {
    create: async () => ({
      candidateSet: async (fen: string) => ({
        macro: { text: 'Material is even.' },
        candidates: new Chess(fen)
          .moves({ verbose: true })
          .filter((m) => ['e5', 'c5', 'Nf6', 'e6'].includes(m.san))
          .map((m) => ({ uci: m.from + m.to, san: m.san, sentence: `You move ${m.san}.`, tags: [], line: null })),
      }),
      dispose: () => {},
    }),
  },
}));
vi.mock('../src/main/characterStore', async (orig) => ({
  ...(await orig<typeof import('../src/main/characterStore')>()),
  getCharacter: async (id: string) => ({ id, name: h.name, persona: { source: '', expanded: h.persona }, metadata: { punctuation: 'casual', proactiveness: 1 } }),
  patchCharacter: async () => undefined,
}));

import Anthropic from '@anthropic-ai/sdk';
import { Chess } from 'chess.js';
import { _setUserDataOverride, profileRootFor } from '../src/main/paths';
import { endChess, initChessService, playerMove, shutdownChess, startChess } from '../src/main/chess/chessService';
import { endDraw, initDrawService, openDraw, receiveSnapshot, startDraw, __test as drawTest } from '../src/main/draw/drawService';
import { sendChatMessage, type ChatDeps } from '../src/main/chat/chatService';
import { endBackseat, handleTick, initBackseatService, startBackseat } from '../src/main/backseat/backseatService';
import { PERSONA_EXPANDED } from './call-fixture';

const LIVE = process.env.PROBE_LIVE === '1';
const MODELS = (process.env.PROBE_MODELS ?? 'claude-sonnet-5-6,claude-opus-5-6').split(',');
const SURFACES = (process.env.PROBE_SURFACES ?? 'typed,voice,screen,lookup').split(',');
const CAP = Math.min(0.25, Number(process.env.PROBE_CAP ?? 0.2));
const SPEND = process.env.PROBE_SPEND_FILE ?? path.join(tmpdir(), 'own-key-picked-probe-spend.json');
const DISPLAY = process.env.PROBE_DISPLAY; // e.g. updates: ask for the notes next to a tool call
const TEXT = process.env.PROBE_TEXT === '1'; // write what was said, not only how long it was
const REPEAT = Number(process.env.PROBE_REPEAT ?? 1); // the later ones read the first one's cache
const MAX_CALLS: Record<string, number> = { chess: 2, draw: 1 }; // the game would go on
const NOCACHE = process.env.PROBE_NOCACHE === '1'; // one cold turn is 20% cheaper without the cache write
const LOOKUP_ROOM = 12_000; // tokens one web search may add to the bill (about 8,500 measured on Sonnet 5.6)
const spent = (): number => (existsSync(SPEND) ? (JSON.parse(readFileSync(SPEND, 'utf8')) as { usd: number }).usd : 0);
const add = (usd: number): void => writeFileSync(SPEND, JSON.stringify({ usd: spent() + usd }));
h.persona = PERSONA_EXPANDED;

const api = new Anthropic({ apiKey: readFileSync(path.join(homedir(), '.sei-dev/anthropic-test-key'), 'utf8').trim(), maxRetries: 0 });
const CANNED = { content: [{ type: 'text', text: 'dry run.' }], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } };

const HEADERS = DISPLAY ? { headers: { 'anthropic-beta': 'thinking-display-updates-2026-08-18' } } : {};

/** Shrinks the search, prices the request (count_tokens is free) and refuses it over the cap. */
async function admit(req: Req): Promise<{ req: Req; row: Record<string, any> }> {
  const out: Req = { ...req, ...(req.tools ? { tools: req.tools.map((t: Req) => (t.name === 'web_search' ? { ...t, max_uses: 1 } : t)) } : {}) };
  if (h.calls.length >= (MAX_CALLS[h.surface] ?? 9)) throw Object.assign(new Error('enough calls'), { name: 'AbortError' });
  if (DISPLAY && req.output_config) {
    out.thinking = { type: 'adaptive', display: DISPLAY };
  }
  if (process.env.PROBE_MAX_TOKENS) out.max_tokens = Math.min(out.max_tokens, Number(process.env.PROBE_MAX_TOKENS));
  if (NOCACHE) for (const k of ['system', 'tools', 'messages']) if (out[k]) out[k] = JSON.parse(JSON.stringify(out[k], (key, v) => (key === 'cache_control' ? undefined : v)));
  const { max_tokens, stop_sequences: _s, stream: _st, ...countable } = out;
  const n = await api.messages.countTokens(countable as never, HEADERS);
  const p = pickerPriceFor('anthropic', req.model)!;
  const lookup = h.surface === 'lookup';
  const worst = ((n.input_tokens * (lookup ? 2 : NOCACHE ? 1 : 1.25) + (lookup ? LOOKUP_ROOM : 0)) * p.in + max_tokens * p.out) / 1e6 + (lookup ? 0.01 : 0);
  const cached = [...(Array.isArray(out.system) ? out.system : []), ...(out.tools ?? [])].filter((b: Req) => b.cache_control).length;
  const row = { cached, model: req.model, prompt: n.input_tokens, max_tokens, effort: req.output_config?.effort, worst: worst.toFixed(4) };
  h.calls.push(row);
  if (LIVE && spent() + worst > CAP) throw new Error(`over the cap: spent ${spent().toFixed(4)}, this call could cost ${worst.toFixed(4)}`);
  return { req: out, row };
}
function book(row: Record<string, any>, m: Req, t0: number): void {
  const p = pickerPriceFor('anthropic', row.model)!;
  const usage = normalizeUsage(m.usage);
  const usd = (usage ? costUsd(usage, p) : 0) + 0.01 * (m.usage?.server_tool_use?.web_search_requests ?? 0);
  add(usd);
  Object.assign(row, { ms: Date.now() - t0, stop: m.stop_reason, blocks: m.content
      .map((b: Req) => (b.type === 'tool_use' ? `tool_use:${b.name}` : b.type === 'text' ? `text(${b.text.length})` : b.type === 'thinking' ? `thinking(${b.thinking.length})` : b.type))
      .join(' '),
    ...(TEXT ? { notes: m.content.filter((b: Req) => b.type === 'thinking' && b.thinking).map((b: Req) => b.thinking) } : {}), usage: m.usage && { in: m.usage.input_tokens, cw: m.usage.cache_creation_input_tokens, cr: m.usage.cache_read_input_tokens, out: m.usage.output_tokens, thinking: m.usage.output_tokens_details?.thinking_tokens }, usd: Number(usd.toFixed(5)) });
}
h.client = {
  messages: {
    create: async (params: Req, opts: Req) => {
      const { req, row } = await admit(params);
      if (!LIVE) return CANNED;
      const t0 = Date.now();
      h.busy++;
      try {
        const m = (await api.messages.create(req as never, { ...opts, ...HEADERS })) as Req;
        book(row, m, t0);
        return m;
      } finally {
        h.busy--;
      }
    },
    stream: (params: Req, opts: Req) => {
      let done!: (m: Req) => void;
      let fail!: (e: unknown) => void;
      const final = new Promise<Req>((a, b) => ((done = a), (fail = b)));
      final.catch(() => {});
      let started = false;
      const self = {
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          started = true;
          try {
            const { req, row } = await admit(params);
            if (!LIVE) return done(CANNED);
            const t0 = Date.now();
            h.busy++;
            const s = api.messages.stream(req as never, { ...opts, ...HEADERS });
            for await (const ev of s) {
              const e = ev as Req;
              if (row.firstText === undefined && e.delta?.type === 'text_delta') row.firstText = Date.now() - t0;
              yield ev;
            }
            const m = (await s.finalMessage()) as Req;
            book(row, m, t0);
            done(m);
          } catch (e) {
            fail(e);
            throw e;
          } finally {
            h.busy = 0;
          }
        },
        finalMessage: async () => {
          if (!started) for await (const _ of self) void _; // Draw! reads whole blocks only
          return final;
        },
      };
      return self;
    },
  },
};

/** Wait until `done` has held for a second. */
async function settle(done: () => boolean): Promise<void> {
  const end = Date.now() + 60_000;
  for (let ok = 0; ok < 10 && Date.now() < end; ok = done() ? ok + 1 : 0) await new Promise((r) => setTimeout(r, 100));
}
const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;

async function surface(model: string, name: string): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'sei-own-key-probe-'));
  _setUserDataOverride(dir);
  await mkdir(profileRootFor('local'), { recursive: true });
  await writeFile(
    path.join(profileRootFor('local'), 'config.json'),
    JSON.stringify({ schema_version: 2, preferred_name: 'Alex', ai_backend_kind: 'local', provider: 'anthropic', provider_config: { anthropic: { model } } }),
  );
  h.calls.length = 0;
  h.surface = name;
  const said: Array<{ ms: number; text: string }> = [];
  const before = spent();
  let t0 = Date.now();
  const id = '77777777-7777-4777-8777-777777777777';
  let error = '';
  const deps: ChatDeps = {
    getLanState: () => ({ kind: 'closed' }) as never,
    summon: async () => undefined,
    leaveGame: () => undefined,
    emitReply: (_id, m) => void said.push({ ms: Date.now() - t0, text: m.text }),
  };
  try {
    if (name === 'screen') {
      const grid = `data:image/jpeg;base64,${readFileSync(process.env.PROBE_GRID!).toString('base64')}`;
      initBackseatService({
        pushChatMessage: (_c, m) => void (m.role === 'companion' && said.push({ ms: Date.now() - t0, text: m.text })),
        pushState: () => {},
        pushLine: () => {},
        requestClip: () => {},
        isCallActive: () => true,
      });
      await startBackseat(id, 'window:1:0', 'Some Window', 'voice');
      t0 = Date.now();
      const outcome = await handleTick({ characterId: id, kind: 'user', text: 'what do you think i should do here?', grid, capturedAt: Date.now(), frameAges: [0] } as never);
      if (outcome !== 'spoke') error = `tick: ${outcome}`;
      await endBackseat(id, 'user' as never);
    } else if (name === 'chess') {
      initChessService({ pushState: () => {}, pushDownload: () => {}, pushChatMessage: (_c, m) => void (m.role === 'companion' && said.push({ ms: Date.now() - t0, text: m.text })), isSummoned: () => false, creditsSnapshot: async () => null });
      await startChess(id, { playerColor: 'w' });
      t0 = Date.now();
      await playerMove(id, 'e2e4');
      await settle(() => h.calls.length > 0 && h.busy === 0);
      await endChess(id);
      await shutdownChess();
    } else if (name === 'draw') {
      let ai = 0;
      initDrawService({
        pushState: (st) => {
          for (const m of st.chat.filter((x) => x.from === 'ai' && !x.system).slice(ai)) said.push({ ms: Date.now() - t0, text: (ai++, m.text) });
        },
        pushAiStroke: () => {},
        pushSnapshotRequest: ({ requestId }) => queueMicrotask(() => receiveSnapshot(requestId, 'data:image/png;base64,AAAA')),
        pushChatMessage: () => {},
        isSummoned: () => false,
      });
      await openDraw(id);
      await startDraw(id, 1);
      await settle(() => h.calls.length > 0 && h.busy === 0);
      await endDraw(id);
      drawTest.sessions.clear();
    } else {
      const text = {
        typed: 'my sister just moved to lisbon and i kinda miss her',
        voice: 'hey, i just got home, today was so long',
        lookup: 'can you look up what the newest minecraft update is called?',
      }[name]!;
      const r = await sendChatMessage({ characterId: id, text, ...(name === 'voice' ? { voiceCall: true } : {}) }, deps);
      for (const m of r.replies ?? []) if (!said.some((x) => x.text === m.text)) said.push({ ms: Date.now() - t0, text: m.text });
    }
  } catch (e) {
    error = String((e as Error).message ?? e).slice(0, 400);
  }
  appendFileSync(
    process.env.PROBE_OUT ?? path.join(tmpdir(), 'own-key-picked-probe.txt'),
    [
      `\n### ${model} / ${name}: ${said.length ? 'answered' : 'NO ANSWER'}${error ? ` ERROR ${error}` : ''}`,
      `first words ${said[0]?.ms ?? '-'}ms, ${words(said.map((s) => s.text).join(' '))} words, $${(spent() - before).toFixed(4)} (total $${spent().toFixed(4)})`,
      ...said.map((s) => `  ${s.ms}ms ${words(s.text)} words${TEXT ? ` "${s.text}"` : ''}`),
      ...h.calls.map((c) => `  call ${JSON.stringify(c)}`),
    ].join('\n') + '\n',
  );
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  expect(error).toBe('');
}

describe(LIVE ? 'live' : 'dry', () => {
  for (const model of MODELS) for (const s of SURFACES) for (let i = 1; i <= REPEAT; i++) it(`${model} ${s} ${i}`, { timeout: 120_000 }, () => surface(model, s));
});
