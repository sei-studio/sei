/**
 * 261010: Ollama's default window is 4096 tokens on GPUs under 24 GiB and it
 * silently drops the FRONT of a longer prompt (the system prompt). Every
 * request now carries a num_ctx sized to the prompt.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  chooseOllamaContext,
  chooseOllamaNumCtx,
  clearOllamaContextState,
  decideOllamaNumCtx,
  estimateOllamaPromptSections,
  estimateOllamaPromptTokens,
  loadedContextLength,
  neededNumCtx,
  OLLAMA_CTX_MAX,
  OLLAMA_CTX_MIN,
  OLLAMA_CTX_STEP_DOWN_TURNS,
  OLLAMA_IMAGE_TOKENS,
  probeLoadedContext,
  type OllamaCtxState,
  type OllamaLoadedProbe,
} from './ollamaContext';

beforeEach(() => clearOllamaContextState());

function psResponse(models: unknown[]): Response {
  return { ok: true, json: async () => ({ models }) } as unknown as Response;
}

describe('estimateOllamaPromptTokens', () => {
  it('counts plain English at 4.1 characters a token', () => {
    const text = 'x'.repeat(45_000);
    const est = estimateOllamaPromptTokens({ messages: [{ role: 'system', content: text }] });
    expect(est).toBeGreaterThan(45_000 / 4.5);
    expect(est).toBeLessThan(45_000 / 3);
  });

  it('counts CJK at a token per character', () => {
    const est = estimateOllamaPromptTokens({ messages: [{ role: 'user', content: '你好'.repeat(500) }] });
    expect(est).toBeGreaterThanOrEqual(1000);
  });

  it('charges images a flat cost and never counts their base64 as text', () => {
    const big = 'A'.repeat(400_000);
    const est = estimateOllamaPromptTokens({ messages: [{ role: 'user', content: 'what is this?', images: [big, big] }] });
    expect(est).toBeGreaterThanOrEqual(2 * OLLAMA_IMAGE_TOKENS);
    expect(est).toBeLessThan(2 * OLLAMA_IMAGE_TOKENS + 100);
  });

  it('counts the tools array', () => {
    const tools = [{ type: 'function', function: { name: 'say', description: 'd'.repeat(4100), parameters: {} } }];
    expect(estimateOllamaPromptTokens({ messages: [], tools })).toBeGreaterThanOrEqual(1000);
  });
});

/**
 * 261231 (T891): against real counts. The fixture holds parts of a Minecraft
 * prompt and a chat text in six languages, counted with the tokenizers of
 * Qwen3, Llama 3.1, Gemma 3 and Mistral Nemo. The old rule was 18 to 25% too
 * high on a game prompt, which made every session a step bigger than it needed.
 */
describe('the estimate against real tokenizers (T891)', () => {
  type Row = { name: string; counts: Record<string, number>; text: string };
  const rows = JSON.parse(readFileSync(new URL('./__fixtures__/ollamaTokenCounts.json', import.meta.url), 'utf8')) as Row[];
  const GAME = ['system', 'tools', 'user', 'snapshot'];
  const est = (text: string) => estimateOllamaPromptTokens({ messages: [{ role: 'user', content: text }] });
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

  it.each(['qwen3', 'llama31', 'gemma3', 'nemo'])('a game prompt: not short, and at most 12 percent over: %s', (model) => {
    const game = rows.filter((r) => GAME.includes(r.name));
    expect(game).toHaveLength(4);
    const ratio = sum(game.map((r) => est(r.text))) / sum(game.map((r) => r.counts[model]));
    expect(ratio).toBeGreaterThan(0.98);
    expect(ratio).toBeLessThan(1.12);
  });

  it.each(rows.filter((r) => !GAME.includes(r.name)).map((r) => [r.name, r] as const))('never short for %s', (_name, r) => {
    expect(est(r.text)).toBeGreaterThanOrEqual(Math.max(...Object.values(r.counts)));
  });
});

describe('estimateOllamaPromptSections (sei#64)', () => {
  it('splits the estimate into system, messages, tools and an image count', () => {
    const req = {
      messages: [
        { role: 'system', content: 's'.repeat(4100) },
        { role: 'user', content: 'u'.repeat(820), images: ['A'.repeat(90_000)] },
      ],
      tools: [{ type: 'function', function: { name: 'say', description: 'd'.repeat(410), parameters: {} } }],
    };
    const parts = estimateOllamaPromptSections(req);
    expect(parts.images).toBe(1);
    expect(parts.system).toBeGreaterThanOrEqual(1000);
    expect(parts.system).toBeLessThan(1020);
    expect(parts.messages).toBeGreaterThanOrEqual(200);
    expect(parts.messages).toBeLessThan(220);
    expect(parts.tools).toBeGreaterThanOrEqual(100);
    const total = estimateOllamaPromptTokens(req);
    const sum = parts.system + parts.messages + parts.tools + parts.images * OLLAMA_IMAGE_TOKENS;
    expect(Math.abs(sum - total)).toBeLessThanOrEqual(3);
  });
});

