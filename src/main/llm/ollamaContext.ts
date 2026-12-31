/**
 * Ollama context window (num_ctx) sizing (261010).
 *
 * Ollama runs every model with a default context of 4096 tokens on machines
 * with under 24 GiB of VRAM (docs.ollama.com/context-length), and Sei never
 * set `num_ctx`. A prompt longer than that is NOT rejected: Ollama keeps the
 * tail and silently drops the front, which is where the system prompt (persona,
 * rules, tool definitions) lives. Measured on Ollama 0.40.2: the Minecraft
 * bot's first turn is about 12,000 tokens and Ollama evaluated 2,050 of them;
 * a canary placed at the start of the system prompt was gone while one at the
 * end survived. The model was answering with no persona and no tools in view,
 * and it got worse as the history grew ("works a short while, then craps
 * itself").
 *
 * So every request now carries a num_ctx sized to the prompt:
 *   - estimate the prompt from its characters (deliberately on the high side)
 *     plus a fixed cost per image, add the reply budget and a margin;
 *   - round up to a multiple of 4096, between OLLAMA_CTX_MIN and OLLAMA_CTX_MAX;
 *   - grow at once when a turn needs more, but do not shrink on the next
 *     smaller turn (a changed num_ctx makes Ollama reload the model, so it
 *     must not bounce between sizes turn to turn);
 *   - if Ollama already holds the model loaded with a context at least that
 *     big that this process did not ask for (the user's own
 *     OLLAMA_CONTEXT_LENGTH or app slider, another Sei process, another app),
 *     reuse that exact size so nothing reloads and no one else's runner is
 *     evicted.
 *
 * 261222 (sei#64): the size used to be a one-way ratchet. The largest size
 * this process had ever asked for (or reused) was the floor for the rest of
 * the app run, so one big turn (a screen image, a long first Minecraft turn,
 * a runner another client loaded at 20k) held a 8 GB GPU at 16-20k for good.
 * Now (decideOllamaNumCtx):
 *   - a model that is not loaded is loaded at what this turn needs (a load
 *     happens anyway, so a new session starts small again);
 *   - on our own runner, OLLAMA_CTX_STEP_DOWN_TURNS turns in a row that all
 *     need less step the size down once, to the largest of those turns. Any
 *     turn that needs the current size resets the count (hysteresis: a
 *     workload that alternates sizes stays put and does not reload).
 *
 * OLLAMA_CTX_MAX keeps the KV cache of a 4-8B model inside a 12 GB GPU next to
 * its weights; past it Ollama trims the oldest messages, which is the right
 * thing to lose. The bot carries a mirror (src/bot/brain/llm/ollamaContext.js,
 * pinned by src/bot/llmCatalogSync.test.js).
 */

export const OLLAMA_CTX_MIN = 8192;
export const OLLAMA_CTX_MAX = 32768;
/** Consecutive smaller turns before the context steps back down (sei#64). */
export const OLLAMA_CTX_STEP_DOWN_TURNS = 6;
const CTX_STEP = 4096;
/** Reply budget headroom on top of num_predict, plus the chat template's own tokens. */
const CTX_MARGIN = 512;
/**
 * Tokens one image costs. Varies by model and resolution (gemma3 256, llava
 * 576, qwen2.5vl about 1,000-1,300 for a 1280x720 frame), so this is the high
 * end.
 */
export const OLLAMA_IMAGE_TOKENS = 1600;
const PS_TIMEOUT_MS = 800;

/**
 * Estimated tokens of one text (261231, T891; it was ASCII / 3.5, about a
 * fifth too high on the Minecraft prompt). Checked against the qwen3,
 * llama3.1, gemma3 and mistral-nemo tokenizers, the counts are in
 * __fixtures__/ollamaTokenCounts.json:
 *   - the English prompt and the tool list are 4.1 to 4.6 characters a token;
 *   - these models read a number digit by digit, or nearly, and the Minecraft
 *     snapshot is full of numbers (2.8 characters a token), so each digit is one;
 *   - Spanish, Portuguese and Italian are 3.4 to 4.1, so a text with accents in
 *     it counts at 3.3;
 *   - anything else (Chinese, Japanese, Russian) stays at one a character,
 *     which is high for every one of them.
 */
