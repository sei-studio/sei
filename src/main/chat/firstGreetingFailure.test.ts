/**
 * T862: a new player's first chat opens with her greeting. When that greeting
 * could not be made (key refused, Ollama off, no credit, ...) the chat used to
 * stay empty with no word about it.
 *
 * End to end without Electron or a real provider: the renderer's chat store,
 * main's greeting turn and the real provider clients, against a fake server on
 * this machine. IPC is one function that wraps errors the way Electron does.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChatMessage, ChatOpenedOptions } from '../../shared/ipc';
import { greetingAction, greetingRowReason } from '../../shared/greetingFailure';

const h = vi.hoisted(() => ({
  backend: 'local' as 'local' | 'cloud-proxy',
  hasKey: true,
  cfg: {} as Record<string, unknown>,
  chars: new Map<string, Record<string, unknown>>(),
  chatgptError: null as Error | null,
  surfaceError: vi.fn(),
  hardStop: vi.fn(),
}));
vi.mock('../analytics', async (orig) => ({ ...(await orig<typeof import('../analytics')>()), captureSurfaceError: h.surfaceError, capture: vi.fn() }));
vi.mock('../apiKeyStore', () => ({
  getAiBackendKind: async () => h.backend,
  hasApiKey: async () => h.hasKey,
  loadApiKey: async () => 'sk-test',
}));
vi.mock('../configStore', () => ({ loadConfig: async () => structuredClone(h.cfg) }));
vi.mock('../characterStore', () => ({
  getCharacter: async (id: string) => structuredClone(h.chars.get(id) ?? null),
  patchCharacter: async (id: string, fn: (c: Record<string, unknown>) => Record<string, unknown>) => {
    h.chars.set(id, fn(structuredClone(h.chars.get(id)!)));
    return structuredClone(h.chars.get(id)!);
  },
}));
vi.mock('../usage/llmUsageLedger', () => ({ withUsageMeter: (p: unknown) => p }));
vi.mock('../cloud/personaModeration', () => ({ personaCloudAllowed: async () => true, isPersonaFlaggedProxyError: () => false }));
vi.mock('../auth/supabaseClient', () => ({ getClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) } }) }));
vi.mock('../ipc', () => ({ emitCreditsHardStop: h.hardStop }));
vi.mock('../chatgptPlan', () => ({
  chatgptSession: () => ({
    cachedModels: () => [{ slug: 'gpt-test', reasoning_levels: [] }],
    listModels: async () => [],
    assertUsable: () => {},
    getAccessToken: async () => {
      throw h.chatgptError ?? new Error('unset');
    },
    reportError: () => {},
  }),
}));

/** The connection goes away without an answer. */
const DROPPED = { status: 0, body: {} };
type Answer = { status: number; body: unknown; type?: string; delayMs?: number };
let server: Server;
let base = '';
/** A port nothing listens on. */
let closed = '';
let answer: Answer;
/** Answers that go before `answer`, one request each. */
let queue: Answer[] = [];
let lastBody = '';
let hits = 0;
let dir: string;

/** What is used of the renderer's stores: their own types need its path aliases, which this project lacks. */
interface ChatStoreState {
  messages: Record<string, ChatMessage[]>;
  awaiting: Record<string, boolean>;
  load: (id: string) => Promise<void>;
  retryGreeting: (id: string, opts?: { onReturn?: boolean }) => Promise<void>;
  send: (id: string, text: string, replyTo?: undefined, peers?: undefined, opts?: { typed?: boolean; spoken?: boolean }) => Promise<unknown>;
  resetForScope: () => void;
}
interface StoreOf<S> {
  getState: () => S;
  setState: (s: Partial<S>) => void;
}
interface FirstMomentStoreState {
  status: string;
  arm: (id: string) => void;
  markShown: () => void;
  reset: () => void;
}
interface ChatStoreModule {
  useChatStore: StoreOf<ChatStoreState>;
  isAppRow: (m: ChatMessage) => boolean;
  chatPreviewFor: (s: ChatStoreState, id: string) => unknown;
}
type Store = StoreOf<ChatStoreState>;
let store: Store;
let main: typeof import('./chatService');
let auth: StoreOf<{ state: unknown }>;
let isAppRow: (m: ChatMessage) => boolean;

/** Who is on a live call, and what its status line was told. */
let onCall: string | null = null;
const onCallWith = (id: string | null): void => void (onCall = id);
const onCallNotice = vi.fn();
let push: (e: { characterId: string; message: ChatMessage }) => void = () => {};

