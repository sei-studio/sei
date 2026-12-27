/**
 * T823: a player whose own AI key does not work is always told what is wrong.
 * Every failed message ends with a visible reason under it, one line at a time
 * (never a wall of the same line), and the failures that do not clear by
 * themselves carry the row id ChatScreen puts "Switch to Sei" under.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ChatMessage } from '@shared/ipc';

let pushHandler: (e: { characterId: string; message: ChatMessage }) => void;
let fail: () => Error | null;
let now = 1_000_000;
const ipcError = (inner: string): Error => new Error(`Error invoking remote method 'chat:send': Error: ${inner}`);
const GENERIC = "sorry, i couldn't reply just now. try again in a moment?";

beforeEach(() => {
  vi.resetModules();
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  pushHandler = () => {};
  fail = () => null;
  (globalThis as unknown as { window: unknown }).window = {
    setTimeout: () => 0,
    sei: {
      getCharacter: async () => null,
      onChatMessage: (fn: typeof pushHandler) => {
        pushHandler = fn;
        return () => {};
      },
      chatSend: vi.fn(async () => {
        const err = fail();
        if (err) throw err;
        return { replies: [{ id: `r${now}`, role: 'companion', text: 'hey', ts: now }], launch: false };
      }),
    },
  };
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function loadStore() {
  const mod = await import('./useChatStore');
  const { useUiStore } = await import('./useUiStore');
  useUiStore.setState({ realisticTyping: false });
  return mod.useChatStore;
}
type Store = Awaited<ReturnType<typeof loadStore>>;
const rows = (s: Store, id = 'c1'): ChatMessage[] => s.getState().messages[id] ?? [];
const said = (s: Store, id = 'c1'): string[] => rows(s, id).filter((m) => m.role === 'companion').map((m) => m.text);
/** Says something, and returns the row standing right under it afterwards. */
async function say(s: Store, text: string, id = 'c1'): Promise<ChatMessage> {
  now += 60_000;
  await s.getState().send(id, text);
  expect(s.getState().awaiting[id]).toBe(false);
  return rows(s, id).at(-1)!;
}
const offersSei = (m: ChatMessage): boolean => m.id.startsWith('local-err-ownkey-');

