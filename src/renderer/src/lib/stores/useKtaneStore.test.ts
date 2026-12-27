/** useKtaneStore (261227): what the player reads when a bomb session cannot start. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

let ktaneStart: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  ktaneStart = vi.fn();
  (globalThis as unknown as { window: unknown }).window = { sei: { ktaneStart, onKtaneState: () => () => {} } };
});

describe('useKtaneStore.start', () => {
  it('asks to stop the share when main refuses because the screen is shared', async () => {
    const { useKtaneStore } = await import('./useKtaneStore');
    ktaneStart.mockRejectedValueOnce(new Error("Error invoking remote method 'ktane:start': Error: KTANE_SCREEN_SHARED"));
    await expect(useKtaneStore.getState().start('sui', 'panel', true)).resolves.toBe(false);
    expect(useKtaneStore.getState().error.sui).toBe('Stop sharing your screen first. The expert is not supposed to see the bomb.');
  }, 30_000);
});
