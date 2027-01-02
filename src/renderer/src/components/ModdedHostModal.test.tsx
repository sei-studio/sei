/**
 * ModdedHostModal (261007): a Fabric kick reads as Fabric even when the host
 * classifier said "unknown" (both 0.6.7 cases), names the mods the world
 * runs. 261231 (T860): no copy blames map mods, Fabric worlds with Xaero's let
 * the bot in (fabricRegistrySync.test.js reads a real payload that has one).
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

(globalThis as unknown as { window: unknown }).window = { sei: {}, addEventListener: () => undefined, removeEventListener: () => undefined };
const { ModdedHostModal } = await import('./ModdedHostModal');
const { LanHostWarningModal } = await import('./LanHostWarningModal');
const { ERROR_COPY } = await import('../lib/errors');
const { DICTIONARIES } = await import('../lib/i18n');

const FABRIC =
  'MODDED_HOST_REJECTED: This world runs Fabric with mods that add content, and it only lets in players who have those mods. ' +
  'Sei joins as a vanilla client, so the world turns it away. The mods it names: xaerominimap, xaeroworldmap.';

const render = (message?: string) =>
  renderToStaticMarkup(React.createElement(ModdedHostModal, { characterId: 'c1', message }));

describe('ModdedHostModal', () => {
  it('reads a Fabric kick as Fabric and lists the named mods', () => {
    const html = render(FABRIC);
    expect(html).toContain('It runs Fabric with other mods');
    expect(html).not.toContain('Forge or NeoForge');
    expect(html).toContain('Mods in this world include: xaerominimap, xaeroworldmap.');
    expect(html).toContain('Sei profile');
  });

  it('keeps the Forge body when the message does not say Fabric', () => {
    const html = render('MODDED_HOST_REJECTED: This world runs Forge or NeoForge and only lets in players who have its mods.');
    expect(html).toContain('It runs Forge or NeoForge');
    expect(html).not.toContain('Mods in this world');
  });
});

describe('map mods are not named as a cause (261231, T860)', () => {
  const warning = (mods: number | null) =>
    renderToStaticMarkup(
      React.createElement(LanHostWarningModal, {
        characterId: 'c1',
        warning: 'modded',
        host: { client: 'fabric', forgeModCount: mods, otherModCount: 3 },
      } as never),
    );

  it('says so in neither the refusal, the warning before the summon, nor the error line', () => {
    const generic = render('MODDED_HOST_REJECTED: This world runs Fabric with mods that add content.');
    for (const text of [generic, warning(null), warning(12), ERROR_COPY.MODDED_HOST_REJECTED]) {
      expect(text).not.toMatch(/xaero|map mods|minimap/i);
    }
    expect(warning(12)).toContain('some mods that add new blocks or items may stop');
    expect(generic).toContain('most others are fine');
  });

  it.each(Object.keys(DICTIONARIES))('nor in the %s texts', (lang) => {
    const dict = DICTIONARIES[lang as keyof typeof DICTIONARIES] as Record<string, unknown>;
    const hits = Object.entries(dict).filter((e) => /xaero/i.test(JSON.stringify(e)));
    expect(hits).toEqual([]);
  });
});
