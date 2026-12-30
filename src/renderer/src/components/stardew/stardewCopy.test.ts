import { describe, it, expect } from 'vitest';
import { progressLine, installErrorCopy, smapiUpdateCopy } from './stardewCopy';
import { ERROR_COPY } from '../../lib/errors';
import { DICTIONARIES } from '../../lib/i18n';
import type { StardewInstallState } from '@shared/stardewIpc';

describe('stardew copy helpers', () => {
  it('maps every install stage to a line and a percent', () => {
    expect(progressLine(null)).toEqual({ key: 'Preparing...', pct: null });
    expect(progressLine({ stage: 'smapi-downloading', pct: 42 })).toEqual({ key: 'Downloading SMAPI... {pct}%', pct: 42 });
    expect(progressLine({ stage: 'mod-placing' }).key).toMatch(/companion mod/);
    expect(progressLine({ stage: 'done', state: {} as never }).pct).toBe(100);
    expect(progressLine({ stage: 'failed', error: 'SMAPI_INSTALL_FAILED', message: 'x' }).key).toBe('Setup failed');
  });

  it('turns an ErrorClass-prefixed install error into copy + detail', () => {
    expect(installErrorCopy(null)).toBeNull();
    expect(installErrorCopy('SMAPI_INSTALL_FAILED: could not download')).toMatchObject({ copy: ERROR_COPY.SMAPI_INSTALL_FAILED, detail: 'could not download' });
    expect(installErrorCopy('GAME_NOT_INSTALLED: looked in a, b')).toMatchObject({ copy: ERROR_COPY.GAME_NOT_INSTALLED, detail: 'looked in a, b' });
    expect(installErrorCopy('something odd')?.copy).toBe(ERROR_COPY.GAME_INSTALL_FAILED);
    // T873: this line names the version, so its params come along.
    expect(installErrorCopy('STARDEW_GAME_TOO_OLD: x')).toMatchObject({ copy: ERROR_COPY.STARDEW_GAME_TOO_OLD, params: { min: '1.6.14' } });
    // A file error's text is for the log, not for the player.
    expect(installErrorCopy("SMAPI_PERMISSION_DENIED: EPERM: operation not permitted, open 'C:\\x'")?.detail).toBe('');
  });

  it('offers the SMAPI update only for an SMAPI known to be too old (T873)', () => {
    const state = (over: Partial<StardewInstallState>): StardewInstallState => ({ smapiInstalled: true, smapiVersion: '4.4.0', smapiVersionOk: false, ...over }) as StardewInstallState;
    expect(smapiUpdateCopy(null)).toBeNull();
    expect(smapiUpdateCopy(state({ smapiInstalled: false }))).toBeNull();
    expect(smapiUpdateCopy(state({ smapiVersion: null, smapiVersionOk: null }))).toBeNull();
    expect(smapiUpdateCopy(state({ smapiVersion: '4.5.0', smapiVersionOk: true }))).toBeNull();
    const up = smapiUpdateCopy(state({}))!;
    expect(up.params).toEqual({ version: '4.4.0', min: '4.5.0', next: '4.5.2' });
    const holes = (x: string): string[] => (x.match(/\{\w+\}/g) ?? []).sort();
    for (const [lang, dict] of Object.entries(DICTIONARIES)) {
      for (const key of [up.key, up.button, 'SMAPI needs an update', ERROR_COPY.SMAPI_PERMISSION_DENIED, ERROR_COPY.STARDEW_GAME_TOO_OLD, ERROR_COPY.STARDEW_DISK_FULL, ERROR_COPY.SMAPI_UPDATE_BLOCKED]) {
        expect(dict[key], `${lang}: ${key}`).toBeTruthy();
        expect(holes(dict[key]), `${lang}: ${key}`).toEqual(holes(key));
      }
    }
  });
});
