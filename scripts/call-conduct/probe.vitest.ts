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
 *   PROBE_MODEL=<model> PROBE_HOUR=2 npx vitest run --config scripts/call-conduct/probe.config.mts
 *
 * Models (`kind[:model]`, default = the app's own default for that kind):
 *   cloud                 Sei cloud's companion model, called directly
 *   openrouter:<id>       the app's OpenRouter path (ids and prices: models.mjs)
 *   grok:<model> | openai[:model] | gemini | deepseek | qwen   the player's-own-key adapters
 *   chatgpt[:model]       the ChatGPT-plan adapter (Responses API) with a
 *                         platform key; never talks to chatgpt.com
 *   ollama:<model>
 * grok: and openai: requests, built by those adapters, go out through one
 * OpenRouter key; PROBE_DIRECT=1 sends them to the maker (net.mjs).
 * Key: PROBE_API_KEY or PROBE_KEY_FILE, else ~/.sei-dev/anthropic-test-key for cloud. Never printed.
 *
 * Every knob is in README.md. Then: node scripts/call-conduct/judge.mjs <file>
 */
import './net.mjs';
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

vi.mock('../../src/bot/brain/promptLibrary.js', async (importOriginal) => {
  const { withArm } = await import('./arms');
  return withArm(await importOriginal<object>(), 'app');
});

type Call = { text: string; tools: Array<{ name: string; input: unknown }>; stop: string | null; ms: number; in: number; out: number; as: string; note: string; clock: boolean; failed?: boolean };
const scope = new AsyncLocalStorage<Call[]>();
const meter = { calls: 0, usd: 0, in: 0, out: 0, stopped: '' };
vi.mock('../../src/main/llm', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/main/llm')>();
  const { MODEL_PRICES } = await import('../../src/shared/llmUsage');
  const { costOf, priceOf, spendLimit, tokensOf } = await import('./models.mjs');
  const limit = spendLimit(0.2);
  const { readCall } = await import('./calls.mjs');
  return {
    ...orig,
    buildLlmProvider: async () => {
      const p = await orig.buildLlmProvider();
      const price = arm.kind === 'ollama' ? { in: 0, out: 0 } : priceOf(p.model, MODEL_PRICES);
      // Without a price the spend limit cannot work.
      if (!price) meter.stopped = `no price for ${p.model}: set PROBE_PRICE=<input>,<output> in dollars per million tokens`;
      return {
        ...p,
        async call(params: Parameters<typeof p.call>[0]) {
          if (meter.stopped) throw new Error(meter.stopped);
          if (meter.calls >= Number(process.env.PROBE_MAX_CALLS ?? 2000)) meter.stopped = 'PROBE_MAX_CALLS reached';
          if (meter.usd >= limit) meter.stopped = 'the spend limit is reached';
          if (meter.stopped) throw new Error(meter.stopped);
          meter.calls++;
          if (process.env.PROBE_DUMP) writeFileSync(process.env.PROBE_DUMP, JSON.stringify(params, null, 1), { mode: 0o600 });
          const t0 = Date.now();
          const what = readCall(params as never);
          // Pushed before the answer: a reply and its check run side by side, and one that fails still counts.
          const row: Call = { text: '', tools: [], stop: null, ms: 0, in: 0, out: 0, ...what };
          scope.getStore()?.push(row);
          let r: Awaited<ReturnType<typeof p.call>>;
          try {
            r = await p.call(params);
          } catch (e) {
            Object.assign(row, { failed: true, ms: Date.now() - t0 });
            throw e;
          }
          const t = tokensOf(r.usage, params, r.text, !['cloud', 'chatgpt'].includes(arm.kind));
          const read = t.fresh + t.cached + t.written;
          meter.usd += costOf(price!, t);
          meter.in += read;
          meter.out += t.out;
          Object.assign(row, { text: r.text, tools: r.toolUses.map((x) => ({ name: x.name, input: x.input })), stop: r.stopReason, ms: Date.now() - t0, in: read, out: t.out });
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
import * as library from '../../src/bot/brain/promptLibrary.js';
import { armName, noteText } from './arms';
import { countLine, notesOf } from './calls.mjs';
import { jobs, runName, type Job } from './select';

/** A failed check pauses the checks of one player's app. Here many scenes share
 *  that switch, so each line starts without it. A checkout without the check
 *  has nothing to clear. */
const clearCheckPause = async (): Promise<void> => {
  const m = (await import('../../src/bot/brain/concernCheck.js').catch(() => ({}))) as { _resetConcernPauseForTests?: () => void };
  m._resetConcernPauseForTests?.();
};

const OUT = path.resolve(process.env.PROBE_OUT ?? 'call-conduct-out');
const uuid = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

const deps = (): ChatDeps => ({
  getLanState: () => ({ kind: 'closed' }),
  summon: async () => undefined,
  leaveGame() {},
  emitReply() {},
  concernCheck: true, // a checkout without it ignores this
}) as unknown as ChatDeps;

async function play(job: Job, n: number): Promise<object> {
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
    await clearCheckPause();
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
    arm: armName(), tree: process.env.PROBE_TREE ?? '', model: process.env.PROBE_MODEL ?? 'cloud', effort: process.env.PROBE_EFFORT ?? '', surface: 'app',
    hint: scene.hint === true, note: noteText(library, !scene.typed) || notesOf(rows), hour: new Date().getHours(), rows,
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
    const queue = jobs('app').map((j, n) => ({ j, n }));
    const results: object[] = [];
    await Promise.all(Array.from({ length: Number(process.env.PROBE_PARALLEL ?? 6) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) results.push(await play(next.j, next.n));
    }));
    await drainScopedWrites();
    await new Promise((r) => setTimeout(r, 500));
    quiet.mockRestore();
    const out = path.join(OUT, runName('app'));
    writeFileSync(out, JSON.stringify(results, null, 1), { mode: 0o600 });
    rmSync(dir, { recursive: true, force: true });
    const errs = results.flatMap((r) => (r as { rows: Array<{ err?: string }> }).rows).filter((r) => r.err);
    process.stderr.write(`${countLine(results as never)}\n`);
    process.stderr.write(`scenes=${results.length} calls=${meter.calls} in=${meter.in} out=${meter.out} usd=${meter.usd.toFixed(4)}${process.env.PROBE_STUB === '1' ? ' (stub, nothing was spent)' : ''} errors=${errs.length}${errs[0] ? ` first="${errs[0].err}"` : ''}\n${out}\n`);
    if (process.env.PROBE_LEDGER) {
      appendFileSync(process.env.PROBE_LEDGER, `${new Date().toISOString()} probe ${path.basename(out)} calls=${meter.calls} usd=${meter.usd.toFixed(5)}\n`);
    }
  });
});
