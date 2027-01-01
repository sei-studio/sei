import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsString } from '../analyticsText';
import { NEW_FACE_ANSWERS } from '../../shared/newFace';
import { NEW_FACE_STATES } from '../../shared/seilinkTelemetry';
import { ANIMA_TRIGGERS, animaPackId, isAnimaPackId } from '../../shared/anima';
import { lookPending } from '../../shared/seilinkEntrance';
import { AnimaPackError, AnimaPackStore, sha256Hex, type SparePolicy } from './animaPacks';
import { AnimaClient, AnimaNoSession, CHECK_TTL_MS, FAST_POLL_FROM_MS, FAST_POLL_MS, ORDER_POLL_MAX_MS, POLL_MAX_MS, type AnimaClientDeps, type ProxyReply } from './animaClient';

const CHAR = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
const NO_SPARE: SparePolicy = { count: 0, maxAgeMs: 0, maxBytes: 0 };
const MANIFEST = { format: 'sei-facepack', version: 1, character: 'Sui', canvas: [512, 768], expressions: { neutral: {} } };

async function packZip(files: Record<string, string | Uint8Array> = {}): Promise<Uint8Array> {
  const z = new JSZip();
  z.file('facepack.json', JSON.stringify(MANIFEST));
  z.file('frames/neutral/base.webp', new Uint8Array([1, 2, 3]));
  for (const [k, v] of Object.entries(files)) z.file(k, v);
  return z.generateAsync({ type: 'uint8array', compression: 'STORE' });
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'anima-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('AnimaPackStore', () => {
  it('installs a verified pack and serves its files', async () => {
    const store = new AnimaPackStore(() => root);
    const zip = await packZip();
    const sha = sha256Hex(zip);
    const r = await store.install(zip, sha);
    expect(r.id).toBe(animaPackId(sha));
    expect(isAnimaPackId(r.id)).toBe(true);
    expect(r.files).toBe(2);
    expect((await store.manifest(r.id))?.character).toBe('Sui');
    expect(await store.filePath(r.id, 'frames/neutral/base.webp')).toBe(path.join(root, 'packs', r.id, 'frames/neutral/base.webp'));
    expect(await store.filePath(r.id, '../index.json')).toBeNull();
    expect(await store.filePath(r.id, 'frames/missing.webp')).toBeNull();
    // A second install of the same bytes is a no-op.
    expect((await store.install(zip, sha)).files).toBe(0);
  });

  it('installs a pack format 2 archive (AVIF frames, 261124)', async () => {
    const store = new AnimaPackStore(() => root);
    const zip = await packZip({ 'frames/neutral/c.avif': new Uint8Array([4, 5]), 'frames/neutral/c_eyes_half.avif': new Uint8Array([6]) });
    const r = await store.install(zip, sha256Hex(zip));
    expect(r.files).toBe(4);
    expect(await store.filePath(r.id, 'frames/neutral/c.avif')).toBe(path.join(root, 'packs', r.id, 'frames/neutral/c.avif'));
  });

  it('refuses a hash mismatch, unsafe entries and a pack without a manifest', async () => {
    const store = new AnimaPackStore(() => root);
    const zip = await packZip();
    await expect(store.install(zip, 'f'.repeat(64))).rejects.toMatchObject({ code: 'hash_mismatch' });

    const evil = new JSZip();
    evil.file('facepack.json', JSON.stringify(MANIFEST));
    evil.file('frames\\escape.webp', new Uint8Array([1]));
    const evilZip = await evil.generateAsync({ type: 'uint8array' });
    await expect(store.install(evilZip, sha256Hex(evilZip))).rejects.toBeInstanceOf(AnimaPackError);

    const exe = await packZip({ 'run.exe': 'x' });
    await expect(store.install(exe, sha256Hex(exe))).rejects.toMatchObject({ code: 'bad_entry' });

    const bare = new JSZip();
    bare.file('frames/a.webp', new Uint8Array([1]));
    const bareZip = await bare.generateAsync({ type: 'uint8array' });
    await expect(store.install(bareZip, sha256Hex(bareZip))).rejects.toMatchObject({ code: 'no_manifest' });

    const badManifest = new JSZip();
    badManifest.file('facepack.json', '{"format":"other"}');
    const bmZip = await badManifest.generateAsync({ type: 'uint8array' });
    await expect(store.install(bmZip, sha256Hex(bmZip))).rejects.toMatchObject({ code: 'no_manifest' });

    // Nothing half-written was left behind.
    const left = await readdir(path.join(root, 'packs')).catch(() => []);
    expect(left).toEqual([]);
  });

  it('maps characters to packs and prunes the rest', async () => {
    const store = new AnimaPackStore(() => root);
    const a = await packZip();
    const b = await packZip({ 'frames/extra.webp': new Uint8Array([9]) });
    const ia = await store.install(a, sha256Hex(a));
    const ib = await store.install(b, sha256Hex(b));
    await store.setEntry(CHAR, { pack_sha256: sha256Hex(b), portrait_hash: 'p', portrait_ref: 'r', checked_at: 1 });
    expect(await store.packIdFor(CHAR)).toBe(ib.id);
    await mkdir(path.join(root, 'packs', '.tmp-an-leftover'), { recursive: true });
    await writeFile(path.join(root, 'packs', 'unrelated.txt'), 'x');
    expect(await store.prune(false, NO_SPARE)).toBe(1);
    expect(await store.hasPack(ia.id)).toBe(false);
    expect(await store.prune(true, NO_SPARE)).toBe(1);
    expect((await readdir(path.join(root, 'packs'))).sort()).toEqual([ib.id, 'unrelated.txt'].sort());
    // The index survives a reload.
    const again = new AnimaPackStore(() => root);
    expect((await again.entry(CHAR))?.portrait_ref).toBe('r');
  });
});

// ── AnimaClient ─────────────────────────────────────────────────────────────

interface Harness {
  client: AnimaClient;
  store: AnimaPackStore;
  calls: Array<{ method: string; path: string }>;
  bodies: unknown[];
  events: Array<Record<string, unknown>>;
  statuses: string[];
  /** 261106: every stage push (onProgress), as `stage` or `stage:failure`. */
  stages: string[];
  ready: string[];
  timers: Array<{ fn: () => Promise<void> | void; ms: number }>;
  replies: Array<ProxyReply | { status: number; body: unknown } | Error>;
  clock: { t: number };
  /** 261124: how many downloads were started. */
  downloads: number;
  set(
    o: Partial<{
      online: boolean;
      ref: string | null | undefined;
      zip: Uint8Array;
      avatar: { avatarId: string; rev: string } | null;
      /** A download waits for this before it answers. */
      gate: Promise<void> | null;
    }>,
  ): void;
  /** 261227: called on every stage push. */
  onApi?: () => void;
  onStage?: () => void;
  /** Run the next timer. */
  tick(): Promise<void>;
}

