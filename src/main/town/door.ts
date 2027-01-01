/**
 * The way into the town (T845, T904) for everything that runs on the classic home too: the start of the app, every chat turn, a companion
 * deleted. It loads the town itself (about 300 kB with the days and what grows) only where there is one. Nothing but types and constants
 * may be imported here.
 */
import { IpcChannel } from '../../shared/ipc';
import type { UserConfig } from '../../shared/characterSchema';
import type { TownTurn } from './town';

export type { TownTurn };

const built = (): boolean => import.meta.env.VITE_SEI_ISLAND === '1';

/** What the window tells, and what it asks. townIpc.ts has one function for each. */
export const TOWN_SENT: readonly string[] = [IpcChannel.town.shown, IpcChannel.town.arrived, IpcChannel.town.attend];
export const TOWN_ASKED: readonly string[] = [
  ...[IpcChannel.town.view, IpcChannel.town.order, IpcChannel.town.growLook, IpcChannel.town.growAct],
  ...Object.values(IpcChannel.islandAccount).filter((c) => c !== IpcChannel.islandAccount.changed),
  ...Object.values(IpcChannel.quests).filter((c) => c !== IpcChannel.quests.done),
];
export const townCalls = (): Promise<typeof import('./townIpc')> | null => (built() ? import('./townIpc') : null);

/** See town.ts. */
export async function townForTurn(characterId: string, cfg: Parameters<typeof import('./town').townForTurn>[1], o: { inGame: boolean }): Promise<TownTurn | null> {
  if (!built() || (cfg as Partial<UserConfig>).home_view !== 'island' || o.inGame) return null;
  return (await import('./town')).townForTurn(characterId, cfg, o);
}
export async function townForget(characterId: string, gone = false): Promise<void> {
  if (built()) await (await import('./town')).townForget(characterId, gone);
}
export async function growBeforeWipe(): Promise<void> {
  if (built()) await (await import('./grow')).growBeforeWipe();
}
export function townRefresh(): void {
  if (built()) void import('./town').then((m) => m.townRefresh()).catch(() => {});
}
export function townWindowGone(): void {
  if (built()) void import('./town').then((m) => m.townWindowGone()).catch(() => {});
}
