/**
 * 261221 (T759): the picked model is missing or retired (Google's 404 "no
 * longer available to new users" for gemini-2.5-flash, OpenAI
 * model_not_found). Main tags it MODEL_NOT_FOUND[<kind>]. Every retry asks for
 * the same model, so: one plain "pick another model" line, and on a live
 * call no "Reconnecting…" retry loop (it used to send 4 requests per line).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ChatMessage } from '@shared/ipc';

const ipcError = (inner: string): Error => new Error(`Error invoking remote method 'chat:send': ${inner}`);
const MODEL_GONE = ipcError('Error: MODEL_NOT_FOUND[gemini]: The model picked in Playtime is not available.');
const LINE = "The model picked in Playtime isn't available. Pick another model there.";

let now = 1_000_000;
let chatSend: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  chatSend = vi.fn(async () => {
    throw MODEL_GONE;
  });
  (globalThis as unknown as { window: unknown }).window = {
    sei: { onChatMessage: () => () => {}, chatSend },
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

async function registerCall() {
  const { registerVoiceHooks } = await import('../voice/voiceBridge');
  const onTurnFailed = vi.fn((_id: string) => true);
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
  return { onTurnFailed, onCallNotice };
}

describe('model unavailable line (T759)', { timeout: 30_000 }, () => {
  it('is the chat failure line, with no em dash', async () => {
    const { chatFailureLine } = await import('./useChatStore');
    expect(chatFailureLine(MODEL_GONE)).toBe(LINE);
    expect(chatFailureLine(MODEL_GONE)).not.toMatch(/—/);
    // An untagged error keeps the generic line.
    expect(chatFailureLine(new Error('gemini API 500: boom'))).toMatch(/^sorry, i couldn't reply/);
  });

  it('typed chat: one line, under the newest message, typing indicator cleared', async () => {
    const store = await loadStore();
    await store.getState().send('c1', 'hello?');
    expect(companionTexts(store.getState().messages.c1)).toEqual([LINE]);
    expect(store.getState().awaiting.c1).toBe(false);
    now += 60_000;
    await store.getState().send('c1', 'hello??');
    expect(companionTexts(store.getState().messages.c1)).toEqual([LINE]);
    expect(store.getState().messages.c1.at(-1)!.text).toBe(LINE);
    expect(store.getState().awaiting.c1).toBe(false);
  });

  it('on a live call: the call status line, and the voice retry loop is NOT asked to retry', async () => {
    const { onTurnFailed, onCallNotice } = await registerCall();
    const store = await loadStore();
    await store.getState().send('c1', 'hello?');
    expect(onTurnFailed).not.toHaveBeenCalled();
    expect(onCallNotice).toHaveBeenCalledWith('c1', LINE, { untilSpoken: true });
    expect(chatSend).toHaveBeenCalledTimes(1);
  });

  it('contrast: a generic failure on a call still hands the turn to the retry loop', async () => {
    chatSend.mockImplementation(async () => {
      throw ipcError('Error: gemini API 500: internal');
    });
    const { onTurnFailed } = await registerCall();
    const store = await loadStore();
    await store.getState().send('c1', 'hello?');
    expect(onTurnFailed).toHaveBeenCalled();
    expect(onTurnFailed.mock.calls[0][0]).toBe('c1');
  });
});
