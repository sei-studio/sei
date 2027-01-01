import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { END_CARD_PX, LOW_PANEL_PX, endFraming } from './TabletopStage';

/**
 * 261231: in the smallest window the game panel is about 235 px high. The
 * result card lay over the lower half of the board there, winning row included.
 */
describe('the result card in a low panel', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'TabletopHud.module.css'), 'utf8');

  it('leaves the board where it was: the card is a slim line above it', () => {
    expect(endFraming(235, 0.2, 0.975, 1)).toEqual({ k: 1, liftPx: 0 });
    expect(endFraming(LOW_PANEL_PX - 1, 0.2, 0.975, 1)).toEqual({ k: 1, liftPx: 0 });
  });

  it('makes room under the board from the normal size on', () => {
    for (const h of [LOW_PANEL_PX, 367, 600]) {
      const { k, liftPx } = endFraming(h, 0.15, 0.975, 1);
      const bottom = (0.5 + (0.975 - 0.5) / k) * h - liftPx;
      expect(h - bottom).toBeGreaterThanOrEqual(Math.min(END_CARD_PX, h * 0.42) - 0.5);
      expect(k).toBeGreaterThan(1);
    }
  });

  it('switches at the same height in the scene and in the stylesheet', () => {
    expect(css).toContain(`@container (max-height: ${LOW_PANEL_PX - 0.1}px)`);
    expect(/(?:^|\n)\.hud \{([^}]*)\}/.exec(css)?.[1]).toMatch(/container-type: size/);
  });
});