function textTokens(s: string): number {
  let digits = 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 128) other++;
    else if (c >= 48 && c < 58) digits++;
    else ascii++;
  }
  return ascii / (other > s.length * 0.005 ? 3.3 : 4.1) + digits + other;
}

/**
 * The estimate by part, also for the local diagnostics line (sei#64): the
 * system message, the other messages, the tools array (all three as estimated
 * tokens) and the image COUNT.
 */
export function estimateOllamaPromptSections(req: { messages?: unknown[]; tools?: unknown[] }): {
  system: number;
  messages: number;
  tools: number;
  images: number;
} {
  let system = 0;
  let messages = 0;
  let images = 0;
  for (const m of req.messages ?? []) {
    const msg = m as { images?: unknown[] } & Record<string, unknown>;
    if (Array.isArray(msg.images)) images += msg.images.length;
    const { images: _drop, ...rest } = msg;
    const t = textTokens(JSON.stringify(rest));
    if (msg.role === 'system') system += t;
    else messages += t;
  }
  const tools = req.tools?.length ? textTokens(JSON.stringify(req.tools)) : 0;
  return { system: Math.ceil(system), messages: Math.ceil(messages), tools: Math.ceil(tools), images };
}

/**
 * Token count for an Ollama /api/chat request, a little high. Images cost
 * OLLAMA_IMAGE_TOKENS each; their data is not counted as text.
 */
export function estimateOllamaPromptTokens(req: { messages?: unknown[]; tools?: unknown[] }): number {
  const p = estimateOllamaPromptSections(req);
  return p.system + p.messages + p.tools + p.images * OLLAMA_IMAGE_TOKENS;
}

/** The context size this request needs, rounded and clamped (before stickiness). */
export function neededNumCtx(promptTokens: number, maxTokens: number | undefined): number {
  const need = promptTokens + (maxTokens ?? 1024) + CTX_MARGIN;
  const rounded = Math.ceil(need / CTX_STEP) * CTX_STEP;
  return Math.min(OLLAMA_CTX_MAX, Math.max(OLLAMA_CTX_MIN, rounded));
}

/**
 * What this process last asked for on one base|model, and the run of smaller
 * turns since (sei#64 step-down). `cur` is the num_ctx we sent; when /api/ps
 * shows the model loaded at exactly `cur`, the runner is ours to resize.
 */
export interface OllamaCtxState {
  cur: number;
  /** Consecutive turns that needed less than `cur`. */
  smaller: number;
  /** The largest need among those turns: where a step-down lands. */
  smallerMax: number;
}

/** What /api/ps says about the model: loaded at n, not loaded, or unknown (old Ollama, error). */
export type OllamaLoadedProbe = { kind: 'loaded'; n: number } | { kind: 'absent' } | { kind: 'unknown' };

export type OllamaCtxReason = 'fresh' | 'fit' | 'grow' | 'hold' | 'step-down' | 'reuse-loaded';

export interface OllamaCtxDecision {
  numCtx: number;
  /** What this turn alone needs (neededNumCtx). */
  need: number;
  /** The loaded context /api/ps reported, or null. */
  loaded: number | null;
  reason: OllamaCtxReason;
  /** The state to keep for the next turn (undefined: leave it as it was). */
  next?: OllamaCtxState;
}

/**
 * The pure num_ctx rule (sei#64; no I/O, so the bot mirror can be pinned to
 * it). `prev` is this process's state for the model, `need` this turn's
 * neededNumCtx, `probe` what /api/ps said.
 */