const LASTING: Array<[string, string, RegExp]> = [
  ['no key saved', 'LOCAL_NO_API_KEY: Local mode is on but no API key is saved.', /no (API )?key is saved/],
  ['no credit', 'BYOK_QUOTA[openai]: Your API key is out of quota or credits.', /^Your OpenAI key is out of quota or credits\./],
  ['refused key', 'OWN_KEY_FAILED[openai:refused]: openai API 401: {"error":{}}', /^OpenAI refused your key\./],
  ['model missing', 'MODEL_NOT_FOUND[gemini]: The model picked in Playtime is not available.', /^The model picked in Playtime isn't available\./],
  ['a web page in between', 'OWN_KEY_FAILED[openai:web_page]: openai API 403: <html>', /^A web page answered instead of OpenAI\./],
  ['not found', 'OWN_KEY_FAILED[openrouter:not_found]: openrouter API 404: {}', /^OpenRouter can't answer with the model picked in Playtime\./],
  // Chat on an own Anthropic key always runs the companion model, so picking another one changes nothing.
  ['model not allowed, Anthropic', 'OWN_KEY_FAILED[anthropic:not_found]: 403 {}', /^Your Anthropic key can't use Claude Haiku 5\.5, the model chat runs on\. Allow it in your Anthropic console, or switch to Sei in Playtime\.$/],
  ['model missing, Anthropic', 'MODEL_NOT_FOUND[anthropic]: The model picked in Playtime is not available.', /^Your Anthropic key can't use Claude Haiku 5\.5/],
  ['Ollama is off', 'OLLAMA_UNREACHABLE: http://localhost:11434', /can't reach Ollama/],
];

describe('failures that do not clear by themselves', { timeout: 30_000 }, () => {
  for (const [name, message, line] of LASTING) {
    it(`${name}: every message ends with the reason under it, once, with the way back`, async () => {
      fail = () => ipcError(message);
      const s = await loadStore();
      for (const text of ['hello?', 'you there?', 'hello??']) {
        const last = await say(s, text);
        expect(last.text).toMatch(line);
        expect(last.text).not.toMatch(/\u2014/);
        expect(offersSei(last)).toBe(true);
      }
      // One line, not a wall of three. The player's own messages all stay.
      expect(said(s)).toHaveLength(1);
      expect(rows(s).filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['hello?', 'you there?', 'hello??']);
    });
  }

  it('the Haiku name in the Anthropic line is the model chat runs on', async () => {
    const { COMPANION_MODEL } = await import('@shared/llmCatalog');
    expect(COMPANION_MODEL).toBe('claude-haiku-5-5');
  });

  it('our own rows cannot be replied to, so their text never reaches the model as her words', async () => {
    const { isAppRow } = await import('./useChatStore');
    const s = await loadStore();
    for (const message of ['BYOK_QUOTA[openai]: x', 'fetch failed', 'CLOUD_CREDITS_DEPLETED']) {
      fail = () => ipcError(message);
      expect(isAppRow(await say(s, 'hi'))).toBe(true);
    }
    fail = () => null;
    expect(isAppRow(await say(s, 'hi'))).toBe(false);
    expect(isAppRow(rows(s).find((m) => m.role === 'user')!)).toBe(false);
  });

  it('a new reason replaces the old line, and a reply after the fix is untouched', async () => {
    const s = await loadStore();
    fail = () => ipcError('BYOK_QUOTA[openai]: x');
    await say(s, 'one');
    fail = () => ipcError('OWN_KEY_FAILED[openai:refused]: x');
    expect((await say(s, 'two')).text).toMatch(/refused your key/);
    expect(said(s)).toHaveLength(1);
    fail = () => null;
    expect((await say(s, 'three')).text).toBe('hey');
  });

  it('each character keeps its own line', async () => {
    fail = () => ipcError('BYOK_QUOTA[openai]: x');
    const s = await loadStore();
    await say(s, 'hi', 'c1');
    await say(s, 'hi', 'c2');
    expect(said(s, 'c1')).toHaveLength(1);
    expect(said(s, 'c2')).toHaveLength(1);
  });

  it('on a call: the reason is the status line, no "Reconnecting" loop', async () => {
    const { registerVoiceHooks } = await import('../voice/voiceBridge');
    const onTurnFailed = vi.fn(() => true);
    const onCallNotice = vi.fn();
    registerVoiceHooks({
      isCallActive: () => true,
      onRemoteEndCall: () => {},
      onTurnFailed,
      onCompanionText: () => {},
      onPlayerText: () => {},
      voicePeersFor: () => [],
      onCallNotice,
    });
    const s = await loadStore();
    for (const [, message, line] of LASTING) {
      fail = () => ipcError(message);
      await say(s, 'hello?');
      // Gone again once she speaks: the key works.
      expect(onCallNotice.mock.lastCall).toEqual(['c1', expect.stringMatching(line), { untilSpoken: true }]);
    }
    expect(onTurnFailed).not.toHaveBeenCalled();
  });

  it('screen sharing: a failed look is not a new line each time, but a message after it is answered', async () => {
    const s = await loadStore();
    const notice = (id: string): ChatMessage =>
      ({ id, role: 'companion', text: 'x', ts: 0, notice: { code: 'BACKSEAT_FAILED', reason: 'auth' } }) as ChatMessage;
    pushHandler({ characterId: 'c1', message: notice('n1') });
    pushHandler({ characterId: 'c1', message: notice('n2') });
    expect(said(s)).toHaveLength(1);
    fail = () => ipcError('OWN_KEY_FAILED[openai:refused]: x');
    expect((await say(s, 'hello?')).text).toMatch(/refused your key/);
    expect(said(s)).toHaveLength(1);
    // The loop answers the player's typed line itself while she watches.
    s.setState({ messages: { c1: [...rows(s), { id: 'u9', role: 'user', text: 'and now?', ts: now }] } });
    pushHandler({ characterId: 'c1', message: notice('n3') });
    expect(rows(s).at(-1)!.role).toBe('companion');
    expect(said(s)).toHaveLength(1);
  });
});

describe('failures that clear by themselves', { timeout: 30_000 }, () => {
  it.each(['openai API 500: x', 'fetch failed'])('%s: try again, no button', async (message) => {
    fail = () => ipcError(message);
    const s = await loadStore();
    for (let i = 0; i < 4; i += 1) {
      const last = await say(s, 'hello?');
      expect(last.text).toBe(GENERIC);
      expect(offersSei(last)).toBe(false);
    }
  });

  it.each([
    ['rate_limited', /^OpenAI keeps limiting your key\./],
    ['server_error', /^OpenAI keeps having problems\./],
    ['timeout', /took too long/],
  ])('%s: "try again" at first, the cause and the way back from the third in a row', async (reason, line) => {
    fail = () => ipcError(`OWN_KEY_FAILED[openai:${reason}]: x`);
    const s = await loadStore();
    for (const _ of [1, 2]) expect(offersSei(await say(s, 'hello?'))).toBe(false);
    const third = await say(s, 'hello?');
    expect(third.text).toMatch(line);
    expect(offersSei(third)).toBe(true);
    // One answer in between starts the count again.
    fail = () => null;
    await say(s, 'hello?');
    fail = () => ipcError(`OWN_KEY_FAILED[openai:${reason}]: x`);
    expect(offersSei(await say(s, 'hello?'))).toBe(false);
  });

  it('a refused request is "try again" once, then named', async () => {
    fail = () => ipcError('OWN_KEY_FAILED[mistral:bad_request]: x');
    const s = await loadStore();
    expect((await say(s, 'hello?')).text).toBe(GENERIC);
    const second = await say(s, 'hello?');
    expect(second.text).toMatch(/^Mistral keeps refusing these messages\./);
    expect(offersSei(second)).toBe(true);
    fail = () => ipcError('OWN_KEY_FAILED[anthropic:bad_request]: x');
    await say(s, 'hello?', 'c2');
    expect((await say(s, 'hello?', 'c2')).text).toBe(
      'Anthropic keeps refusing these messages. Try again later, or switch to Sei in Playtime.',
    );
  });
});

describe('out of Sei playtime (cloud)', { timeout: 30_000 }, () => {
  it('says so with the reset, not "try again in a moment"', async () => {
    fail = () => ipcError('CLOUD_CREDITS_DEPLETED: 402');
    const s = await loadStore();
    const { useCreditsStore } = await import('./useCreditsStore');
    useCreditsStore.setState({ plan: 'free', resets_at: new Date(now + 3 * 86_400_000).toISOString() } as never);
    for (const text of ['hi', 'hello?']) {
      const last = await say(s, text);
      expect(last.text).toMatch(/used your allowance/);
      expect(last.text).toMatch(/resets/);
      expect(offersSei(last)).toBe(false);
    }
    expect(said(s)).toHaveLength(1);
  });
});
