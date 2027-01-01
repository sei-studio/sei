/**
 * What only the renderer knows about a board game that could not be played
 * (T829): the game did not start, or its 3D board did not load. Sent as
 * `surface_error` like every other failure of the game; short tokens, never a
 * message.
 */
import { BATTLESHIP_ERR_MC_ACTIVE } from '@shared/battleshipIpc';
import { CONNECT4_ERR_MC_ACTIVE } from '@shared/connect4Ipc';
import { sei } from '../../lib/ipcClient';

export type BoardSurface = 'connect4' | 'battleship';
export type BoardError = 'start_failed' | 'start_persona_flagged' | 'scene_failed' | 'scene_context_lost';

/** null = the game was rightly not started (she is in Minecraft), which is no failure. */
export function startErrorClass(err: unknown): BoardError | null {
  const msg = String((err as { message?: string } | null)?.message ?? err);
  if (msg.includes(BATTLESHIP_ERR_MC_ACTIVE) || msg.includes(CONNECT4_ERR_MC_ACTIVE)) return null;
  return /CLOUD_PERSONA_FLAGGED/.test(msg) ? 'start_persona_flagged' : 'start_failed';
}

export function noteBoardError(surface: BoardSurface, characterId: string, errorClass: BoardError | null): void {
  if (!errorClass) return;
  try {
    sei.track('surface_error', { surface, error_class: errorClass, character_id: characterId });
  } catch {
    /* analytics is never load-bearing */
  }
}