describe('neededNumCtx', () => {
  it('never goes below the floor (a short chat still gets more than 4096)', () => {
    expect(neededNumCtx(500, 200)).toBe(OLLAMA_CTX_MIN);
  });
  it('fits the Minecraft first turn (about 12k prompt tokens + 1024 reply)', () => {
    const n = neededNumCtx(15_000, 1024);
    expect(n).toBeGreaterThanOrEqual(15_000 + 1024);
    expect(n % 4096).toBe(0);
  });
  it('caps at OLLAMA_CTX_MAX', () => {
    expect(neededNumCtx(200_000, 1024)).toBe(OLLAMA_CTX_MAX);
  });
});

describe('chooseOllamaNumCtx', () => {
  const base = 'http://localhost:11434';

  it('sizes to the prompt when the model is not loaded', async () => {
    const fetchImpl = vi.fn(async (_url: string) => psResponse([]));
    const n = await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 14_000, maxTokens: 1024, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(n).toBe(neededNumCtx(14_000, 1024));
    expect(fetchImpl.mock.calls[0][0]).toBe(`${base}/api/ps`);
  });

  it('holds a bigger size on our own runner instead of reloading on the next smaller turn', async () => {
    // The runner stays loaded at whatever we last asked for.
    let loaded = 0;
    const fetchImpl = (async () =>
      psResponse(loaded ? [{ model: 'qwen3:4b', context_length: loaded }] : [])) as unknown as typeof fetch;
    const ask = async (promptTokens: number) => {
      const n = await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens, maxTokens: 200, fetchImpl });
      loaded = n;
      return n;
    };
    const big = await ask(18_000);
    expect(big).toBe(neededNumCtx(18_000, 200));
    expect(await ask(1_000)).toBe(big);
    // Other models are independent.
    const other = await chooseOllamaNumCtx({ baseUrl: base, model: 'gemma3:4b', promptTokens: 1_000, maxTokens: 200, fetchImpl });
    expect(other).toBe(OLLAMA_CTX_MIN);
  });

  it('sei#64: steps back down after a run of smaller turns on our own runner, once', async () => {
    let loaded = 0;
    const fetchImpl = (async () =>
      psResponse(loaded ? [{ model: 'qwen3:4b', context_length: loaded }] : [])) as unknown as typeof fetch;
    const reasons: string[] = [];
    const ask = async (promptTokens: number) => {
      const d = await chooseOllamaContext({ baseUrl: base, model: 'qwen3:4b', promptTokens, maxTokens: 200, fetchImpl });
      loaded = d.numCtx;
      reasons.push(d.reason);
      return d.numCtx;
    };
    const big = await ask(18_000); // a screen-image turn, say
    const sizes: number[] = [];
    for (let i = 0; i < OLLAMA_CTX_STEP_DOWN_TURNS; i++) sizes.push(await ask(i % 2 ? 9_000 : 7_000));
    // Held for the first N-1 smaller turns, then down to the largest of them.
    expect(sizes.slice(0, -1).every((n) => n === big)).toBe(true);
    expect(sizes[sizes.length - 1]).toBe(neededNumCtx(9_000, 200));
    expect(reasons[0]).toBe('fresh');
    expect(reasons[reasons.length - 1]).toBe('step-down');
    // And it stays there (no resize every turn).
    expect(await ask(7_000)).toBe(neededNumCtx(9_000, 200));
  });

  it('sei#64: a model that is no longer loaded starts again at what the turn needs', async () => {
    let models: unknown[] = [];
    const fetchImpl = (async () => psResponse(models)) as unknown as typeof fetch;
    const big = await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 18_000, maxTokens: 200, fetchImpl });
    models = [{ model: 'qwen3:4b', context_length: big }];
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 2_000, maxTokens: 200, fetchImpl })).toBe(big);
    models = []; // Ollama unloaded it (keep_alive ran out)
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 2_000, maxTokens: 200, fetchImpl })).toBe(OLLAMA_CTX_MIN);
  });

  it('sei#64: reusing a bigger runner someone else loaded does not raise our own floor', async () => {
    let models: unknown[] = [{ model: 'qwen3:4b', context_length: 20_480 }];
    const fetchImpl = (async () => psResponse(models)) as unknown as typeof fetch;
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 3_000, maxTokens: 200, fetchImpl })).toBe(20_480);
    models = [];
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 3_000, maxTokens: 200, fetchImpl })).toBe(OLLAMA_CTX_MIN);
  });

  it('without /api/ps (old Ollama) it still grows at once and steps down after a run', async () => {
    const fetchImpl = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    const big = await chooseOllamaNumCtx({ baseUrl: base, model: 'm', promptTokens: 18_000, maxTokens: 200, fetchImpl });
    let last = 0;
    for (let i = 0; i < OLLAMA_CTX_STEP_DOWN_TURNS; i++) {
      last = await chooseOllamaNumCtx({ baseUrl: base, model: 'm', promptTokens: 1_000, maxTokens: 200, fetchImpl });
      if (i < OLLAMA_CTX_STEP_DOWN_TURNS - 1) expect(last).toBe(big);
    }
    expect(last).toBe(OLLAMA_CTX_MIN);
  });

  it('reuses a loaded context that is already big enough (the user set 64k, or another surface loaded it)', async () => {
    const fetchImpl = (async () => psResponse([{ name: 'qwen3:4b', model: 'qwen3:4b', context_length: 65536 }])) as unknown as typeof fetch;
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 3_000, maxTokens: 200, fetchImpl })).toBe(65536);
  });

  it('does not reuse a loaded context that is too small (the 4096 default)', async () => {
    const fetchImpl = (async () => psResponse([{ model: 'qwen3:4b', context_length: 4096 }])) as unknown as typeof fetch;
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'qwen3:4b', promptTokens: 12_000, maxTokens: 1024, fetchImpl })).toBe(neededNumCtx(12_000, 1024));
  });

  it('still answers when /api/ps fails', async () => {
    const fetchImpl = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect(await chooseOllamaNumCtx({ baseUrl: base, model: 'm', promptTokens: 100, maxTokens: 10, fetchImpl })).toBe(OLLAMA_CTX_MIN);
  });
});

