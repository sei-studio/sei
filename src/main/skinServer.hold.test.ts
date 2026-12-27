/**
 * 261227: the game asks for a companion's skin once per join and keeps the
 * answer until Minecraft closes, so a request that arrives while the skin is
 * being made is held and answered with the finished one. Real HTTP server and
 * client; the generation and the character are fakes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({
  root: '',
  running: new Map<string, Promise<unknown>>(),
  notes: [] as Array<[string, string | null]>,
}));
vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('./paths', () => ({
  paths: { userData: () => h.root, skinsDir: () => h.root, skinPngPath: (id: string) => path.join(h.root, `${id}.png`) },
}));
const skin = { source: 'upload', mojang_username: null, png_sha256: 'x', applied_at: null };
vi.mock('./characterStore', () => ({
  getCharacter: vi.fn(),
  saveCharacter: vi.fn(),
  patchCharacter: vi.fn(),
  listCharacters: vi.fn(async () => [
    { id: 'nova-id', name: 'Nova', username: null, skin },
    { id: 'rin-id', name: 'Rin', username: null, skin },
  ]),
}));
vi.mock('./skinGeneration', () => ({
  anySkinRunning: () => h.running.size > 0,
  runningSkin: (id: string) => h.running.get(id) ?? null,
  noteSkinClient: (id: string, state: string | null) => h.notes.push([id, state]),
}));

import { createSkinServer, type SkinServer } from './skinServer';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PAINTED = Buffer.concat([SIG, Buffer.from('painted')]);
const REAL = Buffer.concat([SIG, Buffer.from('the real skin')]);

let server: SkinServer;
let finish: () => void;

function get(name: string, ua = 'Java/21.0.4'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http
      .get(`${server.baseUrl}/skins/${name}.png`, { headers: { 'user-agent': ua } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) }));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

beforeEach(async () => {
  h.root = await mkdtemp(path.join(tmpdir(), 'sei-skinhold-'));
  await mkdir(h.root, { recursive: true });
  await writeFile(path.join(h.root, 'nova-id.png'), PAINTED);
  await writeFile(path.join(h.root, 'rin-id.png'), PAINTED);
  h.notes = [];
  h.running.clear();
  h.running.set('nova-id', new Promise<void>((r) => (finish = r)));
  server = await createSkinServer({ port: 0, skinHoldMs: 400, skinHoldByteMs: 10 });
});
afterEach(async () => {
  finish();
  await server.stop();
  await rm(h.root, { recursive: true, force: true });
});

describe('skin server while a skin is being made', () => {
  it('the game gets the finished skin, byte for byte, not the painted one', async () => {
    const answer = get('Nova');
    await new Promise((r) => setTimeout(r, 200)); // longer than the 8 signature bytes take
    await writeFile(path.join(h.root, 'nova-id.png'), REAL);
    finish();
    const res = await answer;
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.body.equals(REAL)).toBe(true);
    expect(h.notes).toEqual([['nova-id', 'waiting']]);
  });

  it('a failed generation answers with the painted skin', async () => {
    const answer = get('Nova');
    finish();
    expect((await answer).body.equals(PAINTED)).toBe(true);
  });

  it('gives up after the limit with the skin she has', async () => {
    const res = await get('Nova');
    expect(res.body.equals(PAINTED)).toBe(true);
    expect(h.notes).toEqual([['nova-id', 'waiting'], ['nova-id', 'gave_up']]);
  });

  it("Sei's own previews and other companions are answered at once", async () => {
    expect((await get('Nova', 'Mozilla/5.0 Electron')).body.equals(PAINTED)).toBe(true);
    expect((await get('Rin')).body.equals(PAINTED)).toBe(true);
    expect(h.notes).toEqual([]);
  });

  it('no skin on disk at the end: the answer breaks off instead of ending as a stub PNG', async () => {
    await rm(path.join(h.root, 'nova-id.png'));
    const answer = get('Nova');
    answer.catch(() => {});
    await new Promise((r) => setTimeout(r, 150));
    finish();
    await expect(answer).rejects.toThrow();
  });

  it('a game that leaves while it waits is forgotten', async () => {
    const req = http.get(`${server.baseUrl}/skins/Nova.png`, { headers: { 'user-agent': 'Java/21' } });
    req.on('error', () => {});
    await vi.waitFor(() => expect(h.notes).toHaveLength(1));
    req.destroy();
    await vi.waitFor(() => expect(h.notes).toEqual([['nova-id', 'waiting'], ['nova-id', null]]));
  });

  it('skins are never cached by the game between joins', async () => {
    h.running.clear();
    expect((await get('Nova')).headers['cache-control']).toContain('max-age=0');
  });
});
