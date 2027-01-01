/** Windows and macOS do not tell `Tour.tsx` from `tour.ts` when something imports './Tour': the build takes the wrong one, and Linux never notices. */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

it('no two source files have names that differ only in big and small letters', () => {
  const names = new Map<string, string>(),
    bad: string[] = [];
  for (const d of readdirSync(path.resolve(__dirname, '..'), { recursive: true, withFileTypes: true })) {
    if (!d.isFile() || !/\.(tsx?|jsx?|mjs|cjs|css)$/.test(d.name)) continue;
    const name = path.join(d.parentPath, d.name.replace(/\.[^.]+$/, '')),
      was = names.get(name.toLowerCase());
    if (was !== undefined && was !== name) bad.push(`${was} and ${name}`);
    names.set(name.toLowerCase(), name);
  }
  expect(names.size).toBeGreaterThan(500);
  expect(bad).toEqual([]);
});
