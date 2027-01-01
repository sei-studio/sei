import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 261227: a GPU reset wipes GPU-backed 2D canvases, and the 3D boards then
 * uploaded black textures. Every canvas behind a texture must come from
 * textureContext(), which keeps the picture in normal memory.
 */
describe('texture canvases survive a GPU reset', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({ f, src: readFileSync(join(root, f), 'utf8') }))
    .filter(({ src }) => src.includes('new THREE.CanvasTexture'));

  it('finds the scenes that draw textures', () => {
    expect(files.length).toBeGreaterThanOrEqual(4);
  });
  for (const { f, src } of files) {
    it(`${f} draws through textureContext`, () => {
      expect(src).toContain('textureContext(');
      expect(src).not.toMatch(/\.getContext\(\s*'2d'/);
    });
  }
});
