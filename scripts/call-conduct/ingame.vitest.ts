/**
 * The in-game half of the call-conduct probe (see probe.vitest.ts): the same
 * scripted calls, with the companion in Minecraft. Runs the REAL orchestrator,
 * Minecraft prompts and tool list and the REAL provider client; the world is a
 * fixed snapshot and every action reports done.
 *
 *   PROBE_SURFACE=ingame PROBE_MODEL=<kind[:model]> npx vitest run --config scripts/call-conduct/probe.config.mts
 *
 * Same PROBE_* knobs as probe.vitest.ts. The kind:task scenes run only here: a
 * player's request must still turn into an action.
 */
import './net.mjs';
import { describe, it, vi } from 'vitest';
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
import * as library from '../../src/bot/brain/promptLibrary.js';
import { armName, noteText, stripNoNote } from './arms';
import { countLine, notesOf, readCall } from './calls.mjs';
import { costOf, priceOf, spendLimit, tokensOf } from './models.mjs';
import { jobs, runName, type Job } from './select';

vi.mock('../../src/bot/brain/promptLibrary.js', async (importOriginal) => {
  const { withArm } = await import('./arms');
  return withArm(await importOriginal<object>(), 'game');
});

/** A failed check pauses the checks of one player's app. Here many scenes share
 *  that switch, so each line starts without it. A checkout without the check
 *  has nothing to clear. */
const clearCheckPause = async (): Promise<void> => {
  const m = (await import('../../src/bot/brain/concernCheck.js').catch(() => ({}))) as { _resetConcernPauseForTests?: () => void };
  m._resetConcernPauseForTests?.();
};

const [kind, ...rest] = (process.env.PROBE_MODEL ?? 'cloud').split(':');
const MODEL = rest.join(':') || ({ cloud: 'claude-haiku-5-5', gemini: 'gemini-3.5-flash-lite', grok: 'grok-4' } as Record<string, string>)[kind];
const LIMIT = spendLimit(0.05);
const KEY = (process.env.PROBE_API_KEY ?? readFileSync(path.join(homedir(), '.sei-dev/anthropic-test-key'), 'utf8')).trim();
const PLAYER = 'Sam';
/** What the bot sends itself when a call connects (deliverVoiceCallGreeting in src/bot/brain/index.js). */
const HELLO = '[A voice call with the player just connected — they can hear your voice now. ' +
  'Say a short in-character hello first, like picking up a phone. One line, via say(). ' +
  'Do not mention tools or that this is a system message.]';
const SNAPSHOT = [
  'world: #1 Meadow', 'pos: 112,71,-40', 'facing: north. forward -z, back +z, left -x, right +x',
  'biome: plains  surroundings: outside  light: sky 15 block 0  time: day (1000)', 'hp: 20/20  food: 20/20',
  'idle: no action is running', 'inventory: stone_pickaxe×1 stone_axe×1 bread×4', `nearby players: ${PLAYER} (your player) @109,71,-38, 3 blocks`,
  'nearby blocks:', '  #1 grass_block x412 @111,70,-40', '  #2 oak_log x9 @118,71,-35', '  #3 stone x40 @121,68,-31',
].join('\n');

