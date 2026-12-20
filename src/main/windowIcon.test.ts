/**
 * 261220 (T744, launch speed): the main window's icon is a pre-sized copy of
 * the app icon (build/window-icon.png, windowChrome.ts). It is decoded and
 * turned into native icons synchronously inside window creation, so it must
 * stay small, and the packaged app must ship it next to icon.png.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('main window icon', () => {
  it('is the app icon pre-sized to 256 px', () => {
    expect(pngSize(join(repo, 'build', 'window-icon.png'))).toEqual({ width: 256, height: 256 });
  });

  it('is packed into the app resources as window-icon.png', () => {
    const cfg = parse(readFileSync(join(repo, 'electron-builder.yml'), 'utf8')) as {
      extraResources?: Array<{ from: string; to: string }>;
    };
    expect(cfg.extraResources).toContainEqual({ from: 'build/window-icon.png', to: 'window-icon.png' });
  });

  it('is the icon createMainWindow loads', () => {
    const src = readFileSync(join(repo, 'src', 'main', 'windowChrome.ts'), 'utf8');
    expect(src).toContain("path.join(process.resourcesPath, 'window-icon.png')");
    expect(src).toContain("path.join(app.getAppPath(), 'build', 'window-icon.png')");
  });
});