async function harness(): Promise<Harness> {
  const store = new AnimaPackStore(() => root);
  const h: Partial<Harness> = { calls: [], bodies: [], events: [], statuses: [], stages: [], ready: [], timers: [], replies: [], clock: { t: 1_000_000 }, downloads: 0 };
  const opts = {
    online: true,
    ref: 'sui.png|t1|1' as string | null | undefined,
    zip: await packZip(),
    avatar: null as { avatarId: string; rev: string } | null,
    gate: null as Promise<void> | null,
  };
  h.set = (o) => Object.assign(opts, o);
  const deps: AnimaClientDeps = {
    api: async (method, p, body) => {
      h.calls!.push({ method, path: p });
      h.bodies!.push(body);
      h.onApi?.();
      const r = h.replies!.shift();
      if (!r) throw new Error('no reply queued');
      if (r instanceof Error) throw r;
      if ('status' in r && typeof (r as { status: unknown }).status === 'number') return r as { status: number; body: unknown };
      return { status: 200, body: r };
    },
    online: () => opts.online,
    download: async () => {
      h.downloads!++;
      const zip = opts.zip;
      if (opts.gate) await opts.gate;
      return zip;
    },
    store,
    portraitRef: async () => opts.ref,
    avatarFor: async () => opts.avatar,
    capture: (_e, props) => h.events!.push(props),
    onReady: (id) => h.ready!.push(id),
    onStatus: (s) => h.statuses!.push(s.state),
    onProgress: (s) => {
      h.stages!.push(s.failure ? `${s.stage}:${s.failure}` : String(s.stage));
      h.onStage?.();
    },
    now: () => h.clock!.t,
    setTimeout: (fn, ms) => {
      const t = { fn, ms };
      h.timers!.push(t);
      return t;
    },
    clearTimeout: (t) => {
      const i = h.timers!.indexOf(t as { fn: () => Promise<void> | void; ms: number });
      if (i >= 0) h.timers!.splice(i, 1);
    },
  };
  h.client = new AnimaClient(deps);
  h.store = store;
  h.tick = async () => {
    const t = h.timers!.shift();
    if (!t) throw new Error('no timer');
    h.clock!.t += t.ms;
    await t.fn();
  };
  return h as Harness;
}

function readyReply(zip: Uint8Array, portrait = 'p1'): ProxyReply {
  return { state: 'ready', portrait_hash: portrait, pack: { url: 'https://x.supabase.co/sign/pack.zip', sha256: sha256Hex(zip), bytes: zip.byteLength, expires_in: 3600 } };
}

