import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GAMES } from './games';

/**
 * 261227: the return tile in another chat shows nothing but this art, so a
 * game without it left an empty box there (Four in a Row, Fleet Battle).
 */
describe('games have tile art', () => {
  const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../public');
  for (const g of GAMES.filter((x) => x.id !== 'suggest')) {
    it(`${g.name}: the art file exists`, () => {
      expect(g.image, g.name).toBeTruthy();
      expect(existsSync(resolve(publicDir, g.image!))).toBe(true);
    });
  }
});
