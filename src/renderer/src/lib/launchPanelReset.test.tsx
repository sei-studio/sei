/**
 * A launch refused at the credit wall names the account's own reset window on
 * every launch panel: free accounts reset daily (product call 261227), paid
 * plans every 3 days.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const ID = 'c1';

const PANELS = [
  ['Minecraft', async () => (await import('../components/mcdash/McLaunchPanel')).McLaunchPanel],
  ["Don't Starve Together", async () => (await import('../components/dontstarve/DstLaunchPanel')).DstLaunchPanel],
  ['Stardew Valley', async () => (await import('../components/stardew/StardewLaunchPanel')).StardewLaunchPanel],
] as const;

beforeAll(async () => {
  // Before the first import: lib/ipcClient reads window.sei once.
  (globalThis as unknown as { window: unknown }).window = {
    sei: new Proxy({}, { get: (_t, k) => (String(k).startsWith('on') ? () => () => undefined : async () => undefined) }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  // The panels pull in much of the renderer; load it here, not inside a test's limit.
  for (const [, load] of PANELS) await load();
}, 60_000);

describe('credit wall line on the launch panels', () => {
  for (const [game, load] of PANELS) {
    for (const [days, line] of [[1, 'They reset every day.'], [3, 'They reset every 3 days.'], [null, 'They reset every 3 days.']] as const) {
      it(`${game}, period_days ${days}: "${line}"`, async () => {
        const Panel = await load();
        const { useDataStore } = await import('./stores/useDataStore');
        const { useCreditsStore } = await import('./stores/useCreditsStore');
        // renderToStaticMarkup reads a store's initial state, so seed that.
        Object.assign(useCreditsStore.getInitialState(), { period_days: days });
        Object.assign(useDataStore.getInitialState(), {
          summons: { [ID]: { kind: 'error', characterId: ID, error: 'CLOUD_CREDITS_DEPLETED', message: '' } },
        });
        const html = renderToStaticMarkup(<Panel characterId={ID} />);
        expect(html).toContain(line);
      });
    }
  }
});
