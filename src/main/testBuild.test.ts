import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { isPrereleaseVersion } from './updatePolicy';
import { isTestBuild } from './testBuild';

const read = (f: string): string => readFileSync(path.resolve(__dirname, '../..', f), 'utf8');

it('only X.Y.Z-island.N is a test build', () => {
  expect(['0.7.7-island.1', '1.0.0-island.12'].map(isTestBuild)).toEqual([true, true]);
  expect(['0.7.7', '0.7.7-beta.1', '0.7.7-island', '0.7.7-beta.1-island.1', '0.7.1-beta.6.mg.1'].map(isTestBuild)).toEqual([false, false, false, false, false]);
  expect(isPrereleaseVersion('0.7.7-island.1')).toBe(true);
});
it('no updater runs in one: the update backend, the move to Velopack and its repair all ask', () => {
  const body = read('src/main/updater.ts').split('function ensureAutoUpdater')[1];
  expect(body.indexOf('isTestBuild(app.getVersion())')).toBeGreaterThan(0);
  expect(body.indexOf('isTestBuild(app.getVersion())')).toBeLessThan(body.indexOf("require('electron-updater')"));
  for (const f of ['velopackMigration.ts', 'velopackRepair.ts']) expect(read(`src/main/${f}`)).toMatch(/active = .*&& !isTestBuild\(app\.getVersion\(\)\);/);
});
it('the workflows: the island is only in such a build, without a feed, and its tag is not mirrored', () => {
  const release = read('.github/workflows/release.yml');
  expect(release.match(/export VITE_SEI_ISLAND=/g)).toHaveLength(2);
  expect(release).toMatch(/if \[ "\$ref_island" = true \]; then\n\s+export VITE_SEI_ISLAND=1/);
  expect(release).toContain('if [ "$ISLAND" = true ]; then rm -f dist-release/*.yml dist-release/*.blockmap; fi');
  expect(read('.github/workflows/mirror-release.yml')).toMatch(/mirror:\n(\s+#.*\n)+\s+if: \$\{\{ !contains\(github\.event\.release\.tag_name \|\| inputs\.tag, '-island\.'\) \}\}/);
});
