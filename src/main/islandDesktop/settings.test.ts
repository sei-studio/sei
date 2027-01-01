import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRIMARY_PREF } from '../../shared/seilinkDisplay';
import { DESKTOP_SETTINGS_FILE, readDesktopSettings, writeDesktopSettings } from './settings';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'sei-desk-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('what the player chose (T904)', () => {
  it('is off and on the main screen before they did, and after a damaged file', () => {
    const plain = { on: false, display: PRIMARY_PREF, season: null, told: false };
    expect(readDesktopSettings(dir)).toEqual(plain);
    for (const bad of ['', '{"on":', 'null', '[1]', '{"on":"yes","season":"autumn","display":7}']) {
      writeFileSync(path.join(dir, DESKTOP_SETTINGS_FILE), bad);
      expect(readDesktopSettings(dir)).toEqual(plain);
    }
  });
  it('is there again after a restart', () => {
    const s = { on: true, display: { kind: 'display' as const, id: 7, label: 'Left', width: 1920, height: 1080, x: -1920, y: 0 }, season: 'winter' as const, told: true };
    writeDesktopSettings(dir, s);
    expect(readDesktopSettings(dir)).toEqual(s);
  });
});