const viaIpc = async <T,>(channel: string, run: () => Promise<T>): Promise<T> => {
  try {
    return structuredClone(await run());
  } catch (err) {
    throw new Error(`Error invoking remote method '${channel}': ${String(err)}`);
  }
};
const opened = vi.fn((id: string, opts?: ChatOpenedOptions) => viaIpc('chat:opened', () => main.sendFirstMeetingTurn(id, undefined, opts)));

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += String(d)));
    req.on('end', () => {
      const isChat = req.method === 'POST' && /chat|messages|generateContent/.test(req.url ?? '');
      // Ollama's model facts (/api/show) are not the answer.
      if (!isChat) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      hits += 1;
      lastBody = body;
      const a = queue.shift() ?? answer;
      setTimeout(() => {
        if (a === DROPPED) return void req.socket.destroy();
        res.writeHead(a.status, { 'content-type': a.type ?? 'application/json' });
        res.end(typeof a.body === 'string' ? a.body : JSON.stringify(a.body));
      }, a.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  closed = `http://127.0.0.1:${(probe.address() as AddressInfo).port}`;
  await new Promise((r) => probe.close(r));
  vi.stubEnv('SEI_PROXY_URL', base);
  vi.stubEnv('ANTHROPIC_BASE_URL', base);

  (globalThis as unknown as { window: unknown }).window = {
    setTimeout,
    sei: {
      track: vi.fn(),
      getCharacter: async () => null,
      onChatMessage: (fn: typeof push) => {
        push = fn;
        return () => {};
      },
      chatHistory: (id: string) => viaIpc('chat:history', async () => (await import('./chatStore')).readAll(id)),
      chatOpened: opened,
      chatSend: (a: { characterId: string; text: string }) => viaIpc('chat:send', () => main.sendChatMessage(a as never, { getLanState: () => ({ kind: 'closed' }), summon: async () => {} } as never)),
    },
  };
  main = await import('./chatService');
  // Specifiers in variables: the main tsconfig has no renderer aliases.
  const at = '../../renderer/src/lib/stores/';
  const mod = (await import(/* @vite-ignore */ `${at}useChatStore.ts`)) as ChatStoreModule;
  store = mod.useChatStore;
  isAppRow = mod.isAppRow;
  auth = ((await import(/* @vite-ignore */ `${at}useAuthStore.ts`)) as { useAuthStore: StoreOf<{ state: unknown }> }).useAuthStore;
  const { useUiStore } = (await import(/* @vite-ignore */ `${at}useUiStore.ts`)) as { useUiStore: StoreOf<{ realisticTyping: boolean }> };
  useUiStore.setState({ realisticTyping: false });
  const { registerVoiceHooks } = (await import(/* @vite-ignore */ `${at}../voice/voiceBridge.ts`)) as { registerVoiceHooks: (hooks: object) => void };
  registerVoiceHooks({
    isCallActive: (id: string) => id === onCall,
    onCompanionText: () => {},
    onTurnFailed: () => false,
    onPlayerText: () => {},
    voicePeersFor: () => [],
    onCallNotice,
  });
}, 60_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise((r) => server.close(r));
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-greet-fail-'));
  (await import('../paths'))._setUserDataOverride(dir);
  h.backend = 'local';
  h.hasKey = true;
  h.chatgptError = null;
  h.surfaceError.mockReset();
  h.hardStop.mockReset();
  opened.mockClear();
  onCallNotice.mockClear();
  onCall = null;
  hits = 0;
  queue = [];
  store.getState().resetForScope();
  auth.setState({ state: { kind: 'signed_in' } as never });
});
afterEach(async () => {
  const { drainScopedWrites } = await import('../profile/scopeBarrier');
  await drainScopedWrites();
  (await import('../paths'))._setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

function meet(): string {
  const id = randomUUID();
  h.chars.set(id, { id, name: 'Nova', persona: { source: 'bright', expanded: 'PERSONA' }, metadata: {} });
  return id;
}
const use = (provider: string, base_url?: string): void => {
  h.backend = 'local';
  h.cfg = { preferred_name: 'Robin', provider, provider_config: { [provider]: { model: 'some-model', ...(base_url ? { base_url } : {}) } } };
};
const useCloud = (): void => {
  h.cfg = { preferred_name: 'Robin' };
  h.backend = 'cloud-proxy';
};
const HELLO: Record<string, Answer> = {
  openai: { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'hey Robin, there you are' }, finish_reason: 'stop' }] } },
  ollama: { status: 200, body: { message: { role: 'assistant', content: 'hey Robin, there you are' }, done: true, done_reason: 'stop' } },
  anthropic: { status: 200, body: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hey Robin, there you are' }], stop_reason: 'end_turn', usage: {} } },
};
const rows = (id: string): ChatMessage[] => store.getState().messages[id] ?? [];
const open = (id: string): Promise<void> => store.getState().load(id);
const onDisk = async (id: string): Promise<ChatMessage[]> => (await import('./chatStore')).readAll(id);
/** The one line under an unanswered first chat: the app's, not hers, and not saved. */
async function expectOneLine(id: string, line: RegExp): Promise<void> {
  expect(rows(id)).toHaveLength(1);
  expect(rows(id)[0].text).toMatch(line);
  expect(rows(id)[0].text).not.toMatch(/\bi\b|sorry|—/);
  expect(isAppRow(rows(id)[0])).toBe(true);
  expect(store.getState().awaiting[id]).toBe(false);
  expect(await onDisk(id)).toEqual([]);
}
const chatgptErr = (code: string): Error => Object.assign(new Error(`${code}: x`), { code });