export function decideOllamaNumCtx(
  prev: OllamaCtxState | undefined,
  need: number,
  probe: OllamaLoadedProbe,
): OllamaCtxDecision {
  const loaded = probe.kind === 'loaded' ? probe.n : null;
  const fresh = (reason: OllamaCtxReason): OllamaCtxDecision => ({
    numCtx: need,
    need,
    loaded,
    reason,
    next: { cur: need, smaller: 0, smallerMax: 0 },
  });
  // Loaded at a size we did not ask for: someone else's runner (the user's own
  // context setting, another Sei process, another app). Reuse it when it fits
  // so it is neither reloaded nor evicted; our own state is left alone.
  if (probe.kind === 'loaded' && (!prev || probe.n !== prev.cur)) {
    return probe.n >= need ? { numCtx: probe.n, need, loaded, reason: 'reuse-loaded' } : fresh('grow');
  }
  // Not loaded: it loads now whatever we send, so send what this turn needs.
  if (probe.kind === 'absent' || !prev) return fresh('fresh');
  // Our own runner (or /api/ps cannot tell): grow at once, shrink slowly.
  if (need > prev.cur) return fresh('grow');
  if (need === prev.cur) {
    return { numCtx: prev.cur, need, loaded, reason: 'fit', next: { cur: prev.cur, smaller: 0, smallerMax: 0 } };
  }
  const smaller = prev.smaller + 1;
  const smallerMax = Math.max(prev.smallerMax, need);
  if (smaller >= OLLAMA_CTX_STEP_DOWN_TURNS) {
    return {
      numCtx: smallerMax,
      need,
      loaded,
      reason: 'step-down',
      next: { cur: smallerMax, smaller: 0, smallerMax: 0 },
    };
  }
  return { numCtx: prev.cur, need, loaded, reason: 'hold', next: { cur: prev.cur, smaller, smallerMax } };
}

/** Per base|model state of this process (see OllamaCtxState). */
const ctxState = new Map<string, OllamaCtxState>();

/** Test hook. */
export function clearOllamaContextState(): void {
  ctxState.clear();
}

/**
 * What GET /api/ps says about the model. Never throws: a failed call, or an
 * Ollama too old to report context_length, is 'unknown'.
 */
export async function probeLoadedContext(
  baseUrl: string,
  model: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<OllamaLoadedProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PS_TIMEOUT_MS);
  try {
    const resp = await fetchImpl(`${baseUrl}/api/ps`, { method: 'GET', signal: controller.signal });
    if (!resp?.ok) return { kind: 'unknown' };
    const data = (await resp.json()) as { models?: Array<{ name?: string; model?: string; context_length?: unknown }> };
    const want = withLatestTag(model);
    const hit = (data?.models ?? []).find((m) => withLatestTag(m?.model ?? m?.name ?? '') === want);
    if (!hit) return { kind: 'absent' };
    const n = Number(hit.context_length);
    return Number.isFinite(n) && n > 0 ? { kind: 'loaded', n } : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The context the model is loaded with right now, or null when it is not
 * loaded, Ollama is too old to say, or the call fails. Never throws.
 */
export async function loadedContextLength(
  baseUrl: string,
  model: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<number | null> {
  const p = await probeLoadedContext(baseUrl, model, fetchImpl);
  return p.kind === 'loaded' ? p.n : null;
}

/** Ollama names `llama3.1` and `llama3.1:latest` the same model. */
function withLatestTag(name: string): string {
  const n = name.trim().toLowerCase();
  return n.lastIndexOf(':') > n.lastIndexOf('/') ? n : `${n}:latest`;
}

/**
 * num_ctx for one request, with why (for the diagnostics line). See the
 * header and decideOllamaNumCtx for the rules. Never throws; a failed /api/ps
 * just means no reuse.
 */
export async function chooseOllamaContext(opts: {
  baseUrl: string;
  model: string;
  promptTokens: number;
  maxTokens: number | undefined;
  fetchImpl?: typeof fetch;
}): Promise<OllamaCtxDecision> {
  const key = `${opts.baseUrl}|${opts.model}`;
  const need = neededNumCtx(opts.promptTokens, opts.maxTokens);
  const probe = await probeLoadedContext(opts.baseUrl, opts.model, opts.fetchImpl);
  const d = decideOllamaNumCtx(ctxState.get(key), need, probe);
  if (d.next) ctxState.set(key, d.next);
  return d;
}

/** num_ctx for one request (chooseOllamaContext without the why). */
export async function chooseOllamaNumCtx(opts: {
  baseUrl: string;
  model: string;
  promptTokens: number;
  maxTokens: number | undefined;
  fetchImpl?: typeof fetch;
}): Promise<number> {
  return (await chooseOllamaContext(opts)).numCtx;
}
