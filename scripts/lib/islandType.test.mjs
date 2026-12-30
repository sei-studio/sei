/** The island's two text sizes come after the fact; what a page wrote is still what the classic home gets (T845). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { islandFontSize, islandType } from './islandType.mjs';

const run = (css) => postcss([islandType()]).process(css, { from: undefined }).css;

describe('islandType', () => {
  it('keeps the size as it was written behind the comma', () => {
    expect(run('a{font-size: 13px}')).toBe('a{font-size: var(--isl-s, 13px)}');
    expect(run('a{font-size: 18px}')).toBe('a{font-size: var(--isl-l, 18px)}');
    expect(run('a{letter-spacing: 0.08em; text-transform: uppercase}')).toBe('a{letter-spacing: var(--isl-spacing, 0.08em); text-transform: var(--isl-case, uppercase)}');
  });
  it('leaves alone what is no plain size, or a picture', () => {
    for (const v of ['1em', 'var(--x)', 'clamp(12px, 2vw, 20px)', 'inherit', '46px']) expect(islandFontSize(v)).toBeNull();
    expect(run('a{letter-spacing: 0.01em; text-transform: none}')).toBe('a{letter-spacing: 0.01em; text-transform: none}');
  });
  it('runs only in a build that offers the island', () => {
    const config = readFileSync(path.resolve(import.meta.dirname, '../../electron.vite.config.ts'), 'utf8');
    expect(config).toContain("VITE_SEI_ISLAND === '1' ? [islandType()] : []");
  });
});
