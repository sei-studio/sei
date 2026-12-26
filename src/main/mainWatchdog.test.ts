/** 261226 (T804): the watchdog, run as shipped against a thread that really blocks. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWatchFile, startMainWatchdog, type MainWatchdog } from './mainWatchdog';

let dir: string;
let file: string;
let dog: MainWatchdog | null = null;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sei-watch-'));
  file = path.join(dir, 'main-watch.json');
});
afterEach(async () => {
  dog?.stop();
  dog = null;
  await wait(700); // the worker ends itself within a tick
  rmSync(dir, { recursive: true, force: true });
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Block THIS thread, as a stuck native call would. */
function block(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
async function until(ok: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await wait(50);
}

describe('mainWatchdog', () => {
  it('writes the block to disk while the watched thread is still stuck', async () => {
    const callAt = Date.now();
    dog = startMainWatchdog({ file, sessionId: 's1', callAt });
    await until(() => readWatchFile(file) !== null);
    expect(readWatchFile(file)).toMatchObject({ session_id: 's1', call_at: callAt, block_ms: 0, max_block_ms: 0 });

    block(5_000);
    // Read before this thread yields: nothing in it has run since the block.
    const during = readWatchFile(file)!;
    expect(during.block_ms).toBeGreaterThanOrEqual(1_000);
    expect(during.block_ms).toBeLessThanOrEqual(6_000);
    expect(during.at).toBeGreaterThan(callAt);

    // It recovers: no longer blocked, and the longest block is remembered.
    await until(() => readWatchFile(file)?.block_ms === 0);
    const after = readWatchFile(file)!;
    expect(after.block_ms).toBe(0);
    expect(after.max_block_ms).toBeGreaterThanOrEqual(during.block_ms);
  }, 30_000);

  it('a thread that keeps running is never reported as blocked', async () => {
    dog = startMainWatchdog({ file, sessionId: 's1', callAt: 1 });
    await wait(3_000);
    expect(readWatchFile(file)).toMatchObject({ block_ms: 0, max_block_ms: 0 });
  }, 20_000);

  it('an unwritable path is silent', async () => {
    dog = startMainWatchdog({ file: path.join(dir, 'missing', 'x.json'), sessionId: 's1', callAt: 1 });
    await wait(800);
    expect(readWatchFile(path.join(dir, 'missing', 'x.json'))).toBeNull();
  }, 20_000);

  it('reads a torn, foreign or missing file as nothing', () => {
    expect(readWatchFile(file)).toBeNull();
    for (const body of ['{"v":1,"sess', 'null', '{"v":2}', '{"v":1,"session_id":"s","call_at":1,"at":"x"}']) {
      writeFileSync(file, body);
      expect(readWatchFile(file)).toBeNull();
    }
  });
});