describe('AnimaClient', () => {
  it('requests, polls a running bake, installs the pack and tells the views', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push({ state: 'queued', portrait_hash: 'p1', created: true });
    const s = await h.client.prepare(CHAR, 'host_start');
    expect(s.state).toBe('preparing');
    expect(h.calls).toEqual([{ method: 'POST', path: '/anima/v1/request' }]);
    expect(h.bodies[0]).toEqual({ character_id: CHAR, pack_format: 2 });
    expect(h.timers[0].ms).toBe(4_000);

    h.replies.push({ state: 'running', portrait_hash: 'p1' });
    await h.tick();
    expect(h.calls[1]).toEqual({ method: 'GET', path: `/anima/v1/status/${CHAR}?pack_format=2` });

    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.client.status(CHAR).state).toBe('ready');
    expect(h.ready).toEqual([CHAR]);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zip)));
    expect(h.statuses).toEqual(['preparing', 'ready']);
    const phases = h.events.map((e) => e.phase);
    expect(phases).toEqual(['requested', 'ready']);
    expect(h.events[0]).toMatchObject({ trigger: 'host_start', state: 'queued', created: true });
    expect(h.events[1]).toMatchObject({ from_cache: false, source: 'baked', wait_ms: 8_000, bytes: zip.byteLength, pack_format: 1 });
    // 261129: where the wait went (the harness clock only moves on timers).
    expect(h.events[0]).toMatchObject({ request_ms: 0 });
    expect(h.events[1]).toMatchObject({ request_ms: 0, bake_ms: 8_000, polls: 2, download_ms: 0, install_ms: 0 });
    expect(h.timers).toEqual([]);
  });

  it('polls every 2 s while bakes usually land (261129)', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1', created: true });
    await h.client.prepare(CHAR, 'host_start');
    const fast: number[] = [];
    // Up to 3 minutes of a running bake.
    while (h.clock.t - 1_000_000 < 180_000) {
      fast.push(h.timers[0].ms);
      h.replies.push({ state: 'running', portrait_hash: 'p1' });
      await h.tick();
    }
    const at = (i: number): number => fast.slice(0, i).reduce((a, b) => a + b, 0);
    // 4 s until 20 s in, 2 s until 2 minutes, then 15 s.
    expect(fast.slice(0, FAST_POLL_FROM_MS / 4_000)).toEqual(Array(FAST_POLL_FROM_MS / 4_000).fill(4_000));
    expect(fast.filter((d, i) => at(i) >= 20_000 && at(i) < 120_000).every((d) => d === FAST_POLL_MS)).toBe(true);
    expect(fast.filter((d, i) => at(i) >= 120_000)[0]).toBe(15_000);
  });

  it('reports each stage of a bake (the WorldLink intro paces its lines on them)', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push({ state: 'queued', portrait_hash: 'p1', created: true });
    const pending = h.client.prepare(CHAR, 'editor');
    // Before the first await: a caller reading status() right away sees this run.
    expect(h.client.status(CHAR).stage).toBe('checking');
    await pending;
    expect(h.client.status(CHAR)).toMatchObject({ state: 'preparing', stage: 'queued' });
    h.replies.push({ state: 'running', portrait_hash: 'p1' });
    await h.tick();
    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.stages).toEqual(['checking', 'requesting', 'queued', 'running', 'downloading', 'ready']);
    // A second open with the pack on disk: checking, then ready (no network).
    h.stages.length = 0;
    await h.client.prepare(CHAR, 'host_start');
    expect(h.stages).toEqual(['checking', 'ready']);
  });

  it('ends a stage run with how it failed, or unavailable when no pack will come', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1' });
    await h.client.prepare(CHAR, 'host_start');
    h.replies.push({ state: 'failed', portrait_hash: 'p1' });
    await h.tick();
    expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'bake_failed' });

    h.replies.push({ state: 'deferred', reason: 'user_cap', portrait_hash: 'p1' });
    await h.client.prepare(CHAR, 'host_start');
    expect(h.client.status(CHAR).stage).toBe('unavailable');
    expect(h.client.status(CHAR).failure).toBeUndefined();

    h.replies.push(new Error('ECONNRESET'));
    await h.client.prepare(CHAR, 'host_start');
    expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'network' });

    h.replies.push({ status: 500, body: { error: 'x' } });
    await h.client.prepare(CHAR, 'host_start');
    expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'http' });

    h.set({ online: false });
    await h.client.prepare(CHAR, 'host_start');
    expect(h.client.status(CHAR).stage).toBe('offline');

    h.client.reset();
    expect(h.client.status(CHAR).stage).toBeUndefined();
  });

  it('uses the pack on disk without the network while her portrait is unchanged', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push(readyReply(zip));
    await h.client.prepare(CHAR, 'host_start');
    expect(h.events.at(-1)).toMatchObject({ phase: 'ready', from_cache: true, source: 'cloud_cache' });
    h.calls.length = 0;

    await h.client.prepare(CHAR, 'editor');
    expect(h.calls).toEqual([]);
    expect(h.client.status(CHAR).state).toBe('ready');

    // Stale check, or a new portrait: ask again.
    h.clock.t += CHECK_TTL_MS + 1;
    h.replies.push(readyReply(zip));
    await h.client.prepare(CHAR, 'editor');
    expect(h.calls).toHaveLength(1);
    expect(h.ready).toEqual([CHAR]); // same pack: no second re-resolve
  });

  it('does nothing offline or signed out, and keeps quiet on final verdicts', async () => {
    const h = await harness();
    h.set({ online: false });
    expect((await h.client.prepare(CHAR, 'editor')).state).toBe('idle');
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([{ phase: 'skipped', reason: 'offline', trigger: 'editor' }]);

    h.set({ online: true });
    h.replies.push(new AnimaNoSession());
    expect((await h.client.prepare(CHAR, 'host_start')).state).toBe('idle');
    expect(h.events.at(-1)).toMatchObject({ phase: 'skipped', reason: 'signed_out' });

    h.replies.push({ state: 'no_pack', portrait_hash: 'p1' });
    expect((await h.client.prepare(CHAR, 'editor')).state).toBe('idle');
    expect(h.events.at(-1)).toMatchObject({ phase: 'no_pack', trigger: 'editor' });

    h.replies.push({ state: 'deferred', reason: 'budget', portrait_hash: 'p1' });
    await h.client.prepare(CHAR, 'host_start');
    expect(h.events.at(-1)).toMatchObject({ phase: 'deferred', reason: 'budget' });

    h.replies.push({ status: 404, body: { error: 'not_found' } });
    await h.client.prepare(CHAR, 'host_restore');
    expect(h.events.at(-1)).toMatchObject({ phase: 'unavailable', reason: 'not_found' });
    expect(h.statuses).toEqual([]);
    expect(h.timers).toEqual([]);
    expect(h.ready).toEqual([]);
  });

  it('a pack whose sha256 does not match is not installed', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push({ ...readyReply(zip), pack: { ...readyReply(zip).pack!, sha256: 'a'.repeat(64) } });
    await h.client.prepare(CHAR, 'host_start');
    // The bytes came over the network even though they were refused.
    expect(h.events.at(-1)).toMatchObject({ phase: 'failed', reason: 'hash_mismatch', bytes: zip.byteLength });
    expect(await h.store.packIdFor(CHAR)).toBeNull();
    expect(h.ready).toEqual([]);
  });

  it('keeps polling through network blips, backs off on 429, and stops at reset', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1' });
    await h.client.prepare(CHAR, 'host_start');
    h.replies.push(new Error('ECONNRESET'));
    await h.tick();
    expect(h.timers).toHaveLength(1);
    h.replies.push({ status: 429, body: { error: 'rate_limited' } });
    await h.tick();
    expect(h.timers[0].ms).toBe(60_000);
    h.client.reset();
    expect(h.timers).toEqual([]);
    expect(h.client.status(CHAR).state).toBe('idle');
  });

  it('a portrait edit re-checks until the cloud has the new portrait', async () => {
    const h = await harness();
    const zipA = await packZip();
    h.set({ zip: zipA });
    h.replies.push(readyReply(zipA, 'old'));
    await h.client.prepare(CHAR, 'host_start');
    expect(h.ready).toEqual([CHAR]);

    h.set({ ref: 'sui.png|t1|2' });
    await h.client.portraitMaybeChanged(CHAR);
    expect(h.timers).toHaveLength(1);
    // First look: the cloud row still has the old portrait.
    h.replies.push(readyReply(zipA, 'old'));
    await h.tick();
    expect(h.timers).toHaveLength(1);
    // Then the new portrait is being baked, then it is ready.
    h.replies.push({ state: 'queued', portrait_hash: 'new' });
    await h.tick();
    const zipB = await packZip({ 'frames/b.webp': new Uint8Array([7]) });
    h.set({ zip: zipB });
    h.replies.push(readyReply(zipB, 'new'));
    await h.tick();
    expect(h.ready).toEqual([CHAR, CHAR]);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zipB)));
    expect((await h.store.entry(CHAR))?.portrait_ref).toBe('sui.png|t1|2');
    // The prune after a delay keeps the old pack as a spare (261124): switching back needs no download.
    expect(h.timers).toHaveLength(1);
    await h.tick();
    expect(await h.store.hasPack(animaPackId(sha256Hex(zipA)))).toBe(true);
    expect(await h.store.prune(false, NO_SPARE)).toBe(1);
    expect(await h.store.hasPack(animaPackId(sha256Hex(zipA)))).toBe(false);
  });

  it('a new portrait with no pack drops her old face set', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push(readyReply(zip, 'old'));
    await h.client.prepare(CHAR, 'host_start');
    h.set({ ref: 'sui.png|t2|3' });
    h.replies.push({ state: 'no_pack', portrait_hash: 'new' });
    await h.client.prepare(CHAR, 'editor');
    expect(await h.store.packIdFor(CHAR)).toBeNull();
    expect(h.client.status(CHAR).state).toBe('idle');
    expect(h.ready).toEqual([CHAR, CHAR]);
  });

  it('reports what a view showed once per kind and surface', async () => {
    const h = await harness();
    h.client.noteShown(CHAR, 'portrait', 'desktop');
    h.client.noteShown(CHAR, 'portrait', 'desktop');
    h.client.noteShown(CHAR, 'facepack', 'desktop');
    h.client.noteShown('not-a-uuid', 'facepack', 'desktop');
    h.client.noteShown(CHAR, 'live2d', 'editor', { l2d_ids: 'standard', l2d_mouth: true });
    expect(h.events).toEqual([
      { phase: 'shown', avatar_kind: 'portrait', surface: 'desktop', anima_state: 'idle' },
      { phase: 'shown', avatar_kind: 'facepack', surface: 'desktop', anima_state: 'idle' },
      { phase: 'shown', avatar_kind: 'live2d', surface: 'editor', anima_state: 'idle', l2d_ids: 'standard', l2d_mouth: true },
    ]);
  });

  it('ignores ids that are not cloud uuids', async () => {
    const h = await harness();
    await h.client.prepare('local-only', 'editor');
    expect(h.calls).toEqual([]);
  });
});

