/**
 * T787: the bot / backseat / chess log file is a best-effort copy. A full disk
 * or a file that cannot be opened fails the WriteStream asynchronously, as an
 * 'error' event; with no listener that was an uncaught exception in main
 * (app_crash main_uncaught, ENOSPC write and open on 0.7.0 and 0.7.4). vitest
 * fails the run on any uncaught exception, so these pass only when the router
 * handles it, and the IPC batches must keep flowing either way.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogBatch } from '../shared/ipc';

const hook = vi.hoisted(() => ({ logsDir: '', target: null as string | null }));
vi.mock('./paths', () => ({ paths: { logsDir: () => hook.logsDir } }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const createWriteStream = ((p: string, o?: unknown) =>
    actual.createWriteStream(hook.target ?? p, o as Parameters<typeof actual.createWriteStream>[1])) as typeof actual.createWriteStream;
  return { ...actual, default: { ...actual, createWriteStream }, createWriteStream };
});

import { createLogRouter } from './logRouter';

beforeEach(() => {
  hook.logsDir = mkdtempSync(path.join(os.tmpdir(), 'sei-logrouter-'));
  hook.target = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(hook.logsDir, { recursive: true, force: true });
});

async function run(): Promise<{ batches: LogBatch[]; warns: string[] }> {
  const batches: LogBatch[] = [];
  const router = await createLogRouter({ characterId: 'c1', sendBatch: (b) => batches.push(b) });
  for (let i = 0; i < 5; i++) {
    router.append(`[12:00:00.000] [brain] line ${i}`);
    await new Promise((r) => setTimeout(r, 5));
  }
  await router.close();
  const warns = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
  return { batches, warns };
}

describe('logRouter: the file copy failing (T787)', () => {
  it.runIf(process.platform === 'linux')('a write that fails ENOSPC is handled; batches still reach the renderer', async () => {
    hook.target = '/dev/full';
    const { batches, warns } = await run();
    expect(batches.flatMap((b) => b.entries).map((e) => e.message)).toHaveLength(5);
    expect(warns.filter((w) => w.includes('ENOSPC'))).toHaveLength(1);
  });

  it('a log file that cannot be opened is handled; batches still reach the renderer', async () => {
    hook.target = path.join(hook.logsDir, 'no-such-dir', 'c1.log');
    const { batches, warns } = await run();
    expect(batches.flatMap((b) => b.entries)).toHaveLength(5);
    expect(warns.filter((w) => w.includes('ENOENT'))).toHaveLength(1);
  });

  it('a working file still gets every line', async () => {
    const { batches, warns } = await run();
    expect(batches.flatMap((b) => b.entries)).toHaveLength(5);
    expect(warns).toHaveLength(0);
  });
});
