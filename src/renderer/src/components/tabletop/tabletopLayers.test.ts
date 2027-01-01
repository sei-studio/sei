import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 261227: Fleet Battle's open sea gives the canvas `position: relative` (the
 * water video sits under it), and a positioned canvas paints over any absolute
 * sibling without a z-index. Rotate, Random and Start battle vanished under it,
 * so no battle could be started with the mouse.
 */
describe('tabletop overlays stay above the canvas', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(resolve(here, 'TabletopHud.module.css'), 'utf8');
  for (const name of ['topCenter', 'hudTopRight', 'sceneLabel', 'hud', 'launch']) {
    it(`.${name} has a z-index`, () => {
      const rule = new RegExp(`(?:^|\\n)\\.${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      expect(rule).toMatch(/position: absolute/);
      expect(rule).toMatch(/z-index: [1-9]/);
    });
  }
});