describe('AnimaClient per-avatar bakes (261106)', () => {
  // `rev` is the row's opaque content tag (not its hash, which non-owners never get).
  const AV1 = { avatarId: '11111111-2222-4333-8444-555555555555', rev: 'a'.repeat(32) };
  const AV2 = { avatarId: '66666666-7777-4888-8999-000000000000', rev: 'b'.repeat(32) };
  const H1 = 'a'.repeat(64);
  const H2 = 'b'.repeat(64);

  it('asks for the library avatar that plays and re-asks when it changes', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip, avatar: AV1 });
    h.replies.push({ state: 'queued', portrait_hash: H1, created: true });
    await h.client.prepare(CHAR, 'editor');
    expect(h.bodies[0]).toEqual({ character_id: CHAR, avatar_id: AV1.avatarId, pack_format: 2 });
    h.replies.push(readyReply(zip, H1));
    await h.tick();
    expect(h.calls[1]).toEqual({ method: 'GET', path: `/anima/v1/status/${CHAR}?avatar_id=${AV1.avatarId}&pack_format=2` });
    expect((await h.store.entry(CHAR))?.portrait_ref).toBe(`avatar:${AV1.avatarId}:${AV1.rev}`);

    // Same avatar: nothing to ask.
    h.calls.length = 0;
    await h.client.avatarChanged(CHAR);
    expect(h.calls).toEqual([]);

    // The owner made another portrait the default: asked right away, for that one.
    h.set({ avatar: AV2 });
    const zip2 = await packZip({ 'frames/extra.webp': new Uint8Array([7]) });
    h.set({ zip: zip2 });
    h.replies.push(readyReply(zip2, H2));
    await h.client.avatarChanged(CHAR);
    expect(h.bodies.at(-1)).toEqual({ character_id: CHAR, avatar_id: AV2.avatarId, pack_format: 2 });
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zip2)));
  });

  it('falls back to the per-character request without a library avatar', async () => {
    const h = await harness();
    h.set({ avatar: null });
    h.replies.push({ state: 'no_pack', portrait_hash: 'p1', reason: 'qc' });
    await h.client.prepare(CHAR, 'editor');
    expect(h.bodies[0]).toEqual({ character_id: CHAR, pack_format: 2 });
  });
});

// ── cloud cut-outs (261118) ─────────────────────────────────────────────────

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3]);
const PNG2 = new Uint8Array([...PNG, 4]);

function cutoutReply(png: Uint8Array, portrait = 'p1'): ProxyReply {
  return { state: 'no_pack', portrait_hash: portrait, cutout: { url: 'https://x.supabase.co/sign/cutout.png', sha256: sha256Hex(png), bytes: png.byteLength, expires_in: 3600 } };
}

