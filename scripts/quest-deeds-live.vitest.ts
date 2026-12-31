/**
 * The quest book against a real Minecraft server (T904), the whole way: the game's message, the bot's own connection, the deed it posts,
 * the quest service, and the file of the island. No model. Kai is the player, Tom somebody else, Sui and Marv are companions.
 *
 *   MC_JAR=/path/server-1.21.11.jar MC_VERSION=1.21.11 npx vitest run --config scripts/quest-deeds-live.config.mts
 *
 * Checked with 1.21.11, 1.20.4 and 1.8.9. MC_JAVA: another java. The server gets a new folder of its own, on 127.0.0.1:25590, and is stopped at the end.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBot, type Bot } from 'mineflayer';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createRuntime } from '../src/bot/adapter/minecraft/runtime.js';
import { ConfigSchema } from '../src/bot/config.js';
import { IslandAccount, type AccountWorld } from '../src/main/islandAccount/account';
import { Quests } from '../src/main/quests/quests';

vi.mock('../src/main/paths', () => ({ getActiveScope: () => 'local', paths: {} }));

const JAR = process.env.MC_JAR ?? '', VERSION = process.env.MC_VERSION ?? '1.21.11', PORT = 25590;
const OLD = VERSION.startsWith('1.8');
let root = '', server: ChildProcess, log = '';
const bots = new Map<string, Bot>();
let runtime: { stop(): Promise<void> } | null = null;
const deeds: Record<string, unknown>[] = [];
const facts: { text: string; wakes: boolean }[] = [];
let account: IslandAccount, q: Quests;
const reasons: string[] = [];

const run = (cmd: string): void => void server.stdin!.write(`${cmd}\n`);
async function until(what: string, ok: () => unknown, ms = 30_000): Promise<void> {
  for (const end = Date.now() + ms; !(await ok()); await sleep(200)) if (Date.now() > end) throw new Error(`waited for: ${what}\n${log.slice(-1500)}`);
}
async function join(name: string): Promise<Bot> {
  const bot = createBot({ host: '127.0.0.1', port: PORT, username: name, auth: 'offline', version: VERSION, checkTimeoutInterval: 180_000 });
  bots.set(name, bot);
  bot.on('error', () => {});
  await new Promise<void>((done, no) => {
    bot.once('spawn', done);
    bot.once('kicked', (why) => no(new Error(String(why))));
  });
  await sleep(1500);
  return bot;
}
/** The quest service as main has it, on this folder. */
function openBook(): void {
  account = new IslandAccount({
    scope: () => 'local', turn: () => 0, switching: () => false, dir: () => path.join(root, 'island'), session: async () => null, now: Date.now, random: () => 0, changed: () => {}, report: () => {}, lang: async () => 'en', atLeast: () => true,
  } as unknown as AccountWorld);
  q = new Quests({
    account: () => account, begun: async () => true, people: async () => ['Sui', 'Marv'].map((name) => ({ id: name.toLowerCase(), name, own: false, created: 0, housed: false })), mcNames: (n) => [n], hasLook: async () => false, growth: async () => null,
    memoryDir: () => root, rows: async () => [], done: () => {}, report: (e, p) => void (e === 'quest_proof_ignored' && reasons.push(String(p.reason))), now: Date.now, tz: () => 0,
  });
  q.show(true);
}
const done = async (): Promise<string[]> => (await q.look())!.quests.filter((x) => x.chapter === 'minecraft' && x.state === 'done').map((x) => x.id.slice(10));
const give = (who: string, item: string): void => run(OLD ? `give ${who} minecraft:${item} 1` : `give ${who} minecraft:${item}`);
/** Their first diamond. 1.8 wants the achievements before it, and has no message for one that is only given. */
const first = (who: string): void => (OLD ? run(`achievement give achievement.diamonds ${who}`) : give(who, 'diamond'));
/** 1.8: everything that leads up to the diamond, and until the companion would hear of the next one again. */
const ready = async (...who: string[]): Promise<void> => {
  if (!OLD) return;
  for (const n of who) run(`achievement give achievement.acquireIron ${n}`);
  await sleep(12_000);
};
/** What was posted since. */
const since = (n: number): string[] => deeds.slice(n).map((d) => `${d.by}:${d.deed}:${d.how ?? '-'}${d.creative ? ':creative' : ''}`);
const said = (n: number): string[] => facts.slice(n).map((f) => f.text).filter((x) => /just got/.test(x));

