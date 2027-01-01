/**
 * The mic button of a call without a microphone (270101, T912), drawn from the
 * call's state: what it says while there is none, and while one is opened.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { window?: unknown }).window ??= { sei: {}, addEventListener: () => {} };
vi.mock('../../lib/ipcClient', () => ({ sei: {} }));

import { useCallMicStore } from '../../lib/voice/callMic';
import { CallControls } from './CallControls';

// The server renderer reads a store's initial state.
const micButton = (state: Partial<ReturnType<typeof useCallMicStore.getState>>): string => {
  useCallMicStore.setState(state);
  Object.assign(useCallMicStore.getInitialState(), useCallMicStore.getState());
  return renderToStaticMarkup(<CallControls onHangUp={() => {}} />).match(/<button.*?<\/button>/s)![0];
};

describe('the mic button', () => {
  beforeEach(() => useCallMicStore.setState({ missing: null, opening: false }));

  it('mutes on a call with a mic', () => {
    expect(micButton({})).toContain('aria-label="Mute"');
  });
  it('says there is none, and that one is being opened', () => {
    expect(micButton({ missing: 'busy' })).toContain('aria-label="No microphone, press to try again"');
    const opening = micButton({ missing: 'busy', opening: true });
    expect(opening).toContain('aria-label="Connecting…"');
    expect(opening).toContain('aria-busy="true"');
  });
});