describe('AnimaClient new faces (270102)', () => {
  const PATH = `/anima/v1/status/${CHAR}?pack_format=2`;
  const refused = (status: number, body: unknown): { status: number; body: unknown } => ({ status, body });
  const faceEvents = (h: Harness): unknown[] => h.events.filter((e) => 'action' in e);

  it('orders at the price on screen, follows the bake and says when it is ready', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip, avatar: { avatarId: '11111111-2222-4333-8444-555555555555', rev: 'a'.repeat(32) } });
    h.replies.push({ state: 'queued', portrait_hash: 'p1', created: true, own: true });
    expect(await h.client.order(CHAR, 1234)).toBe('making');
    expect(h.calls).toEqual([{ method: 'POST', path: '/anima/v1/faces' }]);
    expect(h.bodies[0]).toEqual({ character_id: CHAR, price_units: 1234, avatar_id: '11111111-2222-4333-8444-555555555555', pack_format: 2 });
    expect(h.client.status(CHAR).stage).toBe('queued');
    expect(await h.client.look(CHAR)).toBe('making');

    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.client.status(CHAR).state).toBe('ready');
    expect(h.ready).toEqual([CHAR]);
    expect(faceEvents(h)).toEqual([
      { character_id: CHAR, action: 'asked', answer: 'making' },
      { character_id: CHAR, action: 'ready', wait_ms: 4_000 },
    ]);
    // The strict check before PostHog (main/analyticsText.ts) leaves every value as it is.
    for (const e of faceEvents(h) as Array<Record<string, unknown>>) {
      for (const [k, v] of Object.entries(e)) if (typeof v === 'string') expect(analyticsString(k, v)).toBe(v);
    }
    for (const a of NEW_FACE_ANSWERS) expect(analyticsString('answer', a)).toBe(a);
    for (const s of NEW_FACE_STATES) expect(analyticsString('state', s)).toBe(s);
    // Nothing went through the request that hands out what exists.
    expect(h.calls.map((c) => c.method)).toEqual(['POST', 'GET']);
  });

  it('takes the place of a run that was only looking, and that run ends quietly', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1' });
    await h.client.prepare(CHAR, 'host_start');
    h.replies.push({ state: 'running', portrait_hash: 'p1' });
    expect(await h.client.order(CHAR, 5)).toBe('making');
    expect(h.timers).toHaveLength(1);
  });

  it('a refusal starts nothing and keeps the look she has', async () => {
    const h = await harness();
    const cases: Array<[{ status: number; body: unknown }, string]> = [
      [refused(403, { error: 'not_subscribed' }), 'not_subscribed'],
      [refused(402, { error: 'usage_empty', resets_at: '2027-01-04T00:00:00Z' }), 'usage_empty'],
      [refused(429, { error: 'limit', scope: 'person' }), 'limit_person'],
      [refused(429, { error: 'limit', scope: 'service' }), 'limit_service'],
      [refused(429, { error: 'rate_limited' }), 'error'],
      [refused(409, { error: 'price_changed', price_units: 9 }), 'price_changed'],
      [refused(503, { error: 'off' }), 'off'],
      [refused(503, { error: 'try_later' }), 'try_later'],
      [refused(404, null), 'error'],
    ];
    for (const [reply, answer] of cases) {
      h.replies.push(reply);
      expect(await h.client.order(CHAR, 5)).toBe(answer);
    }
    h.replies.push(new Error('ECONNRESET'), { state: 'none', own: true });
    expect(await h.client.order(CHAR, 5)).toBe('network');
    const never: ProxyReply[] = [{ state: 'no_pack', portrait_hash: 'p1', own: true }, { state: 'unavailable', reason: 'moderation' }, { state: 'failed', own: true, given_up: true }];
    for (const r of never) {
      h.replies.push(r);
      expect(await h.client.order(CHAR, 5)).toBe('refused');
    }
    h.replies.push({ state: 'unavailable', reason: 'portrait_unreadable' });
    expect(await h.client.order(CHAR, 5)).toBe('error');
    expect(await h.client.order('sui', 5)).toBe('error');
    expect(h.timers).toEqual([]);
    expect(h.stages).toEqual([]);
    expect(faceEvents(h)).toHaveLength(cases.length + 6);
  });

  it('says how an ordered face failed', async () => {
    const h = await harness();
    const queued: ProxyReply = { state: 'queued', portrait_hash: 'p1', own: true };
    for (const end of [{ state: 'failed', portrait_hash: 'p1' }, { state: 'no_pack', portrait_hash: 'p1' }] as ProxyReply[]) {
      h.replies.push(queued);
      await h.client.order(CHAR, 5);
      h.replies.push(end);
      await h.tick();
    }
    expect(h.events.filter((e) => e.action === 'failed').map((e) => e.error_class)).toEqual(['bake_failed', 'refused']);
    expect(h.timers).toEqual([]);
  });

  it('trouble on the way never ends an ordered face: it is followed until it is there', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push({ state: 'queued', portrait_hash: 'p1', own: true });
    expect(await h.client.order(CHAR, 5)).toBe('making');
    // A bad moment says nothing to the views.
    for (const bad of [new Error('ECONNRESET'), refused(500, null), refused(429, { error: 'rate_limited' })]) {
      h.replies.push(bad);
      await h.tick();
      expect(h.client.status(CHAR)).toMatchObject({ stage: 'queued' });
    }
    // An odd answer does, and never as "this picture has no face".
    for (const odd of [refused(404, null), refused(403, null), new AnimaNoSession(), { state: 'none', own: true }, { state: 'unavailable', reason: 'portrait_unreadable' }, { state: 'deferred' }] as Array<ProxyReply | { status: number; body: unknown } | Error>) {
      h.replies.push({ state: 'running', portrait_hash: 'p1' }, odd);
      await h.tick();
      await h.tick();
      expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'error' });
      expect(h.client.status(CHAR).noFace).toBeUndefined();
      expect(h.timers).toHaveLength(1);
    }
    expect(faceEvents(h)).toHaveLength(1); // asked
    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.client.status(CHAR)).toMatchObject({ state: 'ready', stage: 'ready' });
    expect(faceEvents(h)).toHaveLength(2);
    expect(faceEvents(h)[1]).toMatchObject({ action: 'ready' });
    expect(h.timers).toEqual([]);
  });

  it('a long queue: late after 25 minutes, followed past the two hours after which the cloud gives up', async () => {
    const h = await harness();
    const running: ProxyReply = { state: 'queued', portrait_hash: 'p1', own: true };
    h.replies.push(running);
    await h.client.order(CHAR, 5);
    const t0 = h.clock.t;
    while (h.clock.t - t0 < 125 * 60_000) {
      h.replies.push(running);
      await h.tick();
      if (h.clock.t - t0 < POLL_MAX_MS) expect(h.client.status(CHAR).stage).toBe('queued');
      else expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'timeout' });
    }
    expect(h.calls.length).toBeLessThan(250);
    h.replies.push({ state: 'failed', portrait_hash: 'p1', own: true });
    await h.tick();
    expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'bake_failed' });
    expect(faceEvents(h).at(-1)).toMatchObject({ action: 'failed', error_class: 'bake_failed' });
    expect(h.timers).toEqual([]);
  });

  it('but not for ever', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1', own: true });
    await h.client.order(CHAR, 5);
    for (let i = 0; h.timers.length > 0; i++) {
      expect(i).toBeLessThan(400);
      h.replies.push({ state: 'none', own: true });
      await h.tick();
    }
    expect(h.clock.t - 1_000_000).toBeGreaterThanOrEqual(ORDER_POLL_MAX_MS);
    expect(faceEvents(h).at(-1)).toMatchObject({ action: 'failed', error_class: 'error' });
    expect(h.client.status(CHAR).noFace).toBeUndefined();
  });

  it('a night with the laptop closed does not end it: the time asleep is not counted', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push({ state: 'queued', portrait_hash: 'p1', own: true });
    await h.client.order(CHAR, 5);
    for (const hours of [8, 8, 8]) {
      h.clock.t += hours * 3_600_000;
      h.replies.push(new Error('ENETDOWN')); // the first polls after waking find no network
      await h.tick();
      expect(h.timers).toHaveLength(1);
      expect(h.client.status(CHAR).stage).toBe('queued');
    }
    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.client.status(CHAR).stage).toBe('ready');
    expect(faceEvents(h).at(-1)).toMatchObject({ action: 'ready' });
  });

  it('another account while it was getting ready: nothing is asked or said for it', async () => {
    const h = await harness();
    // At every step before the first request.
    for (const step of ['refFor', 'entry', 'packIdFor'] as const) {
      const where = step === 'refFor' ? (h.client as unknown as Record<string, unknown>) : (h.store as unknown as Record<string, unknown>);
      const real = (where[step] as (...a: unknown[]) => Promise<unknown>).bind(where);
      if (step === 'packIdFor') vi.spyOn(h.store, 'entry').mockResolvedValue({ pack_sha256: 'a'.repeat(64), portrait_hash: 'p0', portrait_ref: 'sui.png|t1|1', checked_at: h.clock.t });
      where[step] = async (...a: unknown[]) => {
        const v = await real(...a);
        h.client.reset();
        return v;
      };
      await h.client.prepare(CHAR, 'host_start');
      where[step] = real;
      expect(h.client.inFlight(CHAR)).toBe(false);
      expect(h.client.status(CHAR)).toMatchObject({ state: 'idle' });
      expect(h.client.status(CHAR).stage).toBeUndefined();
    }
    expect(h.calls).toEqual([]);
    expect(h.timers).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('nor for a look that was being read', async () => {
    const h = await harness();
    h.onApi = () => h.client.reset();
    h.replies.push({ state: 'queued', portrait_hash: 'p1', own: true });
    expect(await h.client.look(CHAR)).toBe('other');
    expect(h.calls).toHaveLength(1);
    h.replies.push(new Error('timeout'));
    expect(await h.client.order(CHAR, 5)).toBe('error');
    expect(h.calls).toHaveLength(2);
    expect(h.client.inFlight(CHAR)).toBe(false);
  });

  it('a download that fails is tried again', async () => {
    const h = await harness();
    const zip = await packZip();
    h.replies.push({ state: 'queued', portrait_hash: 'p1', own: true });
    await h.client.order(CHAR, 5);
    h.set({ zip: new Uint8Array([1, 2, 3]) });
    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed', failure: 'install' });
    h.set({ zip });
    h.replies.push(readyReply(zip));
    await h.tick();
    expect(h.client.status(CHAR).stage).toBe('ready');
    // A few times, not for ever: every try is a download.
    const other = await harness();
    other.set({ zip: new Uint8Array([1, 2, 3]) });
    other.replies.push({ state: 'queued', portrait_hash: 'p1', own: true }, ...Array<ProxyReply>(9).fill(readyReply(new Uint8Array([9]))));
    await other.client.order(CHAR, 5);
    while (other.timers.length) await other.tick();
    expect(other.downloads).toBe(4);
  });

  it('an order whose answer was lost is found and followed', async () => {
    const h = await harness();
    const queued: ProxyReply = { state: 'queued', portrait_hash: 'p1', own: true };
    h.replies.push(new Error('timeout'), queued, queued);
    expect(await h.client.order(CHAR, 5)).toBe('making');
    await vi.waitFor(() => expect(h.timers).toHaveLength(1));
    h.replies.push(refused(404, null));
    await h.tick();
    expect(h.timers).toHaveLength(1);
  });

  it('a run that began as a plain look follows an ordered face too, but not past a new picture', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1', own: true });
    await h.client.prepare(CHAR, 'host_restore');
    for (const odd of [refused(403, null), { state: 'none', portrait_hash: 'p1', own: true }, { state: 'ready', portrait_hash: 'p1' }] as Array<ProxyReply | { status: number; body: unknown }>) {
      h.replies.push(odd);
      await h.tick();
      expect(h.client.status(CHAR)).toMatchObject({ stage: 'failed' });
      expect(h.timers).toHaveLength(1);
    }
    h.replies.push({ state: 'none', portrait_hash: 'p2', own: true });
    await h.tick();
    expect(h.timers).toEqual([]);
    // Someone else's bake is not theirs to wait for.
    const other = await harness();
    other.replies.push({ state: 'queued', portrait_hash: 'p1', own: false }, refused(403, null));
    await other.client.prepare(CHAR, 'host_start');
    await other.tick();
    expect(other.timers).toEqual([]);
  });

  it('only no_pack says that the picture has no face', async () => {
    for (const cutout of [false, true]) {
      const h = await harness();
      h.replies.push({ state: 'no_pack', portrait_hash: 'p1', ...(cutout ? { cutout: { url: 'https://x/c.png', sha256: 'c'.repeat(64), bytes: 3, expires_in: 9 } } : {}) });
      await h.client.prepare(CHAR, 'host_start');
      expect(h.client.status(CHAR)).toMatchObject({ stage: 'unavailable', noFace: true });
    }
    // and a run nobody paid for still ends on the first odd answer
    for (const odd of [refused(404, null), { state: 'deferred' }, new AnimaNoSession()] as Array<ProxyReply | { status: number; body: unknown } | Error>) {
      const h = await harness();
      h.replies.push(odd);
      await h.client.prepare(CHAR, 'host_start');
      expect(h.client.status(CHAR).stage).toBe('unavailable');
      expect(h.client.status(CHAR).noFace).toBeUndefined();
      expect(h.timers).toEqual([]);
    }
  });

  it('looks without asking for anything', async () => {
    const h = await harness();
    const cases: Array<[ProxyReply | { status: number; body: unknown } | Error, string]> = [
      [{ state: 'none', own: true }, 'none'],
      [{ state: 'failed', own: true }, 'none'],
      [{ state: 'failed', own: true, given_up: true }, 'refused'],
      [{ state: 'no_pack', own: true }, 'refused'],
      [readyReply(await packZip()), 'has'],
      // Someone else's companion, an older proxy, no answer.
      [{ state: 'none', own: false }, 'other'],
      [{ state: 'none' }, 'other'],
      [refused(404, null), 'other'],
      [new Error('offline'), 'other'],
    ];
    for (const [reply, look] of cases) {
      h.replies.push(reply);
      expect(await h.client.look(CHAR)).toBe(look);
    }
    expect(h.calls.every((c) => c.method === 'GET' && c.path === PATH)).toBe(true);
    expect(h.stages).toEqual([]);
    expect(h.events).toEqual([]);
    expect(await h.client.look('sui')).toBe('other');
    h.set({ ref: undefined });
    expect(await h.client.look(CHAR)).toBe('other');
  });

  it('a face on disk for this picture needs no network; for an older picture it does', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push(readyReply(zip));
    await h.client.prepare(CHAR, 'host_start');
    const calls = h.calls.length;
    expect(await h.client.look(CHAR)).toBe('has');
    expect(h.calls).toHaveLength(calls);
    h.set({ ref: 'sui.png|t2|9' });
    h.replies.push({ state: 'none', own: true });
    expect(await h.client.look(CHAR)).toBe('none');
  });

  it('picks up a face that was ordered before this start', async () => {
    const h = await harness();
    h.replies.push({ state: 'running', portrait_hash: 'p1', own: true }, { state: 'running', portrait_hash: 'p1', own: true });
    expect(await h.client.look(CHAR)).toBe('making');
    await vi.waitFor(() => expect(h.client.status(CHAR).stage).toBe('running'));
    expect(h.timers).toHaveLength(1);
    h.replies.push(refused(403, null));
    await h.tick();
    expect(h.timers).toHaveLength(1); // followed like one ordered now
  });
});

