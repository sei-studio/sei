/**
 * T723: the boot's data migrations (bootMigrations.ts) on the profiles a
 * launch meets: a fresh install, a current profile (nothing to migrate: one
 * config read, no library listing, no writes), the oldest layout the
 * migrations still handle (every migration runs), and a step that fails
 * (logged with the same message, the rest still run).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => tmpdir(),
    getPreferredSystemLanguages: () => ['en-US'],
    getLocale: () => 'en-US',
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').slice(4),
    getSelectedStorageBackend: () => 'gnome_libsecret',
  },
}));

// Count the reads the boot makes (the real functions still run).
vi.mock('./configStore', async (importOriginal) => {
  const m = await importOriginal<typeof import('./configStore')>();
  return { ...m, loadConfig: vi.fn(m.loadConfig) };
});
vi.mock('./characterStore', async (importOriginal) => {
  const m = await importOriginal<typeof import('./characterStore')>();
  return { ...m, listCharacters: vi.fn(m.listCharacters), getCharacter: vi.fn(m.getCharacter) };
});
vi.mock('./migration', async (importOriginal) => {
  const m = await importOriginal<typeof import('./migration')>();
  return {
    ...m,
    runUuidRenameMigration: vi.fn(m.runUuidRenameMigration),
    runDefaultsToWorldMigration: vi.fn(m.runDefaultsToWorldMigration),
  };
});

import { paths, _setUserDataOverride, setActiveScope } from './paths';
import { runBootMigrations } from './bootMigrations';
import { loadConfig } from './configStore';
import { listCharacters, getCharacter } from './characterStore';
import { runUuidRenameMigration, runDefaultsToWorldMigration } from './migration';
import { DEFAULT_CHARACTER_UUIDS, DEFAULT_CHARACTERS_OWNER } from './defaultCharacters';

let tmp: string;
const warn = vi.fn();

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

async function writeJson(p: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function character(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Char ${id.slice(0, 4)}`,
    persona: { source: 'A test persona.', expanded: 'Expanded persona text.' },
    is_default: false,
    shared: false,
    owner: null,
    kind: 'custom',
    created: '2026-05-21T00:00:00.000Z',
    last_launched: null,
    playtime_ms: 1000,
    portrait_image: null,
    skin: { source: 'none', mojang_username: null, png_sha256: null, applied_at: null },
    username: null,
    ...over,
  };
}

/** Every file under `dir` with its bytes, to prove a launch wrote nothing. */
async function snapshotTree(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const p = path.join(entry.parentPath, entry.name);
    out.set(path.relative(dir, p), await readFile(p, 'utf8'));
  }
  return out;
}

const USER_ID = '11111111-1111-4111-8111-111111111111';

/** A profile already on this build's layout: every marker and flag set. */
async function seedCurrentProfile(): Promise<void> {
  const now = '2026-06-01T00:00:00.000Z';
  await writeJson(paths.partitionMarkerPath(), { version: 1, partitionedAt: now, movedCount: 0 });
  await writeJson(paths.migrationManifestPath(), { migratedAt: now, entries: [] });
  const sui = DEFAULT_CHARACTER_UUIDS.sui;
  await writeJson(
    paths.characterPath(sui),
    character(sui, { name: 'Sui', slug: 'sui', shared: true, owner: DEFAULT_CHARACTERS_OWNER, cloud_updated_at: now }),
  );
  await writeJson(paths.characterPath(USER_ID), character(USER_ID));
  await writeJson(paths.indexPath(), { version: 1, order: [sui, USER_ID] });
  await writeJson(paths.configPath(), {
    preferred_name: 'Player',
    added_defaults_backfilled: true,
    defaults_to_world_migrated: true,
    total_playtime_backfilled: true,
    total_playtime_ms: 2000,
    added_world_ids: [sui],
  });
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-boot-migrations-'));
  _setUserDataOverride(tmp);
  setActiveScope('local');
  // runFirstLaunchMigration looks for a legacy CLI config.json in cwd.
  vi.spyOn(process, 'cwd').mockReturnValue(tmp);
  vi.mocked(loadConfig).mockClear();
  vi.mocked(listCharacters).mockClear();
  vi.mocked(getCharacter).mockClear();
  warn.mockClear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  _setUserDataOverride(null);
  setActiveScope('local');
  await rm(tmp, { recursive: true, force: true });
});

