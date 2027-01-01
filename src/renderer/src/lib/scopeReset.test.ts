/**
 * resetAccountScopedState (260926): what app:scope-changed clears in the
 * renderer so nothing one account read shows to the next.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  (globalThis as unknown as { window: unknown }).window = {
    sei: { onChatMessage: () => () => {} },
  };
});

describe('resetAccountScopedState', () => {
  it('clears transcripts, avatar manifests, bot logs, deleted ids, feedback drafts and a pending first moment', async () => {
    const { useChatStore } = await import('./stores/useChatStore');
    const { useAvatarStore } = await import('./stores/useAvatarStore');
    const { useDataStore } = await import('./stores/useDataStore');
    const drafts = await import('./feedbackDraft');
    const { resetAccountScopedState } = await import('./scopeReset');

    useChatStore.setState({
      messages: { sui: [{ id: 'm1', role: 'user', text: 'private', ts: 0 }] },
      loaded: { sui: true },
    });
    useAvatarStore.getState().setManifest('sui', { name: 'model' } as never);
    useDataStore.setState({
      logs: [{ line: 'sui said private' } as never],
      recentlyDeletedIds: new Set(['sui']),
    });
    drafts.setFeedbackDraft('bug', 'my unsent words');
    const { useFirstMomentStore } = await import('./stores/useFirstMomentStore');
    useFirstMomentStore.getState().arm('sui');

    resetAccountScopedState();

    expect(useChatStore.getState().messages).toEqual({});
    expect(useChatStore.getState().loaded).toEqual({});
    expect(useAvatarStore.getState().manifests).toEqual({});
    expect(useDataStore.getState().logs).toEqual([]);
    expect(useDataStore.getState().recentlyDeletedIds.size).toBe(0);
    expect(drafts.getFeedbackDraft('bug')).toBe('');
    expect(useFirstMomentStore.getState().status).toBeNull();
  });

  it('an avatar fetch begun for the old account does not land after the reset', async () => {
    let release: (m: unknown) => void = () => {};
    const w = globalThis as unknown as { window: { sei: Record<string, unknown> } };
    w.window.sei.avatarGet = vi.fn(() => new Promise((r) => (release = r)));
    const { useAvatarStore } = await import('./stores/useAvatarStore');
    const { resetAccountScopedState } = await import('./scopeReset');
    useAvatarStore.getState().ensure('sui');
    resetAccountScopedState();
    release({ name: 'account-a-model' });
    await new Promise((r) => setTimeout(r, 0));
    expect(useAvatarStore.getState().manifests).toEqual({});
  });

  it('ends the live surfaces: hangs up, stops the share, clears the games, leaves the chat', async () => {
    const { useVoiceStore } = await import('./stores/useVoiceStore');
    const { useBackseatStore } = await import('./stores/useBackseatStore');
    const { useChessStore } = await import('./stores/useChessStore');
    const { useDrawStore } = await import('./stores/useDrawStore');
    const { useConnect4Store } = await import('./stores/useConnect4Store');
    const { useBattleshipStore } = await import('./stores/useBattleshipStore');
    const { useUiStore } = await import('./stores/useUiStore');
    const { resetAccountScopedState } = await import('./scopeReset');

    const endCall = vi.fn();
    useVoiceStore.setState({ status: 'live', participants: ['sui'] as never, endCall } as never);
    useBackseatStore.setState({ active: { sui: true } as never, sharingFor: 'sui', starting: true });
    useChessStore.setState({ games: { sui: { status: 'active' } as never }, panelIntent: { sui: true } as never });
    useDrawStore.setState({ games: { sui: { phase: 'drawing' } as never } });
    useConnect4Store.setState({ games: { sui: { status: 'ended' } as never }, panelIntent: { sui: true } as never });
    useBattleshipStore.setState({ games: { sui: { status: 'ended' } as never }, panelIntent: { sui: true } as never });
    useUiStore.getState().navigate({ kind: 'chat', characterId: 'sui' });
    useUiStore.getState().setGameFullscreen(true);

    resetAccountScopedState();

    expect(endCall).toHaveBeenCalledTimes(1);
    expect(useBackseatStore.getState().active).toEqual({});
    expect(useBackseatStore.getState().sharingFor).toBeNull();
    expect(useBackseatStore.getState().starting).toBe(false);
    expect(useChessStore.getState().games).toEqual({});
    expect(useChessStore.getState().panelIntent).toEqual({});
    expect(useDrawStore.getState().games).toEqual({});
    expect(useConnect4Store.getState().games).toEqual({});
    expect(useConnect4Store.getState().panelIntent).toEqual({});
    expect(useBattleshipStore.getState().games).toEqual({});
    expect(useBattleshipStore.getState().panelIntent).toEqual({});
    expect(useUiStore.getState().view).toEqual({ kind: 'home' });
    expect(useUiStore.getState().gameFullscreen).toBe(false);
  });

  it.each(['arcade', 'portal'] as const)('the %s goes too: it names a companion of the old account', async (kind) => {
    const { useUiStore } = await import('./stores/useUiStore');
    const { endLiveSurfaces } = await import('./scopeReset');
    useUiStore.getState().navigate({ kind, characterId: 'sui' });
    endLiveSurfaces();
    expect(useUiStore.getState().view).toEqual({ kind: 'home' });
  });

  it('with nothing live it does not hang up, and a screen that is not per-account stays', async () => {
    const { useVoiceStore } = await import('./stores/useVoiceStore');
    const { useUiStore } = await import('./stores/useUiStore');
    const { endLiveSurfaces } = await import('./scopeReset');

    const endCall = vi.fn();
    useVoiceStore.setState({ status: 'idle', participants: [], endCall } as never);
    useUiStore.getState().navigate({ kind: 'settings' });
    // A modal about one of the old account's characters goes; the view stays.
    useUiStore.getState().openModal({ kind: 'delete-confirm', characterId: 'sui' });

    endLiveSurfaces();

    expect(endCall).not.toHaveBeenCalled();
    expect(useUiStore.getState().view).toEqual({ kind: 'settings' });
    expect(useUiStore.getState().modal).toBeNull();
  });

  it('after app:scope-ending, the scope-changed reset leaves a session started in the new account alone', async () => {
    const { useChessStore } = await import('./stores/useChessStore');
    const { useVoiceStore } = await import('./stores/useVoiceStore');
    const { handleScopeEnding, resetAccountScopedState } = await import('./scopeReset');
    const endCall = vi.fn();
    useVoiceStore.setState({ status: 'live', participants: ['sui'] as never, endCall } as never);
    useChessStore.setState({ games: { sui: { status: 'active' } as never } });

    handleScopeEnding();
    expect(endCall).toHaveBeenCalledTimes(1);
    expect(useChessStore.getState().games).toEqual({});

    // Main allowed starts once it sent scope-changed; the player started a
    // game in the new account before this handler ran.
    useChessStore.setState({ games: { lyra: { status: 'active' } as never } });
    resetAccountScopedState();
    expect(useChessStore.getState().games).toEqual({ lyra: { status: 'active' } });

    // One pass per switch: a later scope-changed with no scope-ending (the
    // safety net) ends surfaces again.
    resetAccountScopedState();
    expect(useChessStore.getState().games).toEqual({});
  });

  it('T845: on the island an account switch closes every panel, Settings included', async () => {
    vi.stubEnv('VITE_SEI_ISLAND', '1');
    try {
      const { useIslandStore } = await import('./stores/useIslandStore');
      const { useUiStore } = await import('./stores/useUiStore');
      const { handleScopeEnding, resetAccountScopedState } = await import('./scopeReset');
      useIslandStore.setState({
        homeView: 'island',
        box: { kind: 'quick-chat', characterId: 'sui' },
        back: { view: { kind: 'chat', characterId: 'sui' }, world: false },
        look: { hair: 'Afro' },
      });
      const ui = useUiStore.getState();
      ui.navigate({ kind: 'settings' });

      // The dialog that caused the switch may still be finishing in Settings.
      handleScopeEnding();
      expect(useUiStore.getState().view).toEqual({ kind: 'settings' });
      expect(useIslandStore.getState()).toMatchObject({ box: null, back: null, look: null });

      resetAccountScopedState();
      expect(useUiStore.getState().view).toEqual({ kind: 'home' });

      // World is a panel too; sign-in and first-run screens are not touched.
      ui.setHomeTab('world');
      resetAccountScopedState();
      expect(useUiStore.getState().homeTab).toBe('home');
      ui.navigate({ kind: 'onboard' });
      resetAccountScopedState();
      expect(useUiStore.getState().view).toEqual({ kind: 'onboard' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('T845: Your look closes at once when the account ends, and the figure in it is not saved', async () => {
    const { useIslandStore } = await import('./stores/useIslandStore');
    const { useUiStore } = await import('./stores/useUiStore');
    const { handleScopeEnding } = await import('./scopeReset');
    const before = useIslandStore.getState().scope;
    useUiStore.getState().navigate({ kind: 'look' });
    // YourLook saves when it goes away, unless this number moved on.
    let atLeave = before;
    const off = useUiStore.subscribe((s) => {
      if (s.view.kind !== 'look') atLeave = useIslandStore.getState().scope;
    });
    handleScopeEnding();
    off();
    expect(useUiStore.getState().view).toEqual({ kind: 'home' });
    expect(atLeave).toBeGreaterThan(before);
  });

  it('T845: on the classic home Settings stays open over an account switch, as before', async () => {
    const { useUiStore } = await import('./stores/useUiStore');
    const { resetAccountScopedState } = await import('./scopeReset');
    useUiStore.getState().navigate({ kind: 'settings' });
    resetAccountScopedState();
    expect(useUiStore.getState().view).toEqual({ kind: 'settings' });
  });
});