describe('AnimaPackStore cut-outs (261118)', () => {
  it('stores a verified PNG, keeps its own index map, and prunes unused ones', async () => {
    const store = new AnimaPackStore(() => root);
    await expect(store.installCutout(PNG, 'f'.repeat(64))).rejects.toMatchObject({ code: 'hash_mismatch' });
    const notPng = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await expect(store.installCutout(notPng, sha256Hex(notPng))).rejects.toMatchObject({ code: 'bad_image' });
    expect((await store.installCutout(PNG, sha256Hex(PNG))).bytes).toBe(PNG.byteLength);
    expect((await store.installCutout(PNG, sha256Hex(PNG))).bytes).toBe(0);
    await store.installCutout(PNG2, sha256Hex(PNG2));
    await store.setCutoutEntry(CHAR, { sha256: sha256Hex(PNG2), portrait_hash: 'p', portrait_ref: 'r', checked_at: 1 });
    expect((await store.cutoutFileFor(CHAR))?.path).toBe(path.join(root, 'cutouts', `${sha256Hex(PNG2)}.png`));
    // Never a pack: packIdFor and the old `characters` map know nothing of it.
    expect(await store.packIdFor(CHAR)).toBeNull();
    expect(await store.entry(CHAR)).toBeNull();
    await writeFile(path.join(root, 'cutouts', '.tmp-leftover'), 'x');
    expect(await store.prune()).toBe(1);
    expect(await store.hasCutout(sha256Hex(PNG))).toBe(false);
    expect(await store.prune(true)).toBe(1);
    expect(await readdir(path.join(root, 'cutouts'))).toEqual([`${sha256Hex(PNG2)}.png`]);
    // Survives a reload; an index written by a build without cut-outs still loads.
    expect((await new AnimaPackStore(() => root).cutoutEntry(CHAR))?.portrait_ref).toBe('r');
    await writeFile(path.join(root, 'index.json'), JSON.stringify({ version: 1, characters: {} }));
    expect(await new AnimaPackStore(() => root).cutoutEntry(CHAR)).toBeNull();
  });
});

