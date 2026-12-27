/**
 * Whether a bomb session (KTANE expert mode) is on, for the surfaces that
 * cannot run beside one (261227). Its own module so Backseat does not have to
 * import the session service. ktaneService is the only writer.
 */
const live = new Set<string>();

export function setKtaneLive(characterId: string, on: boolean): void {
  if (on) live.add(characterId);
  else live.delete(characterId);
}

/** A bomb session is on for anyone. One player, one bomb. */
export function isAnyKtaneLive(): boolean {
  return live.size > 0;
}
