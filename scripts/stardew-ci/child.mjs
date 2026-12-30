/**
 * One Stardew Valley setup in a process of its own, for check.mjs to stop
 * half way (process.kill with SIGKILL is TerminateProcess on Windows).
 *
 *   node child.mjs '{"game", "zip", "home", "failOn"?, "stopAt"?}'
 *
 * Counts every change to the game folder. `failOn`: the write to a path
 * ending in this fails with a full disk, and counting starts there, in the
 * undo. `stopAt`: the process ends itself at that step (a write gets half its
 * bytes down first). Prints "go" at the first change, and the step count when
 * it reaches the end.
 */
import { promises as fs, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadInstallCode, REPO } from './lib.mjs';

const { game, zip, home, failOn = null, stopAt = -1 } = JSON.parse(process.argv[2]);
const app = await loadInstallCode({ build: false });
const bytes = await fs.readFile(zip);

let steps = 0;
let armed = !failOn;
let said = false;
for (const op of ['writeFile', 'rename', 'rm', 'mkdir', 'unlink', 'rmdir']) {
  const real = fs[op];
  fs[op] = async (...a) => {
    const rel = path.relative(game, String(a[op === 'rename' ? 1 : 0]));
    if (rel.startsWith('..') || path.isAbsolute(rel) || rel.includes('SeiCompanion')) return real(...a);
    if (!said) {
      said = true;
      process.stdout.write('go\n');
    }
    if (!armed) {
      if (op === 'writeFile' && rel.endsWith(failOn)) {
        armed = true;
        throw Object.assign(new Error('ENOSPC: test'), { code: 'ENOSPC' });
      }
      return real(...a);
    }
    if (steps++ === stopAt) {
      if (op === 'writeFile') writeFileSync(a[0], Buffer.from(a[1]).subarray(0, Buffer.from(a[1]).length >> 1));
      process.kill(process.pid, 'SIGKILL');
    }
    return real(...a);
  };
}

const env = {
  ...app.defaultEnv(),
  readRegistry: async () => null,
  readCustomPath: async () => game,
  home,
  tmpDir: () => home,
  getPackRoot: async () => REPO,
  isGameRunning: async () => false,
  fetch: async () => new Response(bytes),
  postInstallSettleMs: 200,
};
const outcome = await app.installStardew({ env, track: () => {} }).then(() => 'ready', (err) => err.message);
process.stdout.write(`${JSON.stringify({ steps, outcome })}\n`);