describe('AnimaClient cut-outs (261118)', () => {
  it('no_pack with a cut-out downloads it, tells the views, and serves it while her picture is the same', async () => {
    const h = await harness();
    h.set({ zip: PNG });
    h.replies.push(cutoutReply(PNG));
    await h.client.prepare(CHAR, 'host_start');
    expect(h.ready).toEqual([CHAR]);
    expect(h.client.status(CHAR)).toMatchObject({ state: 'idle', stage: 'unavailable' });
    expect(await h.store.packIdFor(CHAR)).toBeNull();
    const cut = await h.client.cutoutFor(CHAR);
    expect(cut?.sha256).toBe(sha256Hex(PNG));
    expect(h.events.map((e) => e.phase)).toEqual(['requested', 'cutout']);
    expect(h.events[1]).toMatchObject({ trigger: 'host_start', source: 'cloud_cache', cutout_kb: 0, bytes: PNG.byteLength, request_ms: 0, bake_ms: 0, polls: 0, download_ms: 0, install_ms: 0 });
    // The same answer next time: nothing new for the views.
    h.replies.push(cutoutReply(PNG));
    await h.client.prepare(CHAR, 'editor');
    expect(h.ready).toEqual([CHAR]);
    // A new picture: the old cut-out is not hers any more.
    h.set({ ref: 'sui.png|t2|9' });
    expect(await h.client.cutoutFor(CHAR)).toBeNull();
  });

  it('a bad cut-out is a failure event and nothing is stored', async () => {
    const h = await harness();
    const bad = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    h.set({ zip: bad });
    h.replies.push(cutoutReply(bad));
    await h.client.prepare(CHAR, 'editor');
    expect(h.ready).toEqual([]);
    expect(await h.client.cutoutFor(CHAR)).toBeNull();
    expect(h.events.at(-1)).toMatchObject({ phase: 'failed', reason: 'cutout_bad_image' });
  });

  it('a face set replaces the cut-out, and a cut-out for a new picture replaces an old face set', async () => {
    const h = await harness();
    h.set({ zip: PNG });
    h.replies.push(cutoutReply(PNG, 'a'));
    await h.client.prepare(CHAR, 'editor');
    const zip = await packZip();
    h.set({ zip, ref: 'sui.png|t2|1' });
    h.replies.push(readyReply(zip, 'b'));
    await h.client.prepare(CHAR, 'editor');
    expect(await h.store.cutoutEntry(CHAR)).toBeNull();
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zip)));
    h.set({ zip: PNG2, ref: 'sui.png|t3|1' });
    h.replies.push(cutoutReply(PNG2, 'c'));
    await h.client.prepare(CHAR, 'editor');
    expect(await h.store.packIdFor(CHAR)).toBeNull();
    expect((await h.client.cutoutFor(CHAR))?.sha256).toBe(sha256Hex(PNG2));
    expect(h.ready).toEqual([CHAR, CHAR, CHAR]);
  });

  it('a plain no_pack for another picture drops her old cut-out', async () => {
    const h = await harness();
    h.set({ zip: PNG });
    h.replies.push(cutoutReply(PNG, 'a'));
    await h.client.prepare(CHAR, 'editor');
    h.set({ ref: 'sui.png|t2|2' });
    h.replies.push({ state: 'no_pack', portrait_hash: 'b' });
    await h.client.prepare(CHAR, 'editor');
    expect(await h.store.cutoutEntry(CHAR)).toBeNull();
    expect(h.ready).toEqual([CHAR, CHAR]);
  });
});

// ── only what is needed (261124, storage egress) ───────────────────────────

