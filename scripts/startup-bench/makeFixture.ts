/**
 * T723 startup bench: write a SYNTHETIC Sei userData that looks like a
 * long-time user's (no real user data). Two shapes:
 *
 *   current  a profile already on this build's layout: every one-shot marker
 *            and config flag set, characters keyed by UUID, the three
 *            shipped characters already in their World shape.
 *   legacy   the oldest layout the migrations still handle: global
 *            (unpartitioned) config + slug-keyed characters, no markers.
 *
 * Usage: npx tsx scripts/startup-bench/makeFixture.ts <userDataDir> [current|legacy] [characterCount]
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CharacterSchema, UserConfigSchema } from '../../src/shared/characterSchema';
import { DEFAULT_CHARACTER_UUIDS, DEFAULT_CHARACTERS_OWNER } from '../../src/shared/defaultCharacters';

const [root, shape = 'current', countArg = '12'] = process.argv.slice(2);
if (!root) {
  console.error('usage: makeFixture.ts <userDataDir> [current|legacy] [characterCount]');
  process.exit(2);
}
const count = Math.max(3, Number(countArg) || 12);

// Deterministic filler so every run writes the same bytes.
const LOREM =
  'She grew up on the edge of a river town and learned to read the weather from the way the reeds bent. ' +
  'She talks fast when excited, trails off when tired, and keeps a running list of things to build next. ';
const text = (n: number): string => LOREM.repeat(Math.ceil(n / LOREM.length)).slice(0, n);

/** Time of the first chat row; one row a minute after it. */
const CHAT_START = Date.parse('2026-12-01T07:00:00.000Z');

const write = (p: string, data: unknown): void => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n');
};

rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });

const legacy = shape === 'legacy';
const profile = legacy ? root : path.join(root, 'profiles', 'local');
const defaults = [
  { slug: 'sui', id: DEFAULT_CHARACTER_UUIDS.sui, name: 'Sui' },
  { slug: 'lyra', id: DEFAULT_CHARACTER_UUIDS.lyra, name: 'Lyra' },
  { slug: 'marv', id: DEFAULT_CHARACTER_UUIDS.marv, name: 'Marv' },
];
const ids: string[] = [];
const playtimes: number[] = [];

for (let i = 0; i < count; i++) {
  const d = defaults[i];
  const id = d ? (legacy ? d.slug : d.id) : legacy ? `companion${i}` : randomUUID();
  const name = d ? d.name : `Companion ${i}`;
  const playtime = 60_000 * (i + 1) * 17;
  ids.push(id);
  playtimes.push(playtime);
  const character = {
    id,
    kind: d && legacy ? 'world' : 'custom',
    public_id: null,
    name,
    persona: { source: text(1200), expanded: text(9000) },
    is_default: Boolean(d && legacy),
    shared: Boolean(d),
    slug: d ? d.slug : null,
    owner: d ? (legacy ? null : DEFAULT_CHARACTERS_OWNER) : null,
    metadata: {
      description: text(300),
      voice: { provider: 'sei', voice_id: `voice-${i}`, pitch: 1.1, speed: 1 },
      games: {
        stardew: { look: { hair: 3, shirt: 12, pants: 4, accessory: 0 }, notes: text(400) },
        minecraft: { notes: text(400) },
      },
      tags: ['cozy', 'builder', 'talkative'],
    },
    created: '2026-06-01T10:00:00.000Z',
    last_launched: '2026-12-01T10:00:00.000Z',
    last_chatted: '2026-12-01T10:30:00.000Z',
    playtime_ms: playtime,
    portrait_image: `${id}.png`,
    skin: { source: 'upload', mojang_username: null, png_sha256: 'a'.repeat(64), applied_at: '2026-06-01T10:00:00.000Z' },
    username: `Comp${i}`,
    cloud_updated_at: d ? '2026-11-01T00:00:00.000Z' : null,
    description: text(300),
  };
  // Every fixture character must load (only the legacy shape's slug ids are not UUIDs yet).
  if (!legacy) CharacterSchema.parse(character);
  write(path.join(profile, 'characters', `${id}.json`), character);
  write(path.join(profile, 'skins', `${id}.png`), Buffer.alloc(4096, i));
  write(path.join(profile, 'portraits', `${id}.png`), Buffer.alloc(64 * 1024, i));
  write(path.join(profile, 'memory', id, 'MEMORY.md'), text(6000));
  write(
    path.join(profile, 'memory', id, 'chat.jsonl'),
    Array.from({ length: 200 }, (_, n) => JSON.stringify({ id: `${id}-${n}`, role: n % 2 ? 'companion' : 'user', text: text(120), ts: CHAT_START + n * 60_000 })).join('\n') + '\n',
  );
}
write(path.join(profile, 'characters', 'index.json'), { version: 1, order: ids });

const config: Record<string, unknown> = {
  ...UserConfigSchema.parse({}),
  preferred_name: 'Player',
  ai_backend_kind: 'local',
};
if (!legacy) {
  Object.assign(config, {
    added_defaults_backfilled: true,
    defaults_to_world_migrated: true,
    total_playtime_backfilled: true,
    total_playtime_ms: playtimes.reduce((a, b) => a + b, 0),
    added_world_ids: [DEFAULT_CHARACTER_UUIDS.sui],
  });
}
write(path.join(profile, 'config.json'), config);
write(path.join(root, 'skin-setup-state.json'), { hasRunOnce: true, enabledInstallIds: [], lastSkinServerPort: null, lastRunAt: null });

if (!legacy) {
  const now = '2026-06-01T10:00:00.000Z';
  write(path.join(root, 'install-marker.json'), { kind: 'fresh', first_launch_at: now, app_version: '0.6.0' });
  write(path.join(root, 'profiles-partitioned.json'), { version: 1, partitionedAt: now, movedCount: 0 });
  write(path.join(root, 'migration-uuid-rename.json'), { migratedAt: now, entries: [] });
}
console.log(`fixture: ${shape} profile, ${count} characters at ${root}`);
