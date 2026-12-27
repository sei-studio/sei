/**
 * 261207 (T643a): end every main-side session of a character whose persona
 * was just refused on cloud: the game bot, chess, Draw!, a
 * backseat share and a bomb session (KTANE).
 * A voice call is the renderer's to end (it owns the mic and the TTS queue),
 * which it does off the same push. Never throws.
 */
export async function endPersonaFlaggedSessions(deps: { supervisor: { isActive(id: string): boolean; stop(id: string, reason: 'persona_flagged'): Promise<unknown> } }, id: string): Promise<void> {
  try {
    if (deps.supervisor.isActive(id)) await deps.supervisor.stop(id, 'persona_flagged');
  } catch { /* best-effort */ }
  try {
    const chess = await import('./chess/chessService');
    if (chess.isChessActive(id)) await chess.endChess(id);
  } catch { /* best-effort */ }
  try {
    const draw = await import('./draw/drawService');
    if (draw.isDrawActive(id)) await draw.endDraw(id);
  } catch { /* best-effort */ }
  try {
    const backseat = await import('./backseat/backseatService');
    if (backseat.getBackseatState(id)) await backseat.endBackseat(id, 'persona_flagged');
  } catch { /* best-effort */ }
  try {
    await (await import('./ktane/ktaneService')).endKtaneSession(id, 'persona_flagged');
  } catch { /* best-effort */ }
}
