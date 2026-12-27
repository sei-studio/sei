/**
 * Launching tModLoader (261113). tModLoader is a free Steam app (1281930)
 * that needs Terraria (105600) owned; Steam starts it from
 * `steam://rungameid/1281930` on every OS, which also keeps the overlay and
 * achievements as the player knows them. Before that the mod is brought up
 * to the pack's version while the game is closed (Windows locks a loaded
 * .tmod). A running tModLoader that already answers is not started twice.
 *
 * 261227: a mod the player switched off or deleted in tModLoader is not
 * brought back here. The launch stops and says so (the setup step has the
 * button), because a world without the mod is one she cannot join.
 *
 * A copy Steam does not have (GOG) is the player's to start: the mod is
 * brought up to date and Steam stays shut.
 */
import { TML_STEAM_APP_ID, TERRARIA_PORT_SPAN } from '../../../shared/terrariaIpc';
import { anyLink, detectTerraria, installTerrariaMod, type TerrariaInstallEnv } from './install';
import { probeHello } from './watcher';

export const TML_STEAM_URL = `steam://rungameid/${TML_STEAM_APP_ID}`;

export interface LaunchDeps {
  env: TerrariaInstallEnv;
  openExternal: (url: string) => Promise<void>;
  fetch?: typeof fetch;
  logger?: { info: (m: string) => void; warn: (m: string) => void };
}

export type LaunchOutcome =
  /** `modNotUpdated`: the game is starting with the mod version it had (why, as text). */
  | { launched: true; modNotUpdated?: string }
  | { launched: false; alreadyRunning: true }
  | { launched: false; startItYourself: true; modNotUpdated?: string }
  | { launched: false; modOff: true }
  | { launched: false; error: string; step: 'mod_copy' | 'launch' };

/** The mod's own hello answers: tModLoader is running with it. */
export async function terrariaAnswers(env: TerrariaInstallEnv, fetchImpl: typeof fetch): Promise<boolean> {
  const link = await anyLink(env);
  if (!link) return false;
  for (let i = 0; i < TERRARIA_PORT_SPAN; i++) if (await probeHello(link.port + i, fetchImpl, 600)) return true;
  return false;
}

export async function launchTerraria(deps: LaunchDeps): Promise<LaunchOutcome> {
  const fetchImpl = deps.fetch ?? ((i, o) => fetch(i, o));
  if (await terrariaAnswers(deps.env, fetchImpl)) return { launched: false, alreadyRunning: true };
  const now = await detectTerraria(deps.env);
  const isSetUp = now.modInstalled || now.linked;
  if (isSetUp && !(now.modInstalled && now.modEnabled)) return { launched: false, modOff: true };
  let modNotUpdated: string | undefined;
  try {
    const r = await installTerrariaMod(deps.env, { enable: !isSetUp });
    if (r.upgraded) deps.logger?.info(`[sei/terraria] companion mod ${r.from ?? 'none'} -> ${r.to}`);
  } catch (err) {
    const why = String((err as Error)?.message ?? err);
    deps.logger?.warn(`[sei/terraria] mod install/update failed: ${why}`);
    if (!isSetUp) return { launched: false, error: why, step: 'mod_copy' };
    // The one that is in still works: a failed update is no reason to keep
    // the player out of their game, but they are told.
    modNotUpdated = why;
  }
  if (!now.steamLaunch) return { launched: false, startItYourself: true, ...(modNotUpdated ? { modNotUpdated } : {}) };
  try {
    await deps.openExternal(TML_STEAM_URL);
    return { launched: true, ...(modNotUpdated ? { modNotUpdated } : {}) };
  } catch (err) {
    return { launched: false, error: String((err as Error)?.message ?? err), step: 'launch' };
  }
}
