/**
 * Why a board game did not start (first game or rematch), in the player's
 * words. Shared by Four in a Row and Fleet Battle, so a refusal never looks
 * like a button that does nothing (T829).
 */
import { BATTLESHIP_ERR_MC_ACTIVE } from '@shared/battleshipIpc';
import { CONNECT4_ERR_MC_ACTIVE } from '@shared/connect4Ipc';
import { ERROR_COPY } from '../../lib/errors';

type Tr = (en: string, params?: Record<string, string | number>) => string;

export function startErrorText(err: unknown, name: string, notAvailable: string, t: Tr): string {
  const msg = String((err as { message?: string } | null)?.message ?? err);
  if (/not available in this build/.test(msg)) return notAvailable;
  if (/CLOUD_PERSONA_FLAGGED/.test(msg)) return t(ERROR_COPY.CLOUD_PERSONA_FLAGGED);
  if (msg.includes(BATTLESHIP_ERR_MC_ACTIVE) || msg.includes(CONNECT4_ERR_MC_ACTIVE)) return t('{name} is in Minecraft', { name });
  return t("The game couldn't start. Try again in a moment.");
}
