/** A build without the flag holds nothing of the island (T845). Small stand-in builds, a second or less each. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { ISLAND_IMPORT, noIsland } from './noIsland.mjs';

const repo = path.resolve(import.meta.dirname, '../..');
let root = '';

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'sei-no-island-'));
  mkdirSync(path.join(root, 'src/island/scene/assets'), { recursive: true });
  const put = (f, text) => writeFileSync(path.join(root, f), text);
  // As in the app: the lazy import behind the flag, and a scene that names its files.
  put('src/main.js', `const x = import.meta.env.VITE_SEI_ISLAND === '1' ? () => import('${ISLAND_IMPORT}') : null; console.log(x);`);
  put('src/other.js', `import x from './island/scene/index'; console.log(x);`);
  put('src/island/IslandRoot.js', `export { default } from './scene/index';`);
  put('src/island/scene/index.js', `export default import.meta.glob('./assets/*.bin', { eager: true, query: '?url', import: 'default' });`);
  put('src/island/scene/assets/land.bin', 'x'.repeat(9000));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The names a build writes. The flag comes in the way it does for the app: from the environment. */
async function files(entry, flag, plugins = [noIsland()]) {
  vi.stubEnv('VITE_SEI_ISLAND', flag);
  try {
    const out = await build({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins,
      build: { write: false, rollupOptions: { input: path.join(root, entry) } },
    });
    return out.output.map((f) => f.fileName);
  } finally {
    vi.unstubAllEnvs();
  }
}
const pictures = (names) => names.filter((f) => !f.endsWith('.js'));

describe('the island in a build', () => {
  it('is there with the flag', async () => {
    expect(pictures(await files('src/main.js', '1'))).toHaveLength(1);
  });
  it('leaves no file behind without it', async () => {
    for (const flag of [undefined, '', '0']) expect(pictures(await files('src/main.js', flag))).toEqual([]);
    // The stand-in shows the real problem: without the plugin the picture is written.
    expect(pictures(await files('src/main.js', undefined, []))).toHaveLength(1);
  });
  it('stops a build it got into by another way', async () => {
    await expect(files('src/other.js', '')).rejects.toThrow(/island home are in a build without/);
  });
  it('App.tsx uses the import the plugin answers, and the renderer build uses the plugin', () => {
    const app = readFileSync(path.join(repo, 'src/renderer/src/App.tsx'), 'utf8');
    expect(app).toContain(`import('${ISLAND_IMPORT}')`);
    expect(app).toContain("import.meta.env.VITE_SEI_ISLAND === '1'");
    expect(readFileSync(path.join(repo, 'electron.vite.config.ts'), 'utf8')).toContain('plugins: [react(), noIsland()]');
  });
});
