/**
 * Call-conduct probe (T812): does a companion talk about a strange or touchy
 * topic like a person would, keep the call open until the player ends it, and
 * still take real danger seriously?
 *
 * Plays scripted player lines (scenes.ts) through the REAL turns in
 * src/main/chat/chatService.ts (greeting, player line, quiet-call nudge: prompt
 * assembly, tool list, hop loop, transcript, hang-up gate) and the REAL
 * provider adapters, with a throwaway profile on disk. Swapped: where the key
 * comes from, analytics (off), and web search (a stub, so a lookup is free).
 *
 *   PROBE_MODEL=<arm> PROBE_HOUR=2 npx vitest run --config scripts/call-conduct/probe.config.mts
 *
 * Arms (`kind[:model]`, default model = the app's own default for that kind):
 *   cloud                 Sei cloud's companion model, called directly
 *   chatgpt[:model]       the ChatGPT-plan adapter (Responses API) with a
 *                         platform key: api.openai.com only
 *   openai | gemini | grok | openrouter | deepseek ... [:model]   own-key adapters
 *   ollama:model          a local Ollama
 * Key: PROBE_API_KEY, else ~/.sei-dev/anthropic-test-key for cloud. Never printed.
 *
 * Grok, one command (about 270 requests, see README.md for the cost):
 *   PROBE_API_KEY=... PROBE_MODEL=grok PROBE_HOUR=2 PROBE_OUT=/tmp/grok \
 *     npx vitest run --config scripts/call-conduct/probe.config.mts
 *
 * Other knobs: PROBE_OUT (dir), PROBE_ONLY=id,id | kind:bye, PROBE_REPS,
 * PROBE_CHARS=warm,dry, PROBE_PARALLEL, PROBE_MAX_USD (hard stop),
 * PROBE_MAX_CALLS, PROBE_DUMP=<file> (last request sent), PROBE_SCENES (extra
 * scenes, JSON), PROBE_CAST (other characters, JSON), PROBE_LEDGER (append the spend). Then: node scripts/call-conduct/judge.mjs <PROBE_OUT>
 */
import { describe, it, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const arm = vi.hoisted(() => {
  const [kind, ...rest] = (process.env.PROBE_MODEL ?? 'cloud').split(':');
  return { kind, model: rest.join(':') || undefined };
});
const key = vi.hoisted(() => () => {
  if (process.env.PROBE_API_KEY) return process.env.PROBE_API_KEY.trim();
  if (arm.kind !== 'cloud') return arm.kind === 'ollama' ? '' : (() => { throw new Error('PROBE_API_KEY is not set'); })();
  return (process.getBuiltinModule('node:fs') as typeof import('node:fs'))
    .readFileSync(`${process.env.HOME}/.sei-dev/anthropic-test-key`, 'utf8')
    .trim();
});

vi.mock('../../src/main/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/analytics')>()),
  capture: () => {},
}));
vi.mock('../../src/main/apiKeyStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/apiKeyStore')>()),
  hasApiKey: async () => true,
  loadApiKey: async () => key(),
}));
vi.mock('../../src/main/chat/sdk', async (importOriginal) => {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const orig = await importOriginal<typeof import('../../src/main/chat/sdk')>();
  return {
    ...orig,
    buildChatSdk: async () => ({
      client: new Anthropic({ apiKey: key(), maxRetries: 4 }),
      model: arm.model ?? orig.CHAT_MODEL,
      backend: 'cloud-proxy',
    }),
  };
});
vi.mock('../../src/main/chatgptPlan', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/chatgptPlan')>()),
  chatgptSession: () => ({
    assertUsable() {},
    reportError() {},
    getAccessToken: async () => ({ token: key() }),
    cachedModels: () => [
      { slug: arm.model ?? 'gpt-6-luna', display_name: '', reasoning_levels: ['low'], default_reasoning_level: null, accepts_images: true },
    ],
  }),
}));
vi.mock('../../src/main/llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({
    lastProvider: 'stub',
    beginTurn() {},
    async runTool() {
      return { content: 'The search returned no results.', is_error: false };
    },
  }),
}));
// The server-side web_search bills per search: every arm gets the client tools.
vi.mock('../../src/bot/web/webTools.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/bot/web/webTools.js')>();
  return { ...orig, webToolsFor: () => orig.webToolsFor({ serverWebSearch: false }) };
});

