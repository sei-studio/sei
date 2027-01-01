/**
 * Saves what a screen changed in its copy of the settings, and nothing else of that copy: the rest can be older than what is on the disk
 * by now (the figure of the island, a hint that was seen, a setting that came with the account).
 */
import type { UserConfig } from '@shared/characterSchema';
import { sei } from './ipcClient';

/** Pure: the fields of `next` that are not as in `base`. */
export const changedFields = (base: UserConfig, next: UserConfig): (keyof UserConfig)[] =>
  (Object.keys(next) as (keyof UserConfig)[]).filter((k) => JSON.stringify(base[k]) !== JSON.stringify(next[k]));

/** `next` is what the screen made out of `base`. */
export const saveChanged = (base: UserConfig, next: UserConfig): Promise<void> => sei.saveConfig(next, changedFields(base, next));
