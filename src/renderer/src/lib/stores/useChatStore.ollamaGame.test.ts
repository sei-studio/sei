/**
 * 261231 (T891): a model on the player's computer that cannot keep up with a
 * game is told in the chat, as the standing own-key row ("Switch to Sei" sits
 * under it), and on a live call as its status line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@shared/ipc';

let push: (e: { characterId: string; message: ChatMessage }) => void;
beforeEach(() => {
  vi.resetModules();
  push = () => {};
  vi.stubGlobal('window', {
    sei: {
      onChatMessage: (cb: typeof push) => { push = cb; return () => {}; },
      track: () => {},
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const notice = (n: number, reason: string, seconds?: number): ChatMessage =>
  ({ id: `local-err-ollama-${n}`, role: 'companion', text: reason, ts: n, notice: { code: 'OLLAMA_GAME', reason, ...(seconds ? { seconds } : {}) } }) as ChatMessage;

describe('OLLAMA_GAME notice', { timeout: 30_000 }, () => {
  it('stands once in the thread, with the way back to Sei', async () => {
    const { useChatStore, ownKeyRowReason } = await import('./useChatStore');
    push({ characterId: 'c1', message: notice(1, 'unfinished') });
    push({ characterId: 'c1', message: notice(2, 'slow', 41) });
    const rows = useChatStore.getState().messages.c1;
    expect(rows.map((m) => m.text)).toEqual([
      "Your Ollama model is slow in games: one answer takes about 40 seconds. Pick a smaller model in Playtime, or switch to Sei.",
    ]);
    expect(ownKeyRowReason(rows[0].id)).toBe('ollama_slow');
  });

  it('still loading: said without the button, and gone when there is more to say', async () => {
    const { useChatStore, ownKeyRowReason } = await import('./useChatStore');
    push({ characterId: 'c1', message: notice(1, 'loading') });
    const [row] = useChatStore.getState().messages.c1;
    expect(row.text).toBe('Your Ollama model is still loading. The first answer can take a minute.');
    expect(ownKeyRowReason(row.id)).toBeNull();
    push({ characterId: 'c1', message: notice(2, 'unfinished') });
    expect(useChatStore.getState().messages.c1).toHaveLength(1);
  });

  it('still loading: gone when she has answered, in the game or in the app', async () => {
    const { useChatStore } = await import('./useChatStore');
    const rows = () => useChatStore.getState().messages.c1.map((m) => m.text);
    push({ characterId: 'c1', message: notice(1, 'loading') });
    push({ characterId: 'c1', message: notice(2, 'answered') });
    expect(rows()).toEqual([]);
    push({ characterId: 'c1', message: notice(3, 'loading') });
    push({ characterId: 'c1', message: { id: 'm1', role: 'companion', text: 'hey', ts: 4 } });
    await vi.waitFor(() => expect(rows()).toEqual(['hey']), { timeout: 5000 });
    // Every other row stays.
    push({ characterId: 'c1', message: notice(5, 'unfinished') });
    push({ characterId: 'c1', message: notice(6, 'answered') });
    expect(rows()).toHaveLength(2);
  });

  it('is the status line of a live call until she speaks', async () => {
    const { registerVoiceHooks } = await import('../voice/voiceBridge');
    const onCallNotice = vi.fn();
    registerVoiceHooks({
      isCallActive: () => true, onRemoteEndCall: () => {}, onTurnFailed: () => false, onCompanionText: () => {},
      onPlayerText: () => {}, voicePeersFor: () => [], onCallNotice,
    });
    await import('./useChatStore');
    push({ characterId: 'c1', message: notice(1, 'unfinished') });
    expect(onCallNotice).toHaveBeenCalledWith('c1', expect.stringMatching(/^Your Ollama model hasn't finished answering/), { untilSpoken: true });
  });
});