beforeAll(async () => {
  if (!JAR) throw new Error('MC_JAR is missing');
  root = await mkdtemp(path.join(os.tmpdir(), 'quest-live-'));
  const dir = path.join(root, 'server');
  await mkdir(dir);
  await writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(dir, 'server.properties'), ['online-mode=false', 'server-ip=127.0.0.1', `server-port=${PORT}`, 'level-type=flat', 'spawn-protection=0', 'view-distance=3', 'simulation-distance=3', 'max-players=8', 'max-tick-time=-1', 'spawn-monsters=false', 'spawn-npcs=false', 'spawn-animals=false', 'generate-structures=false', 'white-list=false', 'enforce-secure-profile=false', 'announce-player-achievements=true', 'gamemode=0', 'difficulty=0', 'allow-flight=true', 'use-native-transport=false'].join('\n'));
  server = spawn(process.env.MC_JAVA ?? 'java', ['-Xmx700M', '-XX:+UseSerialGC', '-jar', path.resolve(JAR), 'nogui'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  for (const s of [server.stdout!, server.stderr!]) s.on('data', (d: Buffer) => void (log = (log + d.toString()).slice(-20_000)));
  await until('the server', () => /Done \(/.test(log), 900_000);
  run('difficulty peaceful'); // slimes, on flat land
  if (!OLD) {
    // New land takes a slow computer so long that everybody is thrown out.
    run('execute in minecraft:the_nether run forceload add 2952 2952 3048 3048');
    run('execute in minecraft:the_end run forceload add 52 -48 148 48');
    run('say land is there');
    await until('the land', () => /land is there/.test(log), 600_000);
    await sleep(30_000);
  }
  openBook();
});
afterAll(async () => {
  q?.show(false);
  await runtime?.stop().catch(() => {});
  for (const b of bots.values()) b.end();
  if (server && server.exitCode === null) {
    run('stop');
    await Promise.race([new Promise((r) => server.once('exit', r)), sleep(20_000).then(() => server.kill('SIGKILL'))]);
  }
  await rm(root, { recursive: true, force: true });
});

it('knows what the player did', async () => {
  const note = (what: string, ...x: unknown[]): void => console.log(`NOTE ${what}: ${x.map((y) => JSON.stringify(y)).join(' | ')}`);
  const config = ConfigSchema.parse({
    player_username: 'nick from the app', player_display_name: 'Kailee', persona: { name: 'Sui', expanded: 'test' }, anthropic: { api_key: 'unused' },
    adapter: { kind: 'minecraft', minecraft: { host: '127.0.0.1', port: PORT, auth: 'offline', username: 'Sui', version: VERSION } },
  }) as Record<string, unknown>;
  config._seiCompanions = ['Marv'];
  let up = false;
  const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  runtime = (await createRuntime(config, {
    logger: quiet, onBrainReady: () => {}, onBrainLost: () => {}, onConnected: () => void (up = true), onDisconnected: () => {}, onError: (e: unknown) => void (log += JSON.stringify(e)),
    postPortMessage: (m: Record<string, unknown>) => {
      if (m.type !== 'deed') return;
      deeds.push(m);
      void q.deed('sui', JSON.parse(JSON.stringify(m)));
    },
    createBrain: async (adapter: { attach(h: object): void }) => {
      adapter.attach({ onChat: (e: { eventFact?: string; text: string; suppressInterrupt: boolean }) => facts.push({ text: e.eventFact ?? e.text, wakes: !e.suppressInterrupt }) });
      return { stop: async () => {} };
    },
  } as never)) as never;
  await until('Sui', () => up, 90_000);

  // Alone with the companions: that is the player.
  await join('Kai');
  await join('Marv');
  await until('alone', () => deeds.some((d) => d.deed === 'alone'));
  note('alone', since(0));

  await ready('Kai');
  let d = deeds.length, f = facts.length;
  first('Kai');
  await until('the diamond', () => deeds.length > d);
  await sleep(1500);
  note('first diamond', since(d), said(f));
  expect(since(d)).toEqual(['Kai:diamond:said']);
  expect(said(f)).toEqual([expect.stringMatching(/^Kailee just got the advancement ".+"$/)]);
  expect(await done()).toEqual(['diamond']);

  [d, f] = [deeds.length, facts.length];
  give('Kai', 'diamond');
  await sleep(3000);
  note('second diamond', since(d), said(f));
  expect(since(d)).toEqual([]);

  // One lies on the ground and Kai picks it up, beside her.
  const sui = (): string => (OLD ? 'Sui' : '@a[name=Sui,limit=1]');
  await q.reset('minecraft.diamond');
  await sleep(35_000);
  [d, f] = [deeds.length, facts.length];
  run(`tp Kai ${sui()}`);
  await sleep(1500);
  const at = bots.get('Kai')!.entity.position;
  run(OLD ? `summon Item ${at.x + 3} ${at.y} ${at.z} {Item:{id:"minecraft:diamond",Count:1b}}` : `summon item ${at.x + 3} ${at.y} ${at.z} {Item:{id:"minecraft:diamond",${VERSION.startsWith('1.21') ? 'count:1' : 'Count:1b'}}}`);
  await sleep(1500);
  run(`tp Kai ${at.x + 3} ${at.y} ${at.z}`);
  await until('the pickup', () => deeds.length > d, 15_000).catch(() => {});
  note('picked up beside her', since(d), said(f), await done());
  const seen = since(d);

  // The companions' own.
  await ready('Sui', 'Marv');
  [d, f] = [deeds.length, facts.length];
  first('Sui');
  first('Marv');
  if (OLD) give('Marv', 'diamond');
  await sleep(3000);
  note('the companions', since(d), said(f));
  expect(since(d)).toEqual([]);
  expect(said(f).map((x) => x.split(' just')[0]).sort()).toEqual(['Marv', 'you']);

  // Marv throws his to Kai: handed over, not found.
  await sleep(25_000);
  run(`tp Marv ${at.x + 8} ${at.y} ${at.z}`);
  await sleep(2000);
  [d, f] = [deeds.length, facts.length];
  const kaiHas = (): number => bots.get('Kai')!.inventory.items().filter((i) => i.name === 'diamond').reduce((n, i) => n + i.count, 0), had = kaiHas();
  const marv = bots.get('Marv')!;
  const lies = new Promise<{ x: number; y: number; z: number }>((ok) => marv.on('entitySpawn', (e) => /^item/i.test(e.name ?? '') && setTimeout(() => ok(e.position), 1500)));
  await marv.tossStack(marv.inventory.items().find((i) => i.name === 'diamond')!);
  const there = await lies;
  run(`tp Kai ${there.x} ${at.y} ${there.z}`);
  await until('Kai has it', () => kaiHas() > had, 10_000);
  await sleep(500);
  note('thrown to him by a companion', since(d), said(f));
  expect(since(d)).toEqual([]);

  // Somebody else. Kai was alone here before, so it is known who is who.
  await join('Tom');
  await ready('Tom');
  [d, f] = [deeds.length, facts.length];
  first('Tom');
  await until('Tom', () => deeds.length > d);
  await sleep(500);
  note('another person', since(d), said(f), deeds[d].people, reasons);
  expect(deeds[d]).toMatchObject({ by: 'Tom', people: expect.arrayContaining(['Kai', 'Tom']) });
  expect(reasons).toContain('stranger');

  // Far away, in another dimension.
  if (!OLD) {
    [d, f] = [deeds.length, facts.length];
    run('execute in minecraft:the_nether run tp Kai 3000 100 3000');
    await until('the Nether', () => deeds.length > d);
    await sleep(500);
    note('far away, into the Nether', since(d), said(f), await done());
    expect(since(d)).toEqual(['Kai:nether:said']);
    expect(await done()).toContain('nether');
    run('execute in minecraft:the_end run tp Kai 100 60 0');
    await until('the End', () => deeds.some((x) => x.deed === 'end'));
    expect(await done()).toContain('end');
    run(`execute in minecraft:overworld run tp Kai ${at.x} ${at.y} ${at.z}`);
    await sleep(3000);
    [d, f] = [deeds.length, facts.length];
    for (const a of ['adventure/sleep_in_bed', 'husbandry/tame_an_animal', 'end/elytra', 'story/smelt_iron']) run(`advancement grant Kai only minecraft:${a}`);
    await until('three more', () => deeds.length >= d + 3);
    await sleep(500);
    note('sleep, tame, wings and one that is no quest', since(d), said(f));
    expect(await done()).toEqual(expect.arrayContaining(['sleep', 'tame']));
    expect((await q.look())!.titles.find((t) => t.id === 'minecraft.star')!.state).toBe('won');
  }

  // Messages switched off.
  if (OLD) run('gamerule announceAdvancements false');
  else for (const rule of ['announceAdvancements', 'show_advancement_messages', 'minecraft:show_advancement_messages']) run(`gamerule ${rule} false`);
  if (!OLD) {
    await sleep(1000);
    [d, f] = [deeds.length, facts.length];
    run('advancement grant Kai only minecraft:end/kill_dragon');
    await sleep(3000);
    note('switched off, the dragon', since(d), said(f));
    expect(since(d)).toEqual([]);
    expect(said(f)).toEqual([]);
  }
  [d, f] = [deeds.length, facts.length];
  give('Kai', 'iron_pickaxe');
  await sleep(1500);
  const kai = bots.get('Kai')!;
  const pick = kai.inventory.items().find((i) => i.name === 'iron_pickaxe');
  if (pick) await kai.equip(pick, 'hand');
  await until('the pickaxe in his hand', () => deeds.length > d, 10_000).catch(() => {});
  note(OLD ? 'an iron pickaxe in his hand (1.8 has no message for it)' : 'switched off, an iron pickaxe in his hand', since(d), said(f), await done());
  expect(since(d)).toEqual(['Kai:iron_pick:seen']);

  if (!OLD) {
    for (const rule of ['announceAdvancements', 'show_advancement_messages', 'minecraft:show_advancement_messages']) run(`gamerule ${rule} true`);
    run('advancement revoke Kai only minecraft:end/kill_dragon');
    run('gamemode creative Kai');
    await sleep(1500);
    [d, f] = [deeds.length, facts.length];
    run('advancement grant Kai only minecraft:end/kill_dragon');
    await until('the dragon', () => deeds.length > d);
    await sleep(500);
    note('in creative', since(d), said(f), reasons);
    expect(since(d)).toEqual(['Kai:dragon:said:creative']);
    expect(await done()).not.toContain('dragon');
  }

  // A new player's book, and two people in the world from the beginning.
  q.show(false);
  await rm(path.join(root, 'island'), { recursive: true });
  openBook();
  if (!OLD) {
    run('gamemode survival Kai');
    run('advancement revoke Kai only minecraft:story/mine_diamond');
    run('advancement revoke Tom only minecraft:story/mine_diamond');
    run('clear Kai');
    run('clear Tom');
    await sleep(31_000); // the same thing of the same player within half a minute is one thing
    [d, f] = [deeds.length, facts.length];
    give('Tom', 'diamond');
    give('Kai', 'diamond');
    await until('both', () => deeds.length >= d + 2);
    await sleep(500);
    const v = (await q.look())!;
    note('two people, nobody known', since(d), v.ask, await done());
    expect(v.ask?.names.slice().sort()).toEqual(['Kai', 'Tom']);
    expect(await done()).toEqual([]);
    await q.iAm('Kai');
    note('"I am Kai"', await done(), (await q.look())!.ask);
    expect(await done()).toEqual(['diamond']);
    expect(await readFile(path.join(root, 'island', 'account.json'), 'utf8')).toContain('minecraft.diamond');
  }
  expect(facts.every((x) => !x.wakes || !/advancement/.test(x.text))).toBe(true);
  expect(facts.some((x) => /ran a command.*(advancement|achievement)/.test(x.text))).toBe(false);
  expect(seen).toEqual(['Kai:diamond:seen']);
});
