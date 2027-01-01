/** The start after an update that the closed window caused (T904): without the window, and only that one. */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askQuietStart, QUIET_START_FILE, QUIET_START_MS, takeQuietStart } from './quietStart';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), 'sei-quiet-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('is the next start of the new version, once', () => {
  askQuietStart(dir, '1.0.0', 1000);
  expect(takeQuietStart(dir, '1.0.1', 20_000)).toBe(true);
  expect(existsSync(path.join(dir, QUIET_START_FILE))).toBe(false);
  expect(takeQuietStart(dir, '1.0.1', 21_000)).toBe(false);
});
it('is not a start of the old version, nor a late one', () => {
  askQuietStart(dir, '1.0.0', 1000);
  expect(takeQuietStart(dir, '1.0.0', 20_000)).toBe(false);
  askQuietStart(dir, '1.0.0', 1000);
  expect(takeQuietStart(dir, '1.0.1', 1000 + QUIET_START_MS)).toBe(false);
});
it('opens the window when nothing was asked, or what is there makes no sense', () => {
  expect(takeQuietStart(dir, '1.0.1')).toBe(false);
  writeFileSync(path.join(dir, QUIET_START_FILE), 'null');
  expect(takeQuietStart(dir, '1.0.1')).toBe(false);
});
