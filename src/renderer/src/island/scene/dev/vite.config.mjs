// The scene alone in a browser, without the app:
//   npx vite src/renderer/src/island/scene/dev --port 5199
import os from 'node:os';
import path from 'node:path';

export default {
  base: './',
  // node_modules can be shared between worktrees: keep this server's cache out of it
  cacheDir: path.join(os.tmpdir(), `sei-island-scene-${process.getuid?.() ?? 0}`),
  server: { fs: { strict: false } },
  build: { target: 'es2022', outDir: path.join(os.tmpdir(), 'sei-island-scene-build'), emptyOutDir: true },
};
