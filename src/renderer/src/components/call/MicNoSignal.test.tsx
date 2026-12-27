/**
 * The "no sound from your microphone" line (261228, T853) is drawn from the
 * call's state alone, so the call screen, the share view and the game row show
 * the same one, and changing the view neither repeats it nor brings it back.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { window?: unknown }).window ??= { sei: {}, addEventListener: () => {} };
vi.mock('../../lib/ipcClient', () => ({ sei: {} }));

import { useUiStore } from '../../lib/stores/useUiStore';
import { useCallMicStore } from '../../lib/voice/callMic';
import { MicNoSignal } from './MicNoSignal';

// The server renderer reads a store's initial state.
const draw = (): string => {
  Object.assign(useCallMicStore.getInitialState(), useCallMicStore.getState());
  Object.assign(useUiStore.getInitialState(), { callMuted: useUiStore.getState().callMuted });
  return renderToStaticMarkup(<MicNoSignal />);
};

describe('MicNoSignal', () => {
  beforeEach(() => {
    useCallMicStore.setState({ noSignal: false, checking: false, failed: false });
    useUiStore.setState({ callMuted: false });
  });

  it('is nothing on a call whose mic works', () => {
    expect(draw()).toBe('');
  });

  it('is the same line in the next view, once, and stays away after Just listening', () => {
    useCallMicStore.setState({ noSignal: true });
    const first = draw();
    expect(first.match(/No sound is coming from your microphone\./g)).toHaveLength(1);
    expect(first).toContain('Just listening');
    expect(first).toContain('Check microphone');
    expect(draw()).toBe(first);
    useCallMicStore.setState({ noSignal: false });
    expect(draw()).toBe('');
  });

  it('an open check stays open in the next view, and gives way to mute', () => {
    useCallMicStore.setState({ noSignal: true, checking: true });
    expect(draw()).toContain('Done');
    expect(draw()).toContain('Done');
    useUiStore.setState({ callMuted: true });
    expect(draw()).toBe('');
  });
});