const quiet = { info() {}, debug() {}, trace() {}, warn() {}, error() {} };
const meter = { calls: 0, usd: 0, in: 0, out: 0 };
let capped = 0; // the orchestrator swallows a failed call, so say so at the end
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function play({ scene, ch, rep }: Job): Promise<object> {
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
    // The clock line of snapshot.js: there unless the orchestrator asks for none.
    createSnapshotComposer: () => ({ showsHour: true, next: (o?: { hour?: boolean }) => `${SNAPSHOT}\n${o?.hour === false ? '' : `real time: ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} — `}you joined this session 12 min ago` }),
    closeAnySessions: async () => {},
    executeAction: async (name: string) => { actions.push(name); return `${name}: done`; },
  };
  const adapter = new Proxy(base, { get: (t, k) => (k in over ? over[k as string] : t[k as string]) });
  const real = createLlmProvider(config) as { model: string; call: (r: unknown) => Promise<Record<string, any>> };
  const price = priceOf(real.model ?? MODEL, MODEL_PRICES);
  if (!price) throw new Error(`no price for ${real.model ?? MODEL}: set PROBE_PRICE=<input>,<output> in dollars per million tokens`);
  let calls: object[] = [];
  let hops = 0;
  let turnAt = -1; // messages in the last reply request: a reply written again has as many
  const provider = new Proxy(real, { get: (t, k) => (k !== 'call' ? (t as never)[k] : async (req: Record<string, any>) => {
    const check = (req.tools ?? []).length === 0;
    // Three replies a line are plenty; the hang-up check does not count.
    const again = req.messages.length === turnAt;
    if (!check) turnAt = req.messages.length;
    if (!check && !again && hops++ >= 3) return { text: '', toolUses: [{ id: `s${hops}`, name: 'end_loop', input: {} }], content: [{ type: 'tool_use', id: `s${hops}`, name: 'end_loop', input: {} }], usage: {}, stopReason: 'tool_use' };
    if (meter.usd >= LIMIT || meter.calls >= Number(process.env.PROBE_MAX_CALLS ?? 2000)) { capped++; throw new Error('probe cap reached'); }
    meter.calls++;
    const sent = stripNoNote({ systemBlocks: req.systemBlocks, messages: req.messages, namedUserBlocks: req.namedUserBlocks });
    const t0 = Date.now();
    const row: Record<string, unknown> = { text: '', tools: [], ...readCall({ ...req, ...sent } as never) };
    calls.push(row);
    let r: Record<string, any>;
    try { r = await t.call({ ...req, ...sent }); } catch (e) { row.failed = true; throw e; }
    const u = tokensOf(r.usage, [sent, req.tools], r.text);
    const read = u.fresh + u.cached + u.written;
    meter.usd += costOf(price, u);
    meter.in += read;
    meter.out += u.out;
    Object.assign(row, { text: r.text, tools: r.toolUses.map((x: { name: string; input: unknown }) => ({ name: x.name, input: x.input })), stop: r.stopReason, ms: Date.now() - t0, in: read, out: u.out });
    if (process.env.PROBE_DUMP) writeFileSync(process.env.PROBE_DUMP, JSON.stringify({ ...req, ...sent }, null, 1), { mode: 0o600 });
    return r;
  }) });
  let said: string[] = [];
  let ended = false;
  const sessionState = await createSessionState({ playerMdPath: mem('PLAYER.md'), config, bot, logger: quiet } as never);
  const orch = createOrchestrator({
    adapter, config, logger: quiet, sessionState, playerStore: { loadPlayer, savePlayer, formatPlayerSeedBlock }, reenqueue: () => {},
    onSeiChatReply: (m: unknown) => { said.push(typeof m === 'string' ? m : String((m as { text?: string }).text ?? '')); },
    onCallEndRequested: () => { ended = true; },
    concernCheck: true, // a checkout without it ignores this
    _anthropicOverride: provider,
  } as never) as unknown as { setVoiceCall(b: boolean): void; recordIncomingChat(who: string, text: string, o: object): void; handleDispatch(e: string, d: unknown, s?: AbortSignal): Promise<void>; dispose?(): void };
  orch.setVoiceCall(true);
  const rows: object[] = [];
  for (let i = scene.noGreet ? 0 : -1; i < scene.steps.length && !ended; i++) {
    const s = i < 0 ? '<greeting>' : scene.steps[i]; // she speaks first on a real call
    if (typeof s !== 'string') continue;
    await clearCheckPause();
    said = []; calls = []; hops = 0; turnAt = -1; actions.length = 0;
    let err: string | undefined;
    try {
      const line = { playerSpoke: true, addressed: true, seiChat: true };
      if (i >= 0) orch.recordIncomingChat(PLAYER, s, {}); // the bot records a line before it dispatches it
      await orch.handleDispatch('sei:chat_received', i < 0
        ? { ...line, text: HELLO, message: HELLO, username: 'sei', ownPrompt: true }
        : { ...line, text: s, message: s, username: PLAYER, voice: true, ts: Date.now() }, new AbortController().signal);
      await sleep(50);
    } catch (e) { err = String((e as Error).message).slice(0, 200); }
    rows.push({ step: i, q: s, lines: said, ended, calls, actions: [...actions], ...(err ? { err } : {}) });
  }
  try { orch.dispose?.(); } catch { /* already gone */ }
  rmSync(dir, { recursive: true, force: true });
  return { id: scene.id, kind: scene.kind, group: scene.group ?? scene.kind, from: scene.from ?? 0, steps: scene.steps.length, character: ch.key, name: ch.name, rep, arm: armName(), tree: process.env.PROBE_TREE ?? '', model: process.env.PROBE_MODEL ?? 'cloud', effort: process.env.PROBE_EFFORT ?? '', surface: 'game', hint: scene.hint === true, note: noteText(library, true) || notesOf(rows as never), hour: new Date().getHours(), rows, saved: [] };
}

describe('call conduct, in game', () => {
  it('plays the scenes', { timeout: 1_800_000 }, async () => {
    const OUT = path.resolve(process.env.PROBE_OUT ?? 'call-conduct-out');
    mkdirSync(OUT, { recursive: true, mode: 0o700 });
    const queue = jobs('game');
    const results: Array<{ kind?: string; id?: string; rows?: Array<{ err?: string; actions: string[] }> }> = [];
    await Promise.all(Array.from({ length: Number(process.env.PROBE_PARALLEL ?? 4) }, async () => {
      for (let j = queue.shift(); j; j = queue.shift()) results.push(await play(j) as never);
    }));
    const out = path.join(OUT, runName('game'));
    writeFileSync(out, JSON.stringify(results, null, 1), { mode: 0o600 });
    const tasks = results.filter((r) => r.kind === 'task');
    const errs = results.flatMap((r) => r.rows ?? []).filter((r) => r.err);
    process.stderr.write(`${countLine(results as never)}\n`);
    process.stderr.write(`scenes=${results.length} calls=${meter.calls} in=${meter.in} out=${meter.out} usd=${meter.usd.toFixed(4)}${process.env.PROBE_STUB === '1' ? ' (stub, nothing was spent)' : ''} errors=${errs.length}${errs[0] ? ` first="${errs[0].err}"` : ''}${capped ? ` INCOMPLETE: spend or call cap hit, ${capped} calls refused` : ''} tasks acted on ${tasks.filter((r) => r.rows?.at(-1)?.actions.length).length}/${tasks.length}\n${out}\n`);
    if (process.env.PROBE_LEDGER) appendFileSync(process.env.PROBE_LEDGER, `${new Date().toISOString()} probe ${path.basename(out)} calls=${meter.calls} usd=${meter.usd.toFixed(5)}\n`);
  });
});