interface Case {
  name: string;
  setup: () => void;
  line: RegExp;
  cls: string;
}
const CASES: Case[] = [
  { name: 'own key: none saved', setup: () => { use('openai', base); h.hasKey = false; }, line: /no key is saved yet/, cls: 'no_api_key' },
  { name: 'own key: refused', setup: () => { use('openai', base); answer = { status: 401, body: { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } } }; }, line: /^OpenAI refused your key\./, cls: 'auth' },
  { name: 'own key: refused, Anthropic', setup: () => { use('anthropic'); answer = { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }; }, line: /^Anthropic refused your key\./, cls: 'auth' },
  { name: 'own key: no credit', setup: () => { use('openai', base); answer = { status: 429, body: { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } } }; }, line: /^Your OpenAI key is out of quota or credits\./, cls: 'byok_quota' },
  { name: 'own key: model not found', setup: () => { use('openai', base); answer = { status: 404, body: { error: { message: 'The model does not exist', code: 'model_not_found' } } }; }, line: /^The model picked in Playtime isn't available\./, cls: 'model_not_found' },
  { name: 'own key: bad request', setup: () => { use('openai', base); answer = { status: 400, body: { error: { message: 'unsupported parameter' } } }; }, line: /^OpenAI keeps refusing these messages\./, cls: 'bad_request' },
  { name: 'own key: rate limited', setup: () => { use('openai', base); answer = { status: 429, body: { error: { message: 'Rate limit reached' } } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'rate_limited' },
  { name: 'own key: provider down', setup: () => { use('openai', base); answer = { status: 500, body: { error: { message: 'oops' } } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'server_error' },
  { name: 'own key: a login page in between', setup: () => { use('openai', base); answer = { status: 403, body: '<!doctype html><html>Sign in to the network</html>', type: 'text/html' }; }, line: /^A web page answered instead of OpenAI\./, cls: 'auth' },
  { name: 'own key: provider not reached', setup: () => use('openai', closed), line: /reach the provider\. Check your connection/, cls: 'connection_refused' },
  { name: 'own key: empty answer', setup: () => { use('openai', base); answer = { status: 200, body: { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'length' }] } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'empty_at_limit' },
  { name: 'Ollama: not running', setup: () => use('ollama', closed), line: /^Couldn't reach Ollama/, cls: 'connection_refused' },
  { name: 'Ollama: model not downloaded', setup: () => { use('ollama', base); answer = { status: 404, body: { error: 'model "some-model" not found, try pulling it first' } }; }, line: /^Ollama doesn't have the model picked/, cls: 'model_not_found' },
  { name: 'Sei cloud: playtime used up', setup: () => { useCloud(); answer = { status: 402, body: { error: 'depleted' } }; }, line: /^You've used your allowance for now\./, cls: 'payment_required' },
  { name: 'Sei cloud: server error', setup: () => { useCloud(); answer = { status: 500, body: { error: 'x' } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'server_error' },
  { name: 'Sei cloud: rate limited', setup: () => { useCloud(); answer = { status: 429, body: { error: 'x' } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'rate_limited' },
  // A gateway timeout is an answer: nothing is wrong with the player's connection.
  { name: 'Sei cloud: gateway timeout', setup: () => { useCloud(); answer = { status: 504, body: { error: 'x' } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'timeout' },
  { name: 'Sei cloud: sign-in expired', setup: () => { useCloud(); answer = { status: 401, body: { error: 'invalid_jwt' } }; }, line: /^Sign in to Sei first\.$/, cls: 'auth' },
  // "aborted" is the provider's word here; nobody cancelled anything.
  { name: 'Ollama: gave up by itself', setup: () => { use('ollama', base); answer = { status: 500, body: { error: 'The operation was aborted due to timeout' } }; }, line: /^(Something went wrong\. Try again\.|Your model is taking too long)/, cls: 'timeout' },
  { name: 'Sei cloud: offline', setup: () => { useCloud(); answer = DROPPED; }, line: /^Can't reach Sei right now\. Check your connection/, cls: 'network|connection_refused' },
  { name: 'ChatGPT: usage limit', setup: () => { use('chatgpt'); h.chatgptError = chatgptErr('CHATGPT_USAGE_LIMIT'); }, line: /^You've reached your ChatGPT plan's usage limit\./, cls: 'rate_limited|unknown' },
  { name: 'ChatGPT: signed out', setup: () => { use('chatgpt'); h.chatgptError = chatgptErr('CHATGPT_SIGNED_OUT'); }, line: /^Your ChatGPT sign-in ended\./, cls: 'unknown' },
  { name: 'ChatGPT: not reached', setup: () => { use('chatgpt'); h.chatgptError = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }, line: /^Could not reach ChatGPT\./, cls: 'network' },
];

describe('the first greeting fails', { timeout: 30_000 }, () => {
  for (const c of CASES) {
    it(`${c.name}: the chat says so in one line, and the failure is counted`, async () => {
      c.setup();
      const id = meet();
      await open(id);
      await expectOneLine(id, c.line);
      // Error class and surface only: no text, no key.
      await vi.waitFor(() => expect(h.surfaceError).toHaveBeenCalledTimes(1));
      expect(h.surfaceError).toHaveBeenCalledWith('chat', expect.stringMatching(new RegExp(`^(${c.cls})$`)), id, { turn: 'greeting' });
      // The wall for spent playtime stays the player's own doing, never a popup for opening a chat.
      expect(h.hardStop).not.toHaveBeenCalled();
    });
  }
});

const greeted = (id: string): string[] => rows(id).filter((m) => !isAppRow(m) && m.role === 'companion').map((m) => m.text);
/** Time passing between two openings of the chat. */
function later(ms: number): void {
  const now = Date.now() + ms;
  vi.spyOn(Date, 'now').mockReturnValue(now);
}

/** The provider refused the request (T857): a 200, with or without half a line. */
const refusedWith = (text: string): Answer => ({ status: 200, body: { type: 'message', role: 'assistant', content: text ? [{ type: 'text', text }] : [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, usage: {} } });

describe('the first greeting is refused: her words or the line, never both and never neither', { timeout: 30_000 }, () => {
  for (const half of ['', 'hey Robin, I was just']) {
    it(`${half ? 'half a line' : 'nothing'} came, and the second try works: her words only`, async () => {
      useCloud();
      queue = [refusedWith(half)];
      answer = HELLO.anthropic;
      const id = meet();
      await open(id);
      expect(rows(id).map((m) => m.text)).toEqual([expect.stringMatching(/^hey Robin, there you are/i)]);
      expect(rows(id).some(isAppRow)).toBe(false);
      expect(await onDisk(id)).toHaveLength(1);
      expect(hits).toBe(2);
      // Nobody asked her anything, so nothing about saying no.
      expect(lastBody).toContain('greet them with one short line');
      expect(lastBody).not.toContain('Saying no');
      await vi.waitFor(() => expect(h.surfaceError.mock.calls).toEqual([['chat', 'model_refusal', id, { turn: 'greeting', refusal_category: 'cyber', refusal_retry: 'answered' }]]));
    });

    it(`${half ? 'half a line' : 'nothing'} came, twice: the line only, and Try again greets`, async () => {
      useCloud();
      answer = refusedWith(half);
      const id = meet();
      await open(id);
      await expectOneLine(id, /^Something went wrong\. Try again\.$/);
      expect(greetingAction(greetingRowReason(rows(id)[0].id)!, false)).toBe('retry');
      expect(hits).toBe(2);
      // One event for the greeting, not one more for the line.
      await new Promise((r) => setTimeout(r, 50));
      expect(h.surfaceError.mock.calls).toEqual([['chat', 'model_refusal', id, { turn: 'greeting', refusal_category: 'cyber', refusal_retry: 'refused' }]]);

      answer = HELLO.anthropic;
      await store.getState().retryGreeting(id);
      expect(rows(id).map((m) => m.text)).toEqual([expect.stringMatching(/^hey Robin, there you are/i)]);
      expect(await onDisk(id)).toHaveLength(1);
    });
  }

  it('refused, then the connection goes: the line says so', async () => {
    useCloud();
    queue = [refusedWith('')];
    answer = DROPPED;
    const id = meet();
    await open(id);
    await expectOneLine(id, /^Can't reach Sei right now\./);
  });
});

describe('after the fix she greets', { timeout: 30_000 }, () => {
  afterEach(() => vi.restoreAllMocks());

  const FIXES: Array<[string, () => void, () => void]> = [
    ['Ollama started', () => use('ollama', closed), () => { use('ollama', base); answer = HELLO.ollama; }],
    ['another key', () => { use('openai', base); answer = { status: 401, body: { error: { code: 'invalid_api_key' } } }; }, () => { answer = HELLO.openai; }],
    ['back on Sei', () => { use('openai', base); h.hasKey = false; }, () => { useCloud(); answer = HELLO.anthropic; }],
    ['playtime back', () => { useCloud(); answer = { status: 402, body: {} }; }, () => { answer = HELLO.anthropic; }],
  ];
  const WAYS: Array<[string, (id: string) => Promise<void>]> = [
    ['the button', (id) => store.getState().retryGreeting(id)],
    ['opening the chat again', (id) => { later(60_000); return open(id); }],
  ];
  for (const [fix, broken, fixed] of FIXES) {
    for (const [way, again] of WAYS) {
      it(`${fix}, ${way}: one greeting, saved, and the line is gone`, async () => {
        broken();
        const id = meet();
        await open(id);
        expect(rows(id).map(isAppRow)).toEqual([true]);
        fixed();
        await again(id);
        expect(rows(id)).toHaveLength(1);
        expect(greeted(id)).toHaveLength(1);
        expect(greeted(id)[0]).toMatch(/hey Robin/i);
        expect((await onDisk(id)).map((m) => m.role)).toEqual(['companion']);
        // Never a second one, however often it is asked for.
        const asked = hits;
        await store.getState().retryGreeting(id);
        later(600_000);
        await open(id);
        expect(rows(id)).toHaveLength(1);
        expect(hits).toBe(asked);
        // A restart finds her greeting in the history.
        store.getState().resetForScope();
        await open(id);
        expect(greeted(id)).toHaveLength(1);
        expect(hits).toBe(asked);
      });
    }
  }

  it('coming back to the window asks again for Ollama, not for a refused key', async () => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    use('ollama', base);
    answer = HELLO.ollama;
    // Straight away: the window only lost focus for a moment.
    await store.getState().retryGreeting(id, { onReturn: true });
    expect(greeted(id)).toEqual([]);
    later(10_000);
    await store.getState().retryGreeting(id, { onReturn: true });
    expect(greeted(id)).toHaveLength(1);
    opened.mockClear();
    await store.getState().retryGreeting(id, { onReturn: true });
    expect(opened).not.toHaveBeenCalled();

    // Sei answered with an error: not the player's connection, so no try on return either.
    useCloud();
    answer = { status: 504, body: {} };
    const third = meet();
    await open(third);
    opened.mockClear();
    later(30_000);
    await store.getState().retryGreeting(third, { onReturn: true });
    expect(opened).not.toHaveBeenCalled();

    use('openai', base);
    answer = { status: 401, body: { error: { code: 'invalid_api_key' } } };
    const other = meet();
    await open(other);
    opened.mockClear();
    later(60_000);
    await store.getState().retryGreeting(other, { onReturn: true });
    expect(opened).not.toHaveBeenCalled();
  });

  it('two asks at once are one greeting', async () => {
    use('openai', base);
    answer = { status: 500, body: {} };
    const id = meet();
    await open(id);
    answer = { ...HELLO.openai, delayMs: 60 };
    hits = 0;
    later(60_000);
    await Promise.all([store.getState().retryGreeting(id), open(id), store.getState().retryGreeting(id)]);
    expect(hits).toBe(1);
    expect(rows(id)).toHaveLength(1);
  });
});

describe('called her before trying again', { timeout: 30_000 }, () => {
  afterEach(() => vi.restoreAllMocks());
  /** Dialling stamps it (ipc.ts), whether or not she ever spoke. */
  const dialled = (id: string): void => void h.chars.set(id, { ...h.chars.get(id)!, last_chatted: new Date().toISOString() });

  for (const restart of [false, true]) {
    it(`she still greets${restart ? ', after an app restart too' : ''}`, async () => {
      use('ollama', closed);
      const id = meet();
      await open(id);
      dialled(id);
      if (restart) store.getState().resetForScope();
      use('ollama', base);
      answer = HELLO.ollama;
      await (restart ? open(id) : store.getState().retryGreeting(id));
      expect(greeted(id)).toHaveLength(1);
      expect(rows(id)).toHaveLength(1);
    });
  }

  it('Try again while the call is about to greet: the call goes on and the line waits', async () => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    dialled(id);
    onCallWith(id);
    use('ollama', base);
    answer = { ...HELLO.ollama, delayMs: 80 };
    const call = main.sendVoiceGreetingTurn(id);
    await vi.waitFor(() => expect(hits).toBe(1));
    await store.getState().retryGreeting(id);
    expect(hits).toBe(1);
    expect(rows(id).map(isAppRow)).toEqual([true]);
    expect((await call).map((m) => m.voice)).toEqual([true]);
    // She has spoken: nothing more to ask for once the call is over.
    onCallWith(null);
    await store.getState().retryGreeting(id);
    expect(hits).toBe(1);
    expect(rows(id)).toEqual([]);
  });

  const marked = async (id: string): Promise<boolean> => (await readdir(path.join(dir, 'profiles', 'local', 'memory', id)).catch(() => [] as string[])).includes('.first-greeting-owed');

  it.each([false, true])('a call that was only hung up is not a conversation: she still greets (restart: %s)', async (restart) => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    dialled(id);
    await (await import('./chatStore')).appendMessage(id, { id: 'c1', role: 'system', text: 'You and Sui called for 9 seconds.', ts: Date.now(), event: { kind: 'call', durationMs: 9000 } });
    if (restart) store.getState().resetForScope();
    use('ollama', base);
    answer = HELLO.ollama;
    await (restart ? open(id) : store.getState().retryGreeting(id));
    expect(greeted(id)).toHaveLength(1);
    expect(await marked(id)).toBe(false);
  });

  it('the player wrote first: she owes no greeting any more, also once the chat is cleared', async () => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    expect(await marked(id)).toBe(true);
    use('ollama', base);
    answer = HELLO.ollama;
    await store.getState().send(id, 'hello?', undefined, undefined, { typed: true });
    expect(await marked(id)).toBe(false);
    await (await import('./chatStore')).clear(id);
    store.getState().resetForScope();
    hits = 0;
    await open(id);
    expect(hits).toBe(0);
  });

  it.each(['chat', 'call'])('deleted while her %s greeting fails: her folder stays gone', async (kind) => {
    use('openai', base);
    answer = { status: 401, body: {}, delayMs: 80 };
    const id = meet();
    const asked = kind === 'chat' ? open(id) : main.sendVoiceGreetingTurn(id).catch(() => {});
    await vi.waitFor(() => expect(hits).toBe(1));
    h.chars.delete(id);
    await rm(path.join(dir, 'profiles', 'local', 'memory', id), { recursive: true, force: true });
    await asked;
    expect(await readdir(path.join(dir, 'profiles', 'local', 'memory')).catch(() => [])).not.toContain(id);
    expect(rows(id)).toEqual([]);
  });

  it('never without a failed greeting: a cleared chat stays as it is', async () => {
    use('ollama', base);
    answer = HELLO.ollama;
    const id = meet();
    dialled(id);
    await open(id);
    expect(rows(id)).toEqual([]);
    expect(hits).toBe(0);
  });

  it('not after she greeted and the chat was cleared', async () => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    use('ollama', base);
    answer = HELLO.ollama;
    await store.getState().retryGreeting(id);
    dialled(id);
    await (await import('./chatStore')).clear(id);
    store.getState().resetForScope();
    hits = 0;
    await open(id);
    expect(rows(id)).toEqual([]);
    expect(hits).toBe(0);
  });
});

describe('still broken', { timeout: 30_000 }, () => {
  afterEach(() => vi.restoreAllMocks());

  it('opening the chat again and switching companions: one line each, one try per opening, counted once', async () => {
    use('openai', base);
    answer = { status: 401, body: { error: { code: 'invalid_api_key' } } };
    const [a, b] = [meet(), meet()];
    await open(a);
    await open(b);
    for (let i = 1; i <= 4; i++) {
      later(i * 60_000);
      await open(a);
      await open(b);
      // The same opening asking twice (two parts of the screen load the chat).
      await open(a);
    }
    expect(rows(a)).toHaveLength(1);
    expect(rows(b)).toHaveLength(1);
    expect(hits).toBe(10);
    expect(h.surfaceError).toHaveBeenCalledTimes(2);
    // Nothing asks by itself.
    await new Promise((r) => setTimeout(r, 200));
    expect(hits).toBe(10);
  });

  it('a new reason replaces the old line', async () => {
    use('openai', base);
    h.hasKey = false;
    const id = meet();
    await open(id);
    h.hasKey = true;
    answer = { status: 401, body: { error: { code: 'invalid_api_key' } } };
    await store.getState().retryGreeting(id);
    await expectOneLine(id, /^OpenAI refused your key\./);
  });

  it('a restart in between: nothing was kept, the line comes from the new try', async () => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    store.getState().resetForScope();
    expect(rows(id)).toEqual([]);
    await open(id);
    await expectOneLine(id, /^Couldn't reach Ollama/);
  });

  it('the line is never her last message on Home', async () => {
    use('ollama', closed);
    const id = meet();
    await open(id);
    const at = '../../renderer/src/lib/stores/';
    const { chatPreviewFor } = (await import(/* @vite-ignore */ `${at}useChatStore.ts`)) as ChatStoreModule;
    expect(chatPreviewFor(store.getState(), id)).toBeNull();
  });
});

describe('not a failure', { timeout: 30_000 }, () => {
  it('a slow greeting shows typing, then her line', async () => {
    use('openai', base);
    answer = { ...HELLO.openai, delayMs: 150 };
    const id = meet();
    const p = open(id);
    await vi.waitFor(() => expect(hits).toBe(1));
    expect(store.getState().awaiting[id]).toBe(true);
    expect(rows(id)).toEqual([]);
    await p;
    expect(greeted(id)).toHaveLength(1);
    expect(h.surfaceError).not.toHaveBeenCalled();
  });

  it('a chat with history never greets and shows no line', async () => {
    use('openai', base);
    answer = { status: 401, body: {} };
    const id = meet();
    const { appendMessage } = await import('./chatStore');
    await appendMessage(id, { id: 'u1', role: 'user', text: 'hi', ts: 1 });
    await open(id);
    expect(rows(id).map((m) => m.id)).toEqual(['u1']);
    expect(hits).toBe(0);
  });

  it('typed while she was about to greet: no line, one answer', async () => {
    use('openai', base);
    answer = { ...HELLO.openai, delayMs: 120 };
    const id = meet();
    const p = open(id);
    await vi.waitFor(() => expect(hits).toBe(1));
    const sent = store.getState().send(id, 'hello?', undefined, undefined, { typed: true });
    await p;
    // The greeting was dropped; she is still answering the message.
    expect(store.getState().awaiting[id]).toBe(true);
    await sent;
    expect(rows(id).map((m) => m.role)).toEqual(['user', 'companion']);
    expect(rows(id).some(isAppRow)).toBe(false);
    expect(h.surfaceError).not.toHaveBeenCalled();
  });

  it('typed while a greeting that is going to fail runs: only the message says so', async () => {
    use('openai', base);
    answer = { status: 401, body: { error: { code: 'invalid_api_key' } }, delayMs: 80 };
    const id = meet();
    const p = open(id);
    await vi.waitFor(() => expect(hits).toBe(1));
    await Promise.all([store.getState().send(id, 'hello?', undefined, undefined, { typed: true }), p]);
    expect(rows(id).map((m) => m.role)).toEqual(['user', 'companion']);
    expect(rows(id)[1].id).toMatch(/^local-err-ownkey-refused-/);
  });

  it('typed under the line: the reply takes it away; nothing greets afterwards', async () => {
    use('openai', base);
    answer = { status: 500, body: {} };
    const id = meet();
    await open(id);
    // Fails too: the ordinary line under the message, the first one gone.
    await store.getState().send(id, 'hello?', undefined, undefined, { typed: true });
    expect(rows(id).map((m) => m.role)).toEqual(['user', 'companion']);
    expect(rows(id)[1].id).toMatch(/^local-err-\d+$/);

    const other = meet();
    await open(other);
    answer = { ...HELLO.openai, delayMs: 60 };
    const sent = store.getState().send(other, 'hello?', undefined, undefined, { typed: true });
    // Still there while she thinks: it was true when she could not greet.
    expect(rows(other).map(isAppRow)).toEqual([true, false]);
    await sent;
    expect(rows(other).map((m) => m.role)).toEqual(['user', 'companion']);
    expect(rows(other).some(isAppRow)).toBe(false);
    opened.mockClear();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    await open(other);
    vi.restoreAllMocks();
    expect(opened).not.toHaveBeenCalled();
    // The app's line was never part of what the model reads.
    expect((await onDisk(other)).map((m) => m.role)).toEqual(['user', 'companion']);
  });

  it('the account changed meanwhile, or is changing: nothing is shown', async () => {
    const { beginScopeSwitch, noteScopeChanged } = await import('../profile/scopeBarrier');
    use('openai', base);
    answer = { status: 401, body: {}, delayMs: 60 };
    const id = meet();
    const p = open(id);
    await vi.waitFor(() => expect(hits).toBe(1));
    noteScopeChanged();
    await p;
    expect(rows(id)).toEqual([]);

    const release = beginScopeSwitch();
    const other = meet();
    await open(other);
    release();
    expect(rows(other)).toEqual([]);
    expect(store.getState().awaiting[other]).toBe(false);
    expect(h.surfaceError).not.toHaveBeenCalled();
  });
});

describe('the guided first moment', { timeout: 30_000 }, () => {
  it('a greeting that works on the second try still brings the card; the failure is counted once', async () => {
    const at = '../../renderer/src/lib/stores/';
    const { useFirstMomentStore: fm } = (await import(/* @vite-ignore */ `${at}useFirstMomentStore.ts`)) as { useFirstMomentStore: StoreOf<FirstMomentStoreState> };
    const track = (globalThis as unknown as { window: { sei: { track: ReturnType<typeof vi.fn> } } }).window.sei.track;
    track.mockClear();
    use('ollama', closed);
    const id = meet();
    fm.getState().arm(id);
    await open(id);
    expect(fm.getState().status).toBe('failed');
    await store.getState().retryGreeting(id);
    expect(fm.getState().status).toBe('failed');
    use('ollama', base);
    answer = HELLO.ollama;
    await store.getState().retryGreeting(id);
    expect(fm.getState().status).toBe('ready');
    expect(opened.mock.lastCall?.[1]).toMatchObject({ firstMoment: { primary: expect.any(String) } });
    expect(track.mock.calls.filter((c) => c[0] === 'first_moment_fallback')).toEqual([['first_moment_fallback', { reason: 'greeting_failed' }]]);
    fm.getState().markShown();
    expect(track).toHaveBeenCalledWith('first_moment_shown', expect.objectContaining({ after_fallback: true }));
    await store.getState().send(id, 'hi', undefined, undefined, { spoken: true });
    expect(track).toHaveBeenCalledWith('first_moment_action', expect.objectContaining({ action: 'typed', input: 'spoken' }));
    fm.getState().reset();
  });
});

/** T864: she answers the phone, and that greeting fails. As index.ts greetVoiceCall runs it. */
describe('the call greeting fails', { timeout: 30_000 }, () => {
  async function dial(id: string): Promise<ChatMessage[]> {
    const { greetingNotice } = await import('./greetingFailure');
    try {
      return await main.sendVoiceGreetingTurn(id);
    } catch (err) {
      const notice = greetingNotice(err);
      if (notice) push({ characterId: id, message: structuredClone(notice) });
      return [];
    }
  }
  const refused: Answer = { status: 401, body: { error: { code: 'invalid_api_key' } } };
  const VOICE: Array<{ name: string; setup: () => void; line: RegExp; cls: string }> = [
    { name: 'Ollama off', setup: () => use('ollama', closed), line: /^Couldn't reach Ollama/, cls: 'connection_refused' },
    { name: 'key refused', setup: () => { use('openai', base); answer = refused; }, line: /^OpenAI refused your key\./, cls: 'auth' },
    { name: 'no key', setup: () => { use('openai', base); h.hasKey = false; }, line: /no key is saved yet/, cls: 'no_api_key' },
    { name: 'empty answer', setup: () => { use('openai', base); answer = { status: 200, body: { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] } }; }, line: /^Something went wrong\. Try again\.$/, cls: 'empty_reply' },
    { name: 'gave up by itself', setup: () => { use('ollama', base); answer = { status: 500, body: { error: 'The operation was aborted due to timeout' } }; }, line: /^(Something went wrong|Your model is taking too long)/, cls: 'timeout' },
    { name: 'Sei server error', setup: () => { useCloud(); answer = { status: 500, body: {} }; }, line: /^Something went wrong\. Try again\.$/, cls: 'server_error' },
  ];
  for (const c of VOICE) {
    it(`${c.name}: one line on the call, until she speaks; counted as a call`, async () => {
      c.setup();
      const id = meet();
      onCallWith(id);
      expect(await dial(id)).toEqual([]);
      expect(onCallNotice.mock.calls).toEqual([[id, expect.stringMatching(c.line), { untilSpoken: true }]]);
      // Only there: the thread and the disk keep nothing.
      expect(rows(id)).toEqual([]);
      expect(await onDisk(id)).toEqual([]);
      await vi.waitFor(() => expect(h.surfaceError).toHaveBeenCalledTimes(1));
      expect(h.surfaceError).toHaveBeenCalledWith('voice', c.cls, id, { turn: 'greeting' });
      expect(h.hardStop).not.toHaveBeenCalled();
    });
  }

  it('refused twice: one line on the call, counted once; refused once: her words only', async () => {
    useCloud();
    answer = refusedWith('hey Robin, I was');
    const id = meet();
    onCallWith(id);
    expect(await dial(id)).toEqual([]);
    expect(onCallNotice.mock.calls).toEqual([[id, expect.stringMatching(/^Something went wrong\. Try again\.$/), { untilSpoken: true }]]);
    expect(await onDisk(id)).toEqual([]);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.surfaceError.mock.calls).toEqual([['voice', 'model_refusal', id, { turn: 'greeting', refusal_category: 'cyber', refusal_retry: 'refused' }]]);

    onCallNotice.mockClear();
    queue = [refusedWith('')];
    answer = HELLO.anthropic;
    expect((await dial(id)).map((m) => m.text)).toEqual([expect.stringMatching(/hey Robin/i)]);
    expect(onCallNotice).not.toHaveBeenCalled();
  });

  it('playtime used up: the screen for that, and no line on top', async () => {
    useCloud();
    answer = { status: 402, body: {} };
    const id = meet();
    onCallWith(id);
    await dial(id);
    await vi.waitFor(() => expect(h.hardStop).toHaveBeenCalledTimes(1));
    expect(onCallNotice).not.toHaveBeenCalled();
  });

  it('the player spoke first: nothing', async () => {
    use('openai', base);
    answer = { ...refused, delayMs: 80 };
    const id = meet();
    onCallWith(id);
    const call = dial(id);
    await vi.waitFor(() => expect(hits).toBe(1));
    const said = main.sendChatMessage({ characterId: id, text: 'hi', voiceCall: true } as never, { getLanState: () => ({ kind: 'closed' }), summon: async () => {} } as never).catch(() => {});
    await call;
    expect(onCallNotice).not.toHaveBeenCalled();
    await said;
  });

  it('works: her line, no notice', async () => {
    use('openai', base);
    answer = HELLO.openai;
    const id = meet();
    onCallWith(id);
    expect((await dial(id)).map((m) => m.text)).toEqual([expect.stringMatching(/hey Robin/i)]);
    expect(onCallNotice).not.toHaveBeenCalled();
    expect(h.surfaceError).not.toHaveBeenCalled();
  });

  it('she only noted something down: the call works, so no notice and no error', async () => {
    use('openai', base);
    answer = { status: 200, body: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'remember', arguments: '{"text":"Robin called"}' } }] }, finish_reason: 'tool_calls' }] } };
    const id = meet();
    onCallWith(id);
    expect(await dial(id)).toEqual([]);
    expect(hits).toBeGreaterThan(0);
    expect(onCallNotice).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.surfaceError).not.toHaveBeenCalled();
  });

  it('called before the chat was ever opened: the chat still gets its greeting', async () => {
    use('ollama', closed);
    const id = meet();
    onCallWith(id);
    await dial(id);
    h.chars.set(id, { ...h.chars.get(id)!, last_chatted: new Date().toISOString() });
    onCallWith(null);
    use('ollama', base);
    answer = HELLO.ollama;
    await open(id);
    expect(greeted(id)).toHaveLength(1);
  });
});