describe('decideOllamaNumCtx (sei#64 hysteresis)', () => {
  const own = (cur: number, smaller = 0, smallerMax = 0): OllamaCtxState => ({ cur, smaller, smallerMax });
  const loadedAt = (n: number): OllamaLoadedProbe => ({ kind: 'loaded', n });

  it('a turn that needs the current size resets the run, so alternating sizes never reload', () => {
    let st: OllamaCtxState | undefined = own(16_384);
    for (let i = 0; i < 4 * OLLAMA_CTX_STEP_DOWN_TURNS; i++) {
      const need = i % 3 === 2 ? 16_384 : 12_288;
      const d = decideOllamaNumCtx(st, need, loadedAt(st!.cur));
      expect(d.numCtx).toBe(16_384);
      st = d.next;
    }
  });

  it('grows past the current size at once', () => {
    const d = decideOllamaNumCtx(own(12_288, 3, 8192), 20_480, loadedAt(12_288));
    expect(d).toMatchObject({ numCtx: 20_480, reason: 'grow', next: { cur: 20_480, smaller: 0 } });
  });

  it('a foreign runner that is too small is replaced by what the turn needs', () => {
    const d = decideOllamaNumCtx(undefined, 12_288, loadedAt(4096));
    expect(d).toMatchObject({ numCtx: 12_288, reason: 'grow', loaded: 4096 });
  });

  it('a foreign runner that fits is reused and our state is left as it was', () => {
    const d = decideOllamaNumCtx(own(8192), 8192, loadedAt(16_384));
    expect(d).toMatchObject({ numCtx: 16_384, reason: 'reuse-loaded' });
    expect(d.next).toBeUndefined();
  });

  it('steps down to the largest need of the run, never below it', () => {
    let st: OllamaCtxState | undefined = own(20_480);
    const needs = [8192, 12_288, 8192, 8192, 8192, 8192];
    let d = decideOllamaNumCtx(st, needs[0], loadedAt(20_480));
    for (const need of needs.slice(1)) {
      st = d.next;
      d = decideOllamaNumCtx(st, need, loadedAt(st!.cur));
    }
    expect(d).toMatchObject({ numCtx: 12_288, reason: 'step-down' });
  });
});

describe('probeLoadedContext', () => {
  it('tells loaded, absent and unknown apart', async () => {
    const ps = (models: unknown[]) => (async () => psResponse(models)) as unknown as typeof fetch;
    expect(await probeLoadedContext('http://h', 'qwen3:4b', ps([{ model: 'qwen3:4b', context_length: 8192 }]))).toEqual({ kind: 'loaded', n: 8192 });
    expect(await probeLoadedContext('http://h', 'qwen3:4b', ps([]))).toEqual({ kind: 'absent' });
    expect(await probeLoadedContext('http://h', 'qwen3:4b', ps([{ model: 'qwen3:4b' }]))).toEqual({ kind: 'unknown' });
    const down = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect(await probeLoadedContext('http://h', 'qwen3:4b', down)).toEqual({ kind: 'unknown' });
  });
});

describe('loadedContextLength', () => {
  it('matches an untagged name to :latest', async () => {
    const fetchImpl = (async () => psResponse([{ name: 'llama3.1:latest', model: 'llama3.1:latest', context_length: 8192 }])) as unknown as typeof fetch;
    expect(await loadedContextLength('http://h', 'llama3.1', fetchImpl)).toBe(8192);
    expect(await loadedContextLength('http://h', 'llama3.1:8b', fetchImpl)).toBeNull();
  });
  it('null for an Ollama too old to report context_length', async () => {
    const fetchImpl = (async () => psResponse([{ name: 'llama3.1:latest' }])) as unknown as typeof fetch;
    expect(await loadedContextLength('http://h', 'llama3.1', fetchImpl)).toBeNull();
  });
});
