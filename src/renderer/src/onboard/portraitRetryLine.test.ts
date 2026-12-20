/**
 * T746 (261220): source contract for the cast's portrait-retry line (same
 * grep convention as the other screen tests). A portrait error the main
 * process will retry shows one short line saying so; any other portrait
 * error keeps the old line. A finished background retry re-reads the
 * character so its card picks up the portrait.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const scene = readFileSync(resolve(here, 'SuiMeetScene.tsx'), 'utf-8');
const casting = readFileSync(resolve(here, '../lib/uniqueCasting.ts'), 'utf-8');
const dataStore = readFileSync(resolve(here, '../lib/stores/useDataStore.ts'), 'utf-8');

describe('portrait retry line', () => {
  it('the casting hook takes `retrying` from the portrait error event and resets it per run', () => {
    expect(casting).toContain('if (ev.retrying === true) setPortraitRetrying(true);');
    expect(casting).toContain('setPortraitRetrying(false);');
  });
  it('the scene picks the retry line only when the error will be retried', () => {
    const block = scene.slice(scene.indexOf('{cast.portraitFailed ? ('), scene.indexOf(') : cast.skinFailed ? ('));
    expect(block).toContain("cast.portraitRetrying\n                    ? tt('Image generation failed. The portrait will be retried shortly.')");
    expect(block).toContain("tt('Image generation failed. Continuing without a portrait.')");
    expect(block).toContain('styles.panelNote');
  });
  it('a finished retry refreshes the character in the data store', () => {
    expect(dataStore).toContain('sei.onCharacterPortraitRetried?.(');
    expect(dataStore).toContain('refreshCharacter(characterId)');
    expect(dataStore).toContain('offPortraitRetried();');
  });
});
