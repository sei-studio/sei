/**
 * 261220 (T727): an own key out of quota / credits. Every turn fails the same
 * way, so the line ("Your Gemini key is out of quota or credits. ...") stands
 * once per character under the newest message (T823); on a live call
 * it is the call's status line instead of a "Reconnecting…" retry loop; a
 * backseat notice push is the same line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ChatMessage } from '@shared/ipc';

let pushHandler: (e: { characterId: string; message: ChatMessage }) => void;
const ipcError = (inner: string): Error => new Error(`Error invoking remote method 'chat:send': ${inner}`);
const GEMINI_QUOTA = ipcError('Error: BYOK_QUOTA[gemini]: Your API key is out of quota or credits.');
const GEMINI_LINE =
  'Your Gemini key is out of quota or credits. Check your Gemini plan and billing, or switch to Sei in Playtime.';

let now = 1_000_000;

beforeEach(() => {
  vi.resetModules();
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  pushHandler = () => {};
  (globalThis as unknown as { window: unknown }).window = {
    sei: {
      onChatMessage: (fn: typeof pushHandler) => {
        pushHandler = fn;
        return () => {};
      },
      chatSend: vi.fn(async () => {
        throw GEMINI_QUOTA;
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

const companionTexts = (list: ChatMessage[] | undefined): string[] =>
  (list ?? []).filter((m) => m.role === 'companion').map((m) => m.text);

// The first test cold-imports the chat store (over 5 s on a loaded machine).
describe('own-key quota line (T727)', { timeout: 30_000 }, () => {
  it('names the provider, translated, in the chat failure line', async () => {
    const { chatFailureLine } = await import('./useChatStore');
    expect(chatFailureLine(GEMINI_QUOTA)).toBe(GEMINI_LINE);
    expect(chatFailureLine(ipcError('Error: BYOK_QUOTA[unknown]: x'))).toMatch(/^Your API key is out of quota or credits\./);
    expect(chatFailureLine(GEMINI_QUOTA)).not.toMatch(/—/);
  });

  it('on a live call: becomes the call status line, no retry loop', async () => {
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
    const store = await loadStore();
    await store.getState().send('c1', 'hello?');
    await store.getState().send('c1', 'hello?');
    expect(onTurnFailed).not.toHaveBeenCalled();
    // The status line is set on every failure (it is one state, not a row).
    expect(onCallNotice).toHaveBeenCalledTimes(2);
    expect(onCallNotice).toHaveBeenCalledWith('c1', GEMINI_LINE, { untilSpoken: true });
    expect(companionTexts(store.getState().messages.c1)).toEqual([GEMINI_LINE]);
  });

  it('a backseat notice push is translated, and is the same standing line', async () => {
    const store = await loadStore();
    const notice = (id: string): ChatMessage => ({
      id,
      role: 'companion',
      text: 'Your API key is out of quota or credits.',
      ts: 0,
      notice: { code: 'BYOK_QUOTA', provider: 'openai' },
    });
    pushHandler({ characterId: 'c1', message: notice('n1') });
    pushHandler({ characterId: 'c1', message: notice('n2') });
    expect(companionTexts(store.getState().messages.c1)).toEqual([
      'Your OpenAI key is out of quota or credits. Check your OpenAI plan and billing, or switch to Sei in Playtime.',
    ]);
    // A chat turn right after moves it under the new message.
    (window as unknown as { sei: { chatSend: unknown } }).sei.chatSend = vi.fn(async () => {
      throw ipcError('Error: BYOK_QUOTA[openai]: x');
    });
    await store.getState().send('c1', 'hi');
    expect(companionTexts(store.getState().messages.c1)).toHaveLength(1);
  });
});
