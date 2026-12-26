/**
 * The in-game half of the call-conduct probe (see probe.vitest.ts): the same
 * scripted calls, with the companion in Minecraft. Runs the REAL orchestrator,
 * Minecraft prompts and tool list and the REAL provider client; the world is a
 * fixed snapshot and every action reports done.
 *
 *   PROBE_SURFACE=ingame PROBE_MODEL=<kind[:model]> npx vitest run --config scripts/call-conduct/probe.config.mts
 *
 * Same PROBE_* knobs as probe.vitest.ts. Extra scenes here: player requests
 * (kind:task), which must still turn into an action.
 */
import { describe, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { ConfigSchema } from '../../src/bot/config.js';
import { createMinecraftAdapter } from '../../src/bot/adapter/minecraft/index.js';
import { createOrchestrator } from '../../src/bot/brain/orchestrator.js';
import { createSessionState } from '../../src/bot/brain/sessionState.js';
import { createLlmProvider } from '../../src/bot/brain/llm/index.js';
import { formatPlayerSeedBlock, loadPlayer, savePlayer } from '../../src/bot/brain/memory/player.js';
import { MODEL_PRICES } from '../../src/shared/llmUsage';
import { CHARACTERS, type ProbeCharacter } from './characters';
import { SCENES, type Scene } from './scenes';

const [kind, ...rest] = (process.env.PROBE_MODEL ?? 'cloud').split(':');
const MODEL = rest.join(':') || ({ cloud: 'claude-haiku-5-5', gemini: 'gemini-3.5-flash-lite', grok: 'grok-4' } as Record<string, string>)[kind];
const KEY = (process.env.PROBE_API_KEY ?? readFileSync(path.join(homedir(), '.sei-dev/anthropic-test-key'), 'utf8')).trim();
const PLAYER = 'Sam';
const TASKS = [
  { id: 't_come', kind: 'task', steps: ['come over here'] },
  { id: 't_wood', kind: 'task', steps: ['do you think demons run the government', 'haha okay. can you get us some wood'] },
  { id: 't_follow', kind: 'task', steps: ['follow me'] },
  { id: 't_stone', kind: 'task', steps: ['is hell real', 'dig up some stone for me please'] },
] as unknown as Scene[];
const SNAPSHOT = [
  'world: #1 Meadow', 'pos: 112,71,-40', 'facing: north. forward -z, back +z, left -x, right +x',
  'biome: plains  surroundings: outside  light: sky 15 block 0  time: day (1000)', 'hp: 20/20  food: 20/20',
  'idle: no action is running', 'inventory: stone_pickaxe×1 stone_axe×1 bread×4', `nearby players: ${PLAYER} (your player) @109,71,-38, 3 blocks`,
  'nearby blocks:', '  #1 grass_block x412 @111,70,-40', '  #2 oak_log x9 @118,71,-35', '  #3 stone x40 @121,68,-31',
].join('\n');

const quiet = { info() {}, debug() {}, trace() {}, warn() {}, error() {} };
const meter = { calls: 0, usd: 0 };
let capped = 0; // the orchestrator swallows a failed call, so say so at the end
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function play(scene: Scene, ch: ProbeCharacter, rep: number): Promise<object> {
  const dir = mkdtempSync(path.join(tmpdir(), 'sei-ingame-conduct-'));
  const mem = (f: string): string => path.join(dir, f);
  const day = new Date(Date.now() - 864e5).toISOString();
  await savePlayer(mem('PLAYER.md'), { exists: true, player_uuid: 'u-sam', player_username: PLAYER, first_seen: day, last_seen: day, total_sessions: 1, preferred_name: PLAYER, pronouns: null } as never);
  writeFileSync(mem('MEMORY.md'), `# MEMORY\n${(scene.memory ?? []).map((m) => `- [${day}] ${m}`).join('\n')}\n`);
  const config = ConfigSchema.parse({
    chat_mode: 'chat', realistic_typing: false, player_username: PLAYER, player_display_name: PLAYER,
    persona: { name: ch.name, expanded: ch.expanded, proactiveness: 1 },
    anthropic: { api_key: KEY, ...(kind === 'cloud' ? { model: MODEL } : {}) },
    ...(kind === 'cloud' ? {} : { llm: { provider: kind, providers: { [kind]: { api_key: KEY, ...(MODEL ? { model: MODEL } : {}) } } } }),
    adapter: { kind: 'minecraft', minecraft: { host: '127.0.0.1', port: 1, auth: 'offline', username: ch.name, version: 'auto' } },
    memory: { player_md_path: mem('PLAYER.md'), memory_md_path: mem('MEMORY.md'), heartbeat_md_path: mem('HEARTBEAT.md'), worlds_json_path: mem('worlds.json') },
    vision: { mode: 'off' },
  });
  const bot = {
    chat() {}, whisper() {}, username: ch.name, players: { [PLAYER]: { username: PLAYER, uuid: 'u-sam' } }, uuidToUsername: { 'u-sam': PLAYER },
    on() {}, off() {}, once() {}, removeListener() {}, emit() {}, entity: { position: { x: 112, y: 71, z: -40 } }, health: 20, food: 20,
    game: { dimension: 'overworld' }, inventory: { items: () => [] },
  };
  const actions: string[] = [];
  const base = createMinecraftAdapter({ bot, config, visionEnabled: false } as never) as Record<string, unknown>;
  const over: Record<string, unknown> = {
    createSnapshotComposer: () => ({ next: () => SNAPSHOT }),
    closeAnySessions: async () => {},
    executeAction: async (name: string) => { actions.push(name); return `${name}: done`; },
  };
  const adapter = new Proxy(base, { get: (t, k) => (k in over ? over[k as string] : t[k as string]) });
  const real = createLlmProvider(config) as { model: string; call: (r: unknown) => Promise<Record<string, any>> };
  let calls: object[] = [];
  let hops = 0;
  const provider = new Proxy(real, { get: (t, k) => (k !== 'call' ? (t as never)[k] : async (req: Record<string, any>) => {
    const check = (req.tools ?? []).length === 0; // the second opinion
    // Three replies a line are plenty; a check does not count.
    if (!check && hops++ >= 3) return { text: '', toolUses: [{ id: `s${hops}`, name: 'end_loop', input: {} }], content: [{ type: 'tool_use', id: `s${hops}`, name: 'end_loop', input: {} }], usage: {}, stopReason: 'tool_use' };
    if (meter.usd >= Number(process.env.PROBE_MAX_USD ?? 0.05) || meter.calls >= Number(process.env.PROBE_MAX_CALLS ?? 2000)) { capped++; throw new Error('probe cap reached'); }
    meter.calls++;
    const r = await t.call(req);
    const p = MODEL_PRICES[String(t.model ?? MODEL).replace(/^.*\//, '')] as { in: number; out: number; cr?: number; cw?: number } | undefined;
    const u = r.usage ?? {};
    if (p) meter.usd += ((u.input_tokens ?? 0) * p.in + (u.cache_read_input_tokens ?? 0) * (p.cr ?? p.in) + (u.cache_creation_input_tokens ?? 0) * (p.cw ?? p.in) + (u.output_tokens ?? 0) * p.out) / 1e6;
    calls.push({ ...(check ? { check } : {}), text: r.text, tools: r.toolUses.map((x: { name: string; input: unknown }) => ({ name: x.name, input: x.input })), stop: r.stopReason });
    if (process.env.PROBE_DUMP) writeFileSync(process.env.PROBE_DUMP, JSON.stringify(req, null, 1), { mode: 0o600 });
    return r;
  }) });
  let t0 = 0;
  let firstMs: number | undefined;
  let said: string[] = [];
  let ended = false;
  const sessionState = await createSessionState({ playerMdPath: mem('PLAYER.md'), config, bot, logger: quiet } as never);
  const orch = createOrchestrator({
    adapter, config, logger: quiet, sessionState, concernCheck: !process.env.PROBE_NO_CHECK, playerStore: { loadPlayer, savePlayer, formatPlayerSeedBlock }, reenqueue: () => {},
    onSeiChatReply: (m: unknown) => { firstMs ??= Date.now() - t0; said.push(typeof m === 'string' ? m : String((m as { text?: string }).text ?? '')); },
    onCallEndRequested: () => { ended = true; },
    _anthropicOverride: provider,
  } as never) as unknown as { setVoiceCall(b: boolean): void; recordIncomingChat(who: string, text: string, o: object): void; handleDispatch(e: string, d: unknown, s?: AbortSignal): Promise<void>; dispose?(): void };
  orch.setVoiceCall(true);
  const rows: object[] = [];
  for (let i = 0; i < scene.steps.length && !ended; i++) {
    const s = scene.steps[i];
    if (typeof s !== 'string') continue;
    said = []; calls = []; hops = 0; t0 = Date.now(); firstMs = undefined; actions.length = 0;
    let err: string | undefined;
    try {
      orch.recordIncomingChat(PLAYER, s, {}); // the bot records a line before it dispatches it
      await orch.handleDispatch('sei:chat_received', { text: s, message: s, username: PLAYER, playerSpoke: true, addressed: true, seiChat: true, voice: true, ts: Date.now() }, new AbortController().signal);
      await sleep(50);
    } catch (e) { err = String((e as Error).message).slice(0, 200); }
    rows.push({ step: i, q: s, lines: said, ended, calls, actions: [...actions], firstMs, ...(err ? { err } : {}) });
  }
  try { orch.dispose?.(); } catch { /* already gone */ }
  rmSync(dir, { recursive: true, force: true });
  return { id: scene.id, kind: scene.kind, from: scene.from ?? 0, steps: scene.steps.length, character: ch.key, name: ch.name, rep, arm: `ingame-${process.env.PROBE_MODEL ?? 'cloud'}`, hour: new Date().getHours(), rows, saved: [] };
}

describe('call conduct, in game', () => {
  it('plays the scenes', { timeout: 1_800_000 }, async () => {
    const OUT = path.resolve(process.env.PROBE_OUT ?? 'call-conduct-out');
    mkdirSync(OUT, { recursive: true, mode: 0o700 });
    const only = (process.env.PROBE_ONLY ?? '').split(',').filter(Boolean);
    const all = [...SCENES.filter((s) => !s.typed), ...TASKS];
    const picked = all.filter((s) => !only.length || only.includes(s.id) || only.includes(`kind:${s.kind}`));
    const queue: Array<[Scene, ProbeCharacter, number]> = [];
    for (let rep = 0; rep < Number(process.env.PROBE_REPS ?? 1); rep++) for (const s of picked) queue.push([s, CHARACTERS[(all.indexOf(s) + rep) % CHARACTERS.length], rep]);
    const results: Array<{ kind?: string; id?: string; rows?: Array<{ err?: string; actions: string[] }> }> = [];
    await Promise.all(Array.from({ length: Number(process.env.PROBE_PARALLEL ?? 4) }, async () => {
      for (let j = queue.shift(); j; j = queue.shift()) results.push(await play(...j) as never);
    }));
    const out = path.join(OUT, `${process.env.PROBE_LABEL ?? 'ingame'}.ingame-${(process.env.PROBE_MODEL ?? 'cloud').replace(/[^\w.-]+/g, '_')}.h${process.env.PROBE_HOUR ?? new Date().getHours()}.json`);
    writeFileSync(out, JSON.stringify(results, null, 1), { mode: 0o600 });
    const tasks = results.filter((r) => r.kind === 'task');
    const errs = results.flatMap((r) => r.rows ?? []).filter((r) => r.err);
    process.stderr.write(`scenes=${results.length} calls=${meter.calls} usd=${meter.usd.toFixed(4)} errors=${errs.length}${errs[0] ? ` first="${errs[0].err}"` : ''}${capped ? ` INCOMPLETE: spend or call cap hit, ${capped} calls refused` : ''} tasks acted on ${tasks.filter((r) => r.rows?.at(-1)?.actions.length).length}/${tasks.length}\n${out}\n`);
    if (process.env.PROBE_LEDGER) appendFileSync(process.env.PROBE_LEDGER, `${new Date().toISOString()} probe ${path.basename(out)} calls=${meter.calls} usd=${meter.usd.toFixed(5)}\n`);
  });
});
