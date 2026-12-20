/**
 * 261220 (T730): a backseat look that failed for a reason the player can fix
 * arrives as a BACKSEAT_FAILED notice row. It becomes one translated line in
 * the thread (once per window per character and reason) and the live call's
 * status line, which clears when she speaks again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ChatMessage } from '@shared/ipc';

let pushHandler: (e: { characterId: string; message: ChatMessage }) => void;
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

const notice = (id: string, reason: string): ChatMessage =>
  ({ id, role: 'companion', text: reason, ts: 0, notice: { code: 'BACKSEAT_FAILED', reason } }) as ChatMessage;

const companionTexts = (list: ChatMessage[] | undefined): string[] =>
  (list ?? []).filter((m) => m.role === 'companion').map((m) => m.text);

const NO_KEY = "Your companion can't see your screen: no API key is saved. Add one in Playtime, or switch to Sei.";

// The first test cold-imports the chat store (over 5 s on a loaded machine).
describe('backseat failure notice (T730)', { timeout: 30_000 }, () => {
  it('turns the reason into its line, once per window per reason', async () => {
    const store = await loadStore();
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-1', 'no_api_key') });
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-2', 'no_api_key') });
    expect(companionTexts(store.getState().messages.c1)).toEqual([NO_KEY]);
    // A different reason is its own line.
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-3', 'ollama_unreachable') });
    expect(companionTexts(store.getState().messages.c1)).toEqual([
      NO_KEY,
      "Sei can't reach Ollama. Start the Ollama app, then share your screen again.",
    ]);
    // After the window it is shown again.
    now += 10 * 60_000;
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-4', 'no_api_key') });
    expect(companionTexts(store.getState().messages.c1)).toEqual([
      NO_KEY,
      "Sei can't reach Ollama. Start the Ollama app, then share your screen again.",
      NO_KEY,
    ]);
  });

  it('drops an unknown reason instead of showing raw text', async () => {
    const store = await loadStore();
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-1', 'something_new') });
    expect(companionTexts(store.getState().messages.c1)).toEqual([]);
  });

  it('is the call status line until she speaks, every time it arrives', async () => {
    const { registerVoiceHooks } = await import('../voice/voiceBridge');
    const onCallNotice = vi.fn();
    registerVoiceHooks({
      isCallActive: () => true,
      onRemoteEndCall: () => {},
      onTurnFailed: () => false,
      onCompanionText: () => {},
      onPlayerText: () => {},
      voicePeersFor: () => [],
      onCallNotice,
    });
    await loadStore();
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-1', 'no_vision') });
    pushHandler({ characterId: 'c1', message: notice('local-err-backseat-2', 'no_vision') });
    expect(onCallNotice).toHaveBeenCalledTimes(2);
    expect(onCallNotice).toHaveBeenCalledWith(
      'c1',
      "Your current model can't see images, so it can't watch your screen. Pick a model with vision in Playtime.",
      { untilSpoken: true },
    );
  });
});