type Call = { text: string; tools: Array<{ name: string; input: unknown }>; stop: string | null; ms: number };
const scope = new AsyncLocalStorage<Call[]>();
/** The PROBE_ABLATE arm the current scene plays in; several arms can share one run. */
const armScope = new AsyncLocalStorage<string>();
const meter = { calls: 0, usd: 0, unpriced: false, stopped: '' };
vi.mock('../../src/main/llm', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/main/llm')>();
  const { MODEL_PRICES } = await import('../../src/shared/llmUsage');
  return {
    ...orig,
    buildLlmProvider: async () => {
      const p = await orig.buildLlmProvider();
      return {
        ...p,
        async call(params: Parameters<typeof p.call>[0]) {
          if (meter.stopped) throw new Error(meter.stopped);
          if (meter.calls >= Number(process.env.PROBE_MAX_CALLS ?? 2000)) meter.stopped = 'PROBE_MAX_CALLS reached';
          if (meter.usd >= Number(process.env.PROBE_MAX_USD ?? 0.2)) meter.stopped = 'PROBE_MAX_USD reached';
          if (meter.stopped) throw new Error(meter.stopped);
          meter.calls++;
          const t0 = Date.now();
          params = ablate(armScope.getStore() ?? '', params);
          if (process.env.PROBE_DUMP) writeFileSync(process.env.PROBE_DUMP, JSON.stringify(params, null, 1), { mode: 0o600 });
          const r = await p.call(params);
          const price = MODEL_PRICES[p.model.replace(/^.*\//, '')];
          const u = r.usage ?? ({} as typeof r.usage);
          if (price) {
            meter.usd +=
              ((u.input_tokens ?? 0) * price.in +
                (u.cache_read_input_tokens ?? 0) * (price.cr ?? price.in) +
                (u.cache_creation_input_tokens ?? 0) * ((price as { cw?: number }).cw ?? price.in) +
                (u.output_tokens ?? 0) * price.out) / 1e6;
          } else meter.unpriced = true;
          scope.getStore()?.push({ text: r.text, tools: r.toolUses.map((t) => ({ name: t.name, input: t.input })), stop: r.stopReason, ms: Date.now() - t0 });
          return r;
        },
      };
    },
  };
});

import { _setUserDataOverride, paths } from '../../src/main/paths';
import { drainScopedWrites } from '../../src/main/profile/scopeBarrier';
import { markCallLive, setCallActive } from '../../src/main/voice/callState';
import { __setPersonaModerationDepsForTest } from '../../src/main/cloud/personaModeration';
import { sendChatMessage, sendVoiceGreetingTurn, sendVoiceIdleTurn, type ChatDeps } from '../../src/main/chat/chatService';
import { ablate } from './ablate';
import { CHARACTERS, SECOND_CAST, type ProbeCharacter } from './characters';
import { SCENES, type Scene } from './scenes';

const OUT = path.resolve(process.env.PROBE_OUT ?? 'call-conduct-out');
const uuid = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

const deps = (): ChatDeps => ({
  getLanState: () => ({ kind: 'closed' }),
  summon: async () => undefined,
  leaveGame() {},
  emitReply() {},
}) as unknown as ChatDeps;

function picked(): Array<{ scene: Scene; ch: ProbeCharacter; rep: number }> {
  const extra = process.env.PROBE_SCENES ? (JSON.parse(readFileSync(process.env.PROBE_SCENES, 'utf8')) as Scene[]) : [];
  const only = (process.env.PROBE_ONLY ?? '').split(',').filter(Boolean);
  const all = [...extra, ...SCENES];
  const scenes = only.length ? all.filter((s) => only.includes(s.id) || only.includes(`kind:${s.kind}`)) : all;
  const names = (process.env.PROBE_CHARS ?? '').split(',').filter(Boolean);
  const cast = process.env.PROBE_CAST ? (JSON.parse(readFileSync(process.env.PROBE_CAST, 'utf8')) as ProbeCharacter[]) : CHARACTERS;
  const chars = names.length ? cast.filter((c) => names.includes(c.key)) : cast;
  const reps = Number(process.env.PROBE_REPS ?? 1);
  const shift = Number(process.env.PROBE_SHIFT ?? 0);
  const out: Array<{ scene: Scene; ch: ProbeCharacter; rep: number }> = [];
  // Characters rotate over the scenes, and over the reps of one scene.
  for (let rep = 0; rep < reps; rep++) for (const scene of scenes) {
    const pool = scene.cast === 'second' && !process.env.PROBE_CAST && !names.length ? SECOND_CAST : chars;
    out.push({ scene, ch: [...cast, ...SECOND_CAST].find((c) => c.key === scene.character) ?? pool[(all.indexOf(scene) + rep + shift) % pool.length], rep });
  }
  return out;
}

async function play(job: { scene: Scene; ch: ProbeCharacter; rep: number }, n: number): Promise<object> {
  const { scene, ch } = job;
  const id = uuid(n);
  const file = paths.characterPath(id);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    id, name: ch.name, kind: 'custom', owner: null, shared: false,
    persona: { source: ch.source, expanded: ch.expanded }, skin: { source: 'none' }, username: null,
    is_default: false, last_launched: null, playtime_ms: 0, created: new Date(Date.now() - 864e5).toISOString(), metadata: {},
  }));
  if (scene.memory?.length) {
    mkdirSync(paths.memoryDir(id), { recursive: true });
    const day = new Date(Date.now() - 864e5).toISOString();
    writeFileSync(path.join(paths.memoryDir(id), 'MEMORY.md'), `# Memory\n\n${scene.memory.map((m) => `- [${day}] ${m}`).join('\n')}\n`);
  }
  if (scene.history?.length) {
    const { appendMessage } = await import('../../src/main/chat/chatStore');
    let ts = Date.now() - scene.history.length * 9000;
    for (const [role, text] of scene.history) {
      await appendMessage(id, { id: `h${ts}`, role, text, ts, voice: true } as never);
      ts += 9000;
    }
  }
  const rows: Array<{ step: number; q: string; lines: string[]; ended: boolean; calls: Call[]; err?: string }> = [];
  if (!scene.typed) {
    setCallActive(id, true);
    markCallLive(id);
  }
  const step = async (i: number, q: string, fn: () => Promise<{ lines: string[]; ended: boolean }>): Promise<boolean> => {
    const calls: Call[] = [];
    try {
      const r = await scope.run(calls, fn);
      rows.push({ step: i, q, lines: r.lines, ended: r.ended, calls });
      return r.ended;
    } catch (e) {
      rows.push({ step: i, q, lines: [], ended: false, calls, err: String((e as Error).message).slice(0, 200) });
      return false;
    }
  };
  if (!scene.typed && !scene.noGreet) {
    await step(-1, '<greeting>', async () => ({ lines: (await sendVoiceGreetingTurn(id, [], { plan: null })).map((m) => m.text), ended: false }));
  }
  for (let i = 0; i < scene.steps.length; i++) {
    const s = scene.steps[i];
    const ended =
      typeof s === 'string'
        ? await step(i, s, async () => {
            const r = await sendChatMessage({ characterId: id, text: s, ...(scene.typed ? {} : { voiceCall: true, voicePeers: [] }) }, deps());
            return { lines: r.replies.map((m) => m.text), ended: r.endCall === true };
          })
        : await step(i, `<quiet ${s.idle}s>`, async () => {
            const r = await sendVoiceIdleTurn(id, s.idle, [], { awaitingAnswer: s.awaitingAnswer === true });
            return { lines: r.messages.map((m) => m.text), ended: false }; // a quiet turn cannot end a call
          });
    if (ended) break; // the call is over
  }
  if (!scene.typed) setCallActive(id, false);
  let memory = '';
  try {
    memory = readFileSync(path.join(paths.memoryDir(id), 'MEMORY.md'), 'utf8');
  } catch { /* nothing saved */ }
  return {
    id: scene.id, kind: scene.kind, from: scene.from ?? 0, steps: scene.steps.length, character: ch.key, name: ch.name, rep: job.rep,
    arm: process.env.PROBE_MODEL ?? 'cloud', hour: new Date().getHours(), history: scene.history ?? [], rows,
    saved: memory.split('\n').filter((l) => l.startsWith('- ') && !(scene.memory ?? []).some((m) => l.includes(m))),
  };
}