describe('AnimaClient downloads only what is needed (261124)', () => {
  it('her host starting downloads a look that is ready in the cloud, and waits for one that is not', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    // Ready in the cloud (a default character, a portrait somebody baked): one request, one download, no poll.
    h.replies.push(readyReply(zip));
    await h.client.prepare(CHAR, 'host_start');
    expect(h.calls).toHaveLength(1);
    expect(h.downloads).toBe(1);
    expect(h.timers).toEqual([]);
    expect(h.events.map((e) => e.phase)).toEqual(['requested', 'ready']);
    expect(h.events.at(-1)).toMatchObject({ trigger: 'host_start', source: 'cloud_cache', bytes: zip.byteLength });
    expect(h.client.status(CHAR)).toMatchObject({ state: 'ready', stage: 'ready' });
  });

  it('from the moment her host starts, her look counts as on its way until it is on disk (the waiting line, 261227)', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    const waiting = (): boolean => lookPending(h.client.status(CHAR), { inFlight: h.client.inFlight(CHAR) });
    h.replies.push({ state: 'queued', portrait_hash: 'p1', created: true });
    const first = h.client.prepare(CHAR, 'host_start');
    expect(waiting()).toBe(true); // before any answer, in the same tick
    await first;
    expect(waiting()).toBe(true);
    h.replies.push({ state: 'running', portrait_hash: 'p1' });
    await h.tick();
    expect(waiting()).toBe(true);
    h.replies.push(readyReply(zip));
    await h.tick();
    expect(waiting()).toBe(false);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zip)));
  });

  it('two places asking at once share one request (the intro and her host; the editor and her host)', async () => {
    const h = await harness();
    h.replies.push({ state: 'queued', portrait_hash: 'p1', created: true });
    await h.client.prepare(CHAR, 'editor');
    await h.client.prepare(CHAR, 'host_start');
    expect(h.calls).toHaveLength(1);
    expect(h.timers).toHaveLength(1);
  });

  it('a look on disk whose check is old is ready at once; the re-check runs behind it (261227)', async () => {
    const h = await harness();
    const zip = await packZip();
    h.set({ zip });
    h.replies.push(readyReply(zip));
    await h.client.prepare(CHAR, 'host_start');
    // The next app run, a day later, with a cloud that does not answer.
    h.client.reset();
    h.clock.t += CHECK_TTL_MS + 1;
    h.replies.push(new Error('ETIMEDOUT'));
    const seen: Array<{ stage?: string; waiting: boolean }> = [];
    h.onStage = () => seen.push({ stage: h.client.status(CHAR).stage, waiting: lookPending(h.client.status(CHAR)) });
    await h.client.prepare(CHAR, 'host_start');
    expect(seen.find((x) => x.stage === 'requesting')).toEqual({ stage: 'requesting', waiting: false });
    expect(h.client.status(CHAR).state).toBe('ready');
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zip)));
    expect(h.downloads).toBe(1);
  });

  it('a new portrait still waits for its own look, with the old one kept until then', async () => {
    const h = await harness();
    const zipA = await packZip();
    h.set({ zip: zipA });
    h.replies.push(readyReply(zipA, 'old'));
    await h.client.prepare(CHAR, 'host_start');
    h.client.reset();
    h.set({ ref: 'sui.png|t2|1' });
    h.replies.push({ state: 'queued', portrait_hash: 'new', created: true });
    await h.client.prepare(CHAR, 'host_start');
    expect(lookPending(h.client.status(CHAR))).toBe(true);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zipA)));
    const zipB = await packZip({ 'frames/b.webp': new Uint8Array([7]) });
    h.set({ zip: zipB });
    h.replies.push(readyReply(zipB, 'new'));
    await h.tick();
    expect(h.downloads).toBe(2);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zipB)));
  });

  it('a portrait change of a companion never used in WorldLink asks for nothing', async () => {
    const h = await harness();
    await h.client.portraitMaybeChanged(CHAR);
    await h.client.avatarChanged(CHAR);
    expect(h.calls).toEqual([]);
    expect(h.timers).toEqual([]);
    expect(ANIMA_TRIGGERS).toEqual(['editor', 'host_start', 'host_restore', 'portrait_changed']);
  });

  it('a restarted run waits for the download in flight instead of starting another', async () => {
    const h = await harness();
    const zip = await packZip();
    let open!: () => void;
    h.set({ zip, gate: new Promise<void>((r) => (open = r)) });
    h.replies.push(readyReply(zip));
    const first = h.client.prepare(CHAR, 'host_start');
    // Let the first run reach its download.
    // (time-based: the store reads real files, which can take many ticks on a loaded machine)
    for (let i = 0; i < 500 && h.downloads === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(h.downloads).toBe(1);
    // Her avatar changed mid-download: the run restarts and gets the same pack.
    h.set({ avatar: { avatarId: '7f0c7e52-6a62-4f3e-9d0e-3f1b1d2a9c11', rev: 'a'.repeat(16) } });
    h.replies.push(readyReply(zip));
    const second = h.client.avatarChanged(CHAR);
    // Give the restarted run time to reach the download and join it (if it arrives after, the pack is on disk: no download either way).
    await new Promise((r) => setTimeout(r, 150));
    open();
    await Promise.all([first, second]);
    expect(h.downloads).toBe(1);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(zip)));
  });

  it('downloads the smaller encoding, or uses the older one already on disk', async () => {
    const h = await harness();
    const v1 = await packZip();
    const v2 = await packZip({ 'frames/neutral/c.avif': new Uint8Array([5]) });
    // An older build downloaded v1.
    await h.store.install(v1, sha256Hex(v1));
    const both: ProxyReply = {
      state: 'ready',
      portrait_hash: 'p1',
      pack: { url: 'https://x.supabase.co/sign/pack2.zip', sha256: sha256Hex(v2), bytes: v2.byteLength, expires_in: 3600, format: 2, alt_sha256: [sha256Hex(v1)] },
    };
    h.set({ zip: v2 });
    h.replies.push(both);
    await h.client.prepare(CHAR, 'host_start');
    expect(h.downloads).toBe(0);
    expect(await h.store.packIdFor(CHAR)).toBe(animaPackId(sha256Hex(v1)));
    expect(h.events.at(-1)).toMatchObject({ phase: 'ready', source: 'disk', bytes: 0, pack_format: 'alt' });

    // Another character with nothing on disk gets v2.
    const OTHER = '0b3c1b2e-5a3c-4c8e-9a4b-2f6d7e8f9a0b';
    await h.store.prune(false, NO_SPARE);
    h.replies.push({ ...both });
    const store2 = new AnimaPackStore(() => path.join(root, 'two'));
    expect(await store2.hasPack(animaPackId(sha256Hex(v1)))).toBe(false);
    await h.client.prepare(OTHER, 'host_start');
    expect(h.downloads).toBe(0); // v1 is still hers: the shared store already has an encoding of this pack
  });
});

describe('AnimaPackStore spares (261124)', () => {
  it('keeps the newest released packs within count, age and size, and drops the rest', async () => {
    const store = new AnimaPackStore(() => root);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const z = await packZip({ [`frames/x${i}.webp`]: new Uint8Array([i]) });
      ids.push((await store.install(z, sha256Hex(z))).id);
    }
    const { utimes } = await import('node:fs/promises');
    const now = 10_000_000_000_000;
    // Released at now-4h, now-3h, now-2h, and one 40 days ago.
    const ages = [4, 3, 2, 40 * 24];
    for (let i = 0; i < 4; i++) {
      const t = new Date(now - ages[i] * 3600_000);
      await utimes(path.join(root, 'packs', ids[i]), t, t);
    }
    expect(await store.prune(false, { count: 2, maxAgeMs: 30 * 86_400_000, maxBytes: 1e9 }, now)).toBe(2);
    expect(await store.hasPack(ids[0])).toBe(false);
    expect(await store.hasPack(ids[1])).toBe(true);
    expect(await store.hasPack(ids[2])).toBe(true);
    expect(await store.hasPack(ids[3])).toBe(false);
    // A size cap below one pack's guess keeps none.
    expect(await store.prune(false, { count: 4, maxAgeMs: 30 * 86_400_000, maxBytes: 1 }, now)).toBe(2);
  });

  it('a pack she leaves is marked as just released', async () => {
    const store = new AnimaPackStore(() => root);
    const a = await packZip();
    const ia = await store.install(a, sha256Hex(a));
    const old = new Date(Date.now() - 60 * 86_400_000);
    const { utimes } = await import('node:fs/promises');
    await utimes(path.join(root, 'packs', ia.id), old, old);
    await store.setEntry(CHAR, { pack_sha256: sha256Hex(a), portrait_hash: 'p', portrait_ref: 'r', checked_at: 1 });
    await store.setEntry(CHAR, null);
    // Released just now, so it is a fresh spare, not a 60-day-old one.
    expect(await store.prune()).toBe(0);
    expect(await store.hasPack(ia.id)).toBe(true);
  });
});
