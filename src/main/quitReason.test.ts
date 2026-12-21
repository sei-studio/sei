import { afterEach, describe, expect, it } from 'vitest';
import { _resetQuitReasonForTests, noteQuitReason, quitReason, sessionEndQuitReason } from './quitReason';

afterEach(() => _resetQuitReasonForTests());

describe('quitReason', () => {
  it("is 'user_quit' when no quit path noted a reason (app menu, Cmd+Q, Dock)", () => {
    expect(quitReason()).toBe('user_quit');
  });

  it('keeps the first reason noted', () => {
    noteQuitReason('factory_reset');
    noteQuitReason('window_closed');
    expect(quitReason()).toBe('factory_reset');
  });

  it("maps Windows session-end reasons: logoff vs shutdown", () => {
    expect(sessionEndQuitReason(['logoff'])).toBe('os_logoff');
    expect(sessionEndQuitReason(['shutdown'])).toBe('system_shutdown');
    expect(sessionEndQuitReason(['close-app', 'critical'])).toBe('system_shutdown');
    expect(sessionEndQuitReason(undefined)).toBe('system_shutdown');
  });
});