describe('runBootMigrations', () => {
  it('fresh profile: writes every marker and flag, nothing else to do', async () => {
    const r = await runBootMigrations({ warn });

    expect(warn).not.toHaveBeenCalled();
    expect(r.configShared).toBe(true);
    expect(Object.keys(r.stepsMs)).toEqual([
      'partition', 'first_launch', 'config', 'uuid_rename', 'defaults_to_world', 'locale', 'cloud_default', 'playtime',
    ]);
    expect(await exists(paths.partitionMarkerPath())).toBe(true);
    expect(await exists(paths.migrationManifestPath())).toBe(true);
    const cfg = await loadConfig();
    expect(cfg.defaults_to_world_migrated).toBe(true);
    expect(cfg.total_playtime_backfilled).toBe(true);
    expect(cfg.total_playtime_ms ?? 0).toBe(0);
    expect(cfg.ui_language).toBeUndefined(); // en system: no write
  });

  it('current profile: one config read, no library listing, no writes', async () => {
    await seedCurrentProfile();
    const before = await snapshotTree(tmp);

    const r = await runBootMigrations({ warn });

    expect(warn).not.toHaveBeenCalled();
    expect(r.configShared).toBe(true);
    expect(loadConfig).toHaveBeenCalledTimes(1);
    expect(listCharacters).not.toHaveBeenCalled();
    // Only the three shipped characters' files are read.
    expect(vi.mocked(getCharacter).mock.calls.map((c) => c[0]).sort()).toEqual(
      Object.values(DEFAULT_CHARACTER_UUIDS).sort(),
    );
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('current profile: a shipped character that drifted from its World shape is still healed', async () => {
    await seedCurrentProfile();
    const lyra = DEFAULT_CHARACTER_UUIDS.lyra;
    // A stray (not in the index) partially-converted copy, as an older build
    // of the heal or a cache write could leave it.
    await writeJson(
      paths.characterPath(lyra),
      character(lyra, { name: 'Lyra', slug: 'lyra', kind: 'world', shared: true, owner: DEFAULT_CHARACTERS_OWNER, portrait_image: './img/lyra.png' }),
    );

    await runBootMigrations({ warn });

    const healed = JSON.parse(await readFile(paths.characterPath(lyra), 'utf8'));
    expect(healed.kind).toBe('custom');
    expect(healed.owner).toBe(DEFAULT_CHARACTERS_OWNER);
    expect(healed.portrait_image).toBeNull();
    expect(healed.cloud_updated_at).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a shipped character file that fails to load is skipped, as listCharacters did', async () => {
    await seedCurrentProfile();
    await mkdir(paths.charactersDir(), { recursive: true });
    await writeFile(paths.characterPath(DEFAULT_CHARACTER_UUIDS.marv), '{"id": 42}', 'utf8');
    const before = await readFile(paths.characterPath(DEFAULT_CHARACTER_UUIDS.marv), 'utf8');

    await runBootMigrations({ warn });

    expect(await readFile(paths.characterPath(DEFAULT_CHARACTER_UUIDS.marv), 'utf8')).toBe(before);
    expect(warn).not.toHaveBeenCalled();
    expect((await loadConfig()).defaults_to_world_migrated).toBe(true);
  });

  it('oldest layout (unpartitioned, slug-keyed, no markers): every migration runs', async () => {
    // Pre-partition: per-account data directly under <userData>/.
    const root = tmp;
    const write = (rel: string, data: unknown) => writeJson(path.join(root, rel), data);
    await write('config.json', { preferred_name: 'Player', added_default_ids: ['sui'] });
    await write('characters/sui.json', character('sui', {
      name: 'Sui', kind: undefined, is_default: true, shared: false, playtime_ms: 5000, portrait_image: './img/sui.png',
    }));
    await write('characters/pip.json', character('pip', { name: 'Pip', playtime_ms: 7000 }));
    await write('characters/index.json', { version: 1, order: ['sui', 'pip'] });
    await mkdir(path.join(root, 'memory', 'pip'), { recursive: true });
    await writeFile(path.join(root, 'memory', 'pip', 'MEMORY.md'), 'remembers the river\n', 'utf8');

    const r = await runBootMigrations({ warn });
    expect(warn).not.toHaveBeenCalled();
    expect(r.configShared).toBe(true);

    // 0b partition: moved into profiles/local, marker written.
    expect(await exists(path.join(root, 'config.json'))).toBe(false);
    expect(await exists(paths.partitionMarkerPath())).toBe(true);
    // 1a UUID rename: index holds UUIDs, sui got its frozen id, memory followed.
    const index = JSON.parse(await readFile(paths.indexPath(), 'utf8')) as { order: string[] };
    const sui = DEFAULT_CHARACTER_UUIDS.sui;
    expect(index.order[0]).toBe(sui);
    const pipId = index.order[1];
    expect(pipId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await readFile(path.join(paths.memoryDir(pipId), 'MEMORY.md'), 'utf8')).toBe('remembers the river\n');
    expect(await exists(paths.migrationManifestPath())).toBe(true);
    // 1b-1 defaults→World heal of the old is_default copy.
    const suiRow = JSON.parse(await readFile(paths.characterPath(sui), 'utf8'));
    expect(suiRow.is_default).toBe(false);
    expect(suiRow.owner).toBe(DEFAULT_CHARACTERS_OWNER);
    expect(suiRow.kind).toBe('custom');
    expect(suiRow.shared).toBe(true);
    expect(suiRow.portrait_image).toBeNull();
    // Config: added-defaults backfill, Home move, playtime backfill.
    const cfg = await loadConfig();
    expect(cfg.preferred_name).toBe('Player');
    expect(cfg.added_defaults_backfilled).toBe(true);
    expect(cfg.defaults_to_world_migrated).toBe(true);
    expect(cfg.added_world_ids).toContain(sui);
    expect(cfg.added_default_ids ?? []).not.toContain(sui);
    expect(cfg.total_playtime_backfilled).toBe(true);
    expect(cfg.total_playtime_ms).toBe(12000);
  });

  it('profile from before the later flags (partitioned + UUIDs, no config flags) gets them all', async () => {
    const sui = DEFAULT_CHARACTER_UUIDS.sui;
    const now = '2026-06-01T00:00:00.000Z';
    await writeJson(paths.partitionMarkerPath(), { version: 1, partitionedAt: now, movedCount: 3 });
    await writeJson(paths.migrationManifestPath(), { migratedAt: now, entries: [] });
    await writeJson(paths.characterPath(sui), character(sui, { name: 'Sui', slug: 'sui', is_default: true, kind: 'world', playtime_ms: 3000 }));
    await writeJson(paths.characterPath(USER_ID), character(USER_ID, { playtime_ms: 4000 }));
    await writeJson(paths.indexPath(), { version: 1, order: [sui, USER_ID] });
    await writeJson(paths.configPath(), { preferred_name: 'Player' });

    await runBootMigrations({ warn });

    const cfg = await loadConfig();
    expect(cfg.added_defaults_backfilled).toBe(true);
    expect(cfg.defaults_to_world_migrated).toBe(true);
    // The backfill put sui on Home, then the World move carried it across.
    expect(cfg.added_world_ids).toContain(sui);
    expect(cfg.added_default_ids ?? []).not.toContain(sui);
    expect(cfg.total_playtime_ms).toBe(7000);
    const suiRow = JSON.parse(await readFile(paths.characterPath(sui), 'utf8'));
    expect(suiRow.is_default).toBe(false);
    expect(suiRow.kind).toBe('custom');
  });

  it('a failing step is logged with its old message and the later steps still run', async () => {
    vi.mocked(runUuidRenameMigration).mockRejectedValueOnce(new Error('boom'));
    vi.mocked(runDefaultsToWorldMigration).mockRejectedValueOnce(new Error('bang'));

    await runBootMigrations({ warn });

    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      'uuid-rename migration failed: boom',
      'defaults→world migration failed: bang',
    ]);
    // Steps after the failures ran: the playtime backfill flag landed, and
    // the failed rename's marker is still absent so the next launch retries.
    expect((await loadConfig()).total_playtime_backfilled).toBe(true);
    expect(await exists(paths.migrationManifestPath())).toBe(false);
  });

  it('a failed shared config read falls back to each step reading for itself', async () => {
    await seedCurrentProfile();
    vi.mocked(loadConfig).mockRejectedValueOnce(new Error('EACCES'));

    const r = await runBootMigrations({ warn });

    expect(r.configShared).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    // The shared read plus one per config-gated step (added-defaults
    // backfill, defaults heal, locale; playtime reads inside configStore).
    expect(vi.mocked(loadConfig).mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});
