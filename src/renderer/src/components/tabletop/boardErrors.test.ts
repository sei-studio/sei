/** Which board game failures the renderer reports (T829), and that no message goes with them. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BATTLESHIP_ERR_MC_ACTIVE } from '@shared/battleshipIpc';
import { CONNECT4_ERR_MC_ACTIVE } from '@shared/connect4Ipc';

const track = vi.hoisted(() => vi.fn());
vi.mock('../../lib/ipcClient', () => ({ sei: { track } }));
import { noteBoardError, startErrorClass } from './boardErrors';

beforeEach(() => { track.mockReset(); });

describe('board game failures', () => {
  it('a start is refused, failed, or rightly not made', () => {
    expect(startErrorClass(new Error("Error invoking remote method 'CONNECT4:start': Error: CLOUD_PERSONA_FLAGGED: refused"))).toBe('start_persona_flagged');
    expect(startErrorClass(new Error('ENOENT /Users/someone/secret'))).toBe('start_failed');
    expect(startErrorClass(new Error(`${CONNECT4_ERR_MC_ACTIVE}: x`))).toBeNull();
    expect(startErrorClass(new Error(`${BATTLESHIP_ERR_MC_ACTIVE}: x`))).toBeNull();
  });
  it('sends the surface and a token, nothing else', () => {
    noteBoardError('connect4', 'c1', startErrorClass(new Error('ENOENT /Users/someone/secret')));
    noteBoardError('battleship', 'c1', 'scene_context_lost');
    noteBoardError('battleship', 'c1', null);
    expect(track.mock.calls).toEqual([
      ['surface_error', { surface: 'connect4', error_class: 'start_failed', character_id: 'c1' }],
      ['surface_error', { surface: 'battleship', error_class: 'scene_context_lost', character_id: 'c1' }],
    ]);
  });
  it('a failing bridge costs nothing', () => {
    track.mockImplementation(() => { throw new Error('gone'); });
    expect(() => noteBoardError('connect4', 'c1', 'scene_failed')).not.toThrow();
  });
});