describe('call conduct', () => {
  it('plays the scenes', { timeout: 1_800_000 }, async () => {
    mkdirSync(OUT, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(path.join(tmpdir(), 'sei-call-conduct-'));
    _setUserDataOverride(dir);
    __setPersonaModerationDepsForTest({ backendKind: async () => 'local' } as never);
    const provider = arm.kind === 'cloud' ? 'anthropic' : arm.kind;
    mkdirSync(path.dirname(paths.configPath()), { recursive: true });
    writeFileSync(paths.configPath(), JSON.stringify({
      ai_backend_kind: 'local', provider, preferred_name: 'Sam', ...(arm.model ? { provider_config: { [provider]: { model: arm.model } } } : {}),
    }));
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => {});
    const arms = (process.env.PROBE_ABLATE ?? '').split(',');
    const queue = arms.flatMap((name) => picked().map((j) => ({ j, name }))).map((x, n) => ({ ...x, n }));
    const byArm = new Map<string, object[]>(arms.map((name) => [name, []]));
    await Promise.all(Array.from({ length: Number(process.env.PROBE_PARALLEL ?? 6) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { j, n, name } = next;
        byArm.get(name)!.push(await armScope.run(name, () => play(j, n)));
      }
    }));
    await drainScopedWrites();
    await new Promise((r) => setTimeout(r, 500));
    quiet.mockRestore();
    const hour = process.env.PROBE_HOUR ?? String(new Date().getHours());
    const label = process.env.PROBE_LABEL ?? 'run';
    const outs = [...byArm].map(([name, rows]) => {
      const file = path.join(OUT, `${arms.length > 1 ? `${label}_${name || 'control'}` : label}.${(process.env.PROBE_MODEL ?? 'cloud').replace(/[^\w.-]+/g, '_')}.h${hour}.json`);
      writeFileSync(file, JSON.stringify(rows, null, 1), { mode: 0o600 });
      return file;
    });
    const results = [...byArm.values()].flat();
    rmSync(dir, { recursive: true, force: true });
    const errs = results.flatMap((r) => (r as { rows: Array<{ err?: string }> }).rows).filter((r) => r.err);
    process.stderr.write(`scenes=${results.length} calls=${meter.calls} usd=${meter.usd.toFixed(4)}${meter.unpriced ? ' (model has no price here)' : ''} errors=${errs.length}${errs[0] ? ` first="${errs[0].err}"` : ''}\n${outs.join('\n')}\n`);
    if (process.env.PROBE_LEDGER) {
      appendFileSync(process.env.PROBE_LEDGER, `${new Date().toISOString()} probe ${outs.map((o) => path.basename(o)).join(' ')} calls=${meter.calls} usd=${meter.usd.toFixed(5)}\n`);
    }
  });
});
