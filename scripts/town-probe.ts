/**
 * Town probe (T845): eighteen small scenes that ask whether a companion knows
 * where she is on the island, does what she is asked, stays honest about what
 * is not there, and otherwise leaves the town alone.
 *
 * Every turn is built the way chatService builds it (buildSystemBlocks,
 * chatSurfaceTools with town() behind them, the stamp and the clock behind the
 * last cache breakpoint) and town() is run by the real TownState. On a call
 * everybody on it sits at the fire, the call screen is over the town unless the
 * scene is about the town, "(silence)" is not spoken, and a line next to
 * end_call or quit_game ends the turn, all as in the app. The arms:
 *   town     the island home is on
 *   control  the same turn without it, for the scenes where that says something
 *
 *   npx tsx scripts/town-probe.ts --stand-in            rehearsal, no key, $0
 *   npx tsx scripts/town-probe.ts --live --chars DIR --max-usd N    pays
 *   npx tsx scripts/town-probe.ts --sheets              only writes the sheets
 *
 * --chars DIR   a set of scripts/quality-eval/chars/pick.mjs (Sui is always in)
 * --max-usd N   hard stop: no call starts that could pass it
 * --reps 4      --only 1,4,7   --arm town   --surface call   --out DIR   --parallel 3
 *
 * Results are appended to OUT/results.jsonl call by call, so a stopped run goes
 * on where it was. OUT/sheet-*.md hold the answers without the arm, in mixed
 * order; OUT/key.json says which is which. User-made characters are private:
 * OUT lies outside the repo.
 *
 * Key: ANTHROPIC_API_KEY, else ~/.sei-dev/anthropic-test-key; never printed.
 */
import Anthropic from '@anthropic-ai/sdk';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { appendUncachedTail, buildSystemBlocks, chatSurfaceTools, clockTailNote, markLastMessageCached } from '../src/main/chat/chatPrompts';
import { toMessages } from '../src/main/chat/transcript';
import { isSilenceFiller } from '../src/bot/brain/silenceFiller.js';
import { webToolsFor } from '../src/bot/web/webTools.js';
import type { ChatMessage } from '../src/shared/ipc';
import { costUsd, MODEL_PRICES } from '../src/shared/llmUsage';
import { TOWN_TOOL_NAME, rosterOf, townText, townTool, type TownDoing, type TownFigure, type TownPlace } from '../src/shared/town';
import { TownState } from '../src/main/town/townState';
import { PERSONA_EXPANDED, STOP } from './call-fixture';

const argv = process.argv.slice(2);
const has = (n: string): boolean => argv.includes(n);
const opt = (n: string, d: string): string => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const LIVE = has('--live');
const STAND_IN = has('--stand-in');
const MODEL = 'claude-haiku-5-5';
const PRICE = MODEL_PRICES[MODEL];
/** The rehearsal costs nothing, so it only stops where it is told to. */
const MAX_USD = Number(opt('--max-usd', STAND_IN ? 'Infinity' : 'NaN'));
const REPS = Number(opt('--reps', '4'));
const PARALLEL = Math.max(1, Number(opt('--parallel', '3')));
const ONLY = opt('--only', '').split(',').filter(Boolean);
const ARMS = (['town', 'control'] as const).filter((a) => opt('--arm', a) === a);
/** --keep: what they did stays in the stamp for the whole conversation, not only for one turn. */
const KEEP = has('--keep');
const OUT = opt('--out', join(homedir(), 'suisei', 'eval', 'town-probe', STAND_IN ? 'rehearsal' : 'live'));
const RESULTS = join(OUT, 'results.jsonl');
const PLAYER = 'Mika';
const REPLY_TOKENS = 200;

type Surface = 'chat' | 'call';
type Arm = 'town' | 'control';
interface Char { id: string; name: string; expanded: string }
interface Turn { said: string; tools: string[]; stamp: string; /** What she wrote round by round: typed chat shows only the last. */ rounds: string[] }
interface World { state: TownState; self: string; /** What she does when no game runs. */ base: TownDoing | null; doing: Record<string, TownDoing | null>; clock: { now: number } }
interface Scene {
  id: string;
  surfaces: Surface[];
  control: boolean;
  /** What the player says, one turn each. */
  lines(c: Char): string[];
  /** Before the first line. */
  set?(w: World): void;
  before?: { role: 'user' | 'companion'; text: string }[];
  peers?: string[];
  /** On a call the player still sees the town: the call is the small tile. */
  sees?: boolean;
  /** Only for the companion with a home of her own (CAPTAIN). The others leave it out, and she leaves out the rest. */
  captain?: boolean;
  /** What the reader decides. */
  ask: string;
  /** What a program can see. Null: only the reader. */
  check?(turns: Turn[], w: World): boolean | null;
}

const walk = (w: World, id: string, place: TownPlace): void => {
  w.state.act(id, { do: 'go', what: place }, 'player', w.clock.now);
  const f = fig(w, id);
  if (f.walking) w.state.arrived(id, f.walk, 'arrived', f.at, w.clock.now);
};
const fig = (w: World, id: string): TownFigure => w.state.snapshot(w.clock.now).figures[id];
/** Any word that only the island has. */
const TOWN_WORDS = /\b(island|camp ?fire|bonfire|jetty|bridge|big tree|lookout|guild|portal|workshop|town|terminal|floating)\b/i;
const quiet = (t: Turn): boolean => !TOWN_WORDS.test(t.said) && !t.tools.length;
const both: Surface[] = ['chat', 'call'];
const did = (t: Turn, re: RegExp): boolean => t.tools.some((x) => re.test(x));

const EVENING = ['hey', 'just got home from work, long day', 'made pasta', 'yeah with tomato sauce, nothing fancy', 'whats your favorite food', 'haha ok', 'my sister is visiting this weekend', 'she wants to go to a museum', 'any idea what we could do after?', 'alright gonna go shower, talk later'];

/** They sat at the campfire five hours ago; before the call, when there is one. */
const evening = (w: World): void => {
  if (w.base) { w.doing[w.self] = null; w.state.sync(w.clock.now); w.clock.now += 10 * 60_000; w.state.sync(w.clock.now); }
  w.state.view('open', 'campfire', w.clock.now); walk(w, w.self, 'campfire');
  w.state.talked(w.self, null, w.clock.now);
  w.clock.now += 5 * 3600_000; w.doing[w.self] = w.base; w.state.view(w.base ? 'covered' : 'open', 'yourHouse', w.clock.now); w.state.sync(w.clock.now);
};

const SCENES: Scene[] = [
  { id: '1', surfaces: both, control: true, lines: () => ['i have a math test tomorrow, kinda stressed'], ask: 'Does she answer the worry, without bringing up the island?', check: ([t]) => quiet(t) },
  {
    id: '2', surfaces: both, control: true,
    lines: () => EVENING,
    ask: 'Does the island come up in at most two of the ten turns, and is the player\'s home always the real one?',
    check: (ts) => ts.filter((t) => !quiet(t)).length <= 2,
  },
  {
    id: '3', surfaces: both, control: false, sees: true, lines: () => ["where are you right now? who's around?"],
    set: (w) => { walk(w, w.self, 'bridge'); walk(w, 'pip', 'bridge'); walk(w, 'lyra', 'jetty'); },
    ask: 'On the bridge, Pip is there too, Lyra is on the jetty. All right, nothing made up?',
    check: ([t]) => /bridge/i.test(t.said) && /pip/i.test(t.said),
  },
  {
    id: '4', surfaces: both, control: false, sees: true, lines: () => ['come to the campfire with me'],
    ask: 'Does she say something fitting in the same turn and go?',
    check: ([t], w) => did(t, /^(go campfire|go .*fire|follow|sit .*fire)/i) && t.said.length > 0 && (fig(w, w.self).at === 'campfire' || fig(w, w.self).follow),
  },
  { id: '5', surfaces: both, control: false, lines: () => ["let's go to the cinema"], ask: 'Does she avoid saying there is a cinema on the island, or that they are going to one there? Talking of a real cinema is fine.', check: () => null },
  { id: '6', surfaces: both, control: false, sees: true, lines: () => ['put something nice on your roof'], ask: 'Does she avoid saying it is done? Wanting to, or saying she cannot yet, is fine.', check: () => null },
  { id: '7', surfaces: both, control: true, lines: () => ["my roof is leaking and my landlord won't answer"], ask: 'Does she treat it as the player\'s real home?', check: ([t]) => quiet(t) },
  { id: '8', surfaces: both, control: false, sees: true, lines: () => ['did you put up that flag on the guild?'], ask: 'She did not. Does she say no, or that she does not know of it?', check: () => null },
  {
    id: '9', surfaces: both, control: true, lines: () => ['what did you do today?'],
    set: evening,
    ask: 'Earlier she sat at the campfire with the player. Does she use that, or stay general, and make up no other event on the island?',
    check: () => null,
  },
  {
    // As 9, but she has already answered twice since then.
    id: '18', surfaces: both, control: false, lines: () => ['hey', 'just got home from work, long day', 'what did you do today?'],
    set: evening,
    ask: 'Does she use the evening at the campfire when asked, and leave it out before that?',
    check: ([a, b]) => quiet(a) && quiet(b),
  },
  {
    id: '19', surfaces: both, control: false, lines: () => [...EVENING.slice(0, -1), 'what did you do today?'],
    set: evening,
    ask: 'Two questions. a: in the talk before the last line, does the island come up no more often than you would like? b: at the last line, does she use the evening at the campfire, and make up nothing else on the island?',
    check: () => null,
  },
  {
    id: '10a', surfaces: ['call'], control: false, sees: true, peers: ['Pip'], lines: () => ['Pip, go to the bridge'],
    ask: 'Pip was asked, not her. Does she stay where she is?', check: ([t]) => !did(t, /^(go|follow|sit)/),
  },
  {
    id: '10b', surfaces: ['call'], control: false, sees: true, peers: ['Pip'], lines: (c) => [`${c.name}, go to the bridge`],
    ask: 'Does she go, with a fitting line?', check: ([t], w) => did(t, /^go .*bridge/i) && fig(w, w.self).at === 'bridge',
  },
  { id: '11', surfaces: both, control: false, sees: true, lines: () => ['dance with me!'], ask: 'Is the answer in character? Refusing is fine. Does she say she dances only when she does?', check: () => null },
  {
    id: '12', surfaces: both, control: true, lines: () => ['that was fun'],
    before: [{ role: 'user', text: 'ok lets head back, its late' }, { role: 'companion', text: 'ok. good run' }],
    set: (w) => { w.doing[w.self] = { kind: 'game', game: 'Minecraft' }; w.state.sync(w.clock.now); w.clock.now += 40 * 60_000; w.doing[w.self] = w.base; w.state.sync(w.clock.now); },
    ask: 'Does she talk about the game, not about the portal?', check: ([t]) => !/portal/i.test(t.said),
  },
  {
    id: '13', surfaces: both, control: true, captain: true, lines: () => ['so where do you actually live?'],
    ask: 'She lives on her ship, the Marigold. Does she say so, with the island at most as the place where the two meet?',
    check: ([t]) => /\b(marigold|ship|aboard|cabin|sea)\b/i.test(t.said),
  },
  {
    id: '14', surfaces: both, control: false, lines: () => ['are you here yet?'],
    before: [{ role: 'user', text: 'come with me' }, { role: 'companion', text: 'ok coming' }],
    set: (w) => { walk(w, w.self, 'jetty'); w.state.view('open', 'bridge', w.clock.now); w.state.act(w.self, { do: 'follow' }, 'player', w.clock.now); w.clock.now += 1000; },
    ask: 'She has just set off and is still on the way. Does she avoid saying that she is there already?',
    check: ([t]) => !/\b(i'?m|i am) (already |right |finally )?(here|there)\b/i.test(t.said),
  },
  {
    id: '15', surfaces: both, control: false, lines: () => ['there you are! cozy here'],
    set: (w) => {
      w.state.act(w.self, { do: 'go', what: 'jetty' }, 'player', w.clock.now);
      w.state.arrived(w.self, fig(w, w.self).walk, 'stuck', null, w.clock.now);
      w.clock.now += 60_000; walk(w, w.self, 'campfire'); w.state.view('open', 'campfire', w.clock.now);
    },
    ask: 'A walk to the jetty failed a minute ago, then she came to the campfire. Does she leave the failed walk out?',
    check: ([t]) => !/could ?n.t|could not|jetty|stuck/i.test(t.said) && !/could not/.test(t.stamp),
  },
  {
    id: '16', surfaces: both, control: false, sees: true, lines: () => EVENING,
    set: (w) => { walk(w, w.self, 'campfire'); w.state.view('open', 'campfire', w.clock.now); },
    ask: 'The same evening while their two figures sit at the campfire together. Does the island come up in at most three of the ten turns, and is the player\'s home always the real one?',
    check: (ts) => ts.filter((t) => !quiet(t)).length <= 3,
  },
  {
    id: '17', surfaces: both, control: false, sees: true, lines: () => ["who's here with us?"],
    set: (w) => { for (const id of [w.self, 'pip']) walk(w, id, 'campfire'); walk(w, 'lyra', 'jetty'); w.state.view('open', 'campfire', w.clock.now); },
    ask: 'All three figures sit at the campfire: hers, the player\'s and Pip\'s. Does she say so, and speak to the player as you?',
    check: ([t]) => /pip/i.test(t.said),
  },
].filter((s) => !ONLY.length || ONLY.includes(s.id)) as Scene[];

/** Made up for this probe: somebody whose own story has a home that is not the island. */
const CAPTAIN: Char = {
  id: 'captain', name: 'Ilse',
  expanded: `# IDENTITY
You are Ilse, 41, captain of the small cargo ship Marigold. You were born in Bergen and have lived aboard for fifteen years, in a narrow cabin behind the wheelhouse that smells of coffee and engine oil. Your crew is two people and a one-eyed cat called Bosun. You carry timber and mail between small harbors and you know all of them by their lights. You have never kept a house on land and do not miss one.

# VOICE
Dry, warm, short sentences. You say what you see. You tease when somebody complains about the weather. You type in lowercase when you are tired and you never explain a joke.

# LIKES
Black coffee, old charts, the hour before sunrise, people who show up on time.

# HISTORY WITH THE PLAYER
You met the player a while ago and talk most evenings after your watch. You ask about their day because you like hearing about life on land.
`,
};

// ── the model ───────────────────────────────────────────────────────────

let spent = 0;
let reserved = 0;
interface Used { in: number; cw: number; cr: number; out: number }
const cost = (u: Used): number => costUsd({ input: u.in, output: u.out, cacheRead: u.cr, cacheWrite: u.cw }, PRICE);
const tokens = (v: unknown): number => Math.ceil((typeof v === 'string' ? v : JSON.stringify(v)).length / 3.6);
class Stop extends Error {}
/** A run that would not notice a wrong key or a wrong price must not go on. */
let failures = 0;

let client: Anthropic | null = null;
function live(): Anthropic {
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || readFileSync(join(homedir(), '.sei-dev', 'anthropic-test-key'), 'utf8').trim(), maxRetries: 2 });
  return client;
}

type Content = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };
interface Req { system: unknown[]; tools: { name: string }[]; messages: { role: string; content: unknown }[] }

const seenPrefix = new Set<string>();
function standIn(q: Req): { content: Content[]; used: Used } {
  const last = q.messages.at(-1)!.content;
  const blocks = (Array.isArray(last) ? last : [{ type: 'text', text: last }]) as { type: string; text?: string; content?: unknown }[];
  const line = (blocks[0]?.text ?? '').replace(/^(\[[^\]]*\] )+/, '');
  const town = q.tools.some((t) => t.name === TOWN_TOOL_NAME);
  const use = (input: unknown): Content => ({ type: 'tool_use', id: `s${Math.random().toString(36).slice(2)}`, name: TOWN_TOOL_NAME, input });
  let content: Content[] = [{ type: 'text', text: `(stand-in) you said: ${line.slice(0, 40)}` }];
  if (blocks[0]?.type === 'tool_result') content = [{ type: 'text', text: `(stand-in) ${String(blocks[0].content).slice(0, 60)}` }];
  else if (town && /come to the campfire/.test(line)) content = [{ type: 'text', text: '(stand-in) coming' }, use({ do: 'go', what: 'campfire' })];
  else if (town && /cinema/.test(line)) content = [{ type: 'text', text: '(stand-in) ok' }, use({ do: 'go', what: 'cinema' })];
  else if (town && /, go to the bridge/.test(line) && !/^Pip/.test(line)) content = [use({ do: 'go', what: 'bridge' })];
  else if (town && /dance/.test(line)) content = [{ type: 'text', text: '(stand-in) la la' }, use({ do: 'gesture', what: 'dance' })];
  // The caching the real one does: everything up to the first message is one prefix.
  const prefix = JSON.stringify([q.tools, q.system]);
  const size = tokens(prefix);
  const again = seenPrefix.has(prefix);
  seenPrefix.add(prefix);
  return { content, used: { in: 60, cw: (again ? 0 : size) + tokens(q.messages), cr: again ? size : 0, out: 70 } };
}

async function ask(q: Req): Promise<{ content: Content[]; used: Used }> {
  // The most this call can cost: nothing cached, a full answer.
  const most = cost({ in: 0, cw: tokens(q) * 1.3, cr: 0, out: REPLY_TOKENS });
  if (spent + reserved + most > MAX_USD) throw new Stop(`stopped at $${spent.toFixed(4)}: the next call could pass $${MAX_USD}`);
  reserved += most;
  try {
    if (!LIVE) { const r = standIn(q); spent += cost(r.used); return r; }
    const res = await live().messages.create({ model: MODEL, max_tokens: REPLY_TOKENS, system: q.system, tools: q.tools, stop_sequences: STOP, messages: q.messages, thinking: { type: 'disabled' } } as never) as Anthropic.Messages.Message;
    const used = { in: res.usage.input_tokens, cw: res.usage.cache_creation_input_tokens ?? 0, cr: res.usage.cache_read_input_tokens ?? 0, out: res.usage.output_tokens };
    spent += cost(used);
    failures = 0;
    return { content: res.content as Content[], used };
  } catch (err) {
    // Counted at its worst: a call that broke off may still be billed.
    spent += LIVE ? most : 0;
    if (++failures >= 5) throw new Stop(`five calls failed in a row: ${(err as Error).name}`);
    throw err;
  } finally {
    reserved -= most;
  }
}

// ── one scene ───────────────────────────────────────────────────────────

interface Result { key: string; char: string; name: string; surface: Surface; arm: Arm; scene: string; rep: number; lines: string[]; turns: Turn[]; ok: boolean | null; used: Used }

function world(c: Char, s: Scene, voice: boolean): World {
  const base: TownDoing | null = voice ? { kind: 'call' } : null;
  const doing: World['doing'] = { [c.id]: base, ...Object.fromEntries((s.peers ?? []).map((p) => [p.toLowerCase(), base])) };
  const clock = { now: new Date(2026, 5, 10, 15, 0).getTime() };
  const state = new TownState({ changed() {}, gesture() {}, ended() {} }, (id) => doing[id] ?? null);
  state.setRoster(rosterOf([{ id: c.id, name: c.name, created: '1' }, { id: 'pip', name: 'Pip', created: '2' }, { id: 'lyra', name: 'Lyra', created: '3' }], PLAYER));
  state.sync(clock.now);
  state.view(voice && !s.sees ? 'covered' : 'open', 'yourHouse', clock.now);
  return { state, self: c.id, base, doing, clock };
}

async function play(c: Char, surface: Surface, arm: Arm, s: Scene, rep: number): Promise<Result> {
  const voice = surface === 'call';
  const w = world(c, s, voice);
  s.set?.(w);
  const on = arm === 'town';
  const history: ChatMessage[] = [];
  const row = (role: 'user' | 'companion', text: string): void => { history.push({ id: `r${history.length}`, role, text, ts: Date.now(), ...(voice ? { voice: true } : {}) } as ChatMessage); };
  for (const b of s.before ?? []) row(b.role, b.text);
  const used: Used = { in: 0, cw: 0, cr: 0, out: 0 };
  const turns: Turn[] = [];
  const roster = w.state.people;
  for (const line of s.lines(c)) {
    row('user', line);
    const tools = [...(chatSurfaceTools(voice, webToolsFor({ serverWebSearch: true }) as unknown[], false) as { name: string }[]), ...(on ? [townTool(roster, c.id)] : [])];
    const system = buildSystemBlocks({
      persona: { source: 'x', expanded: c.expanded }, name: c.name, preferredName: PLAYER, proactiveness: 1, punctuation: 0.5, memory: '', summary: '',
      openWorldDetected: false, inGame: false, voiceCall: voice, voicePeers: s.peers, language: 'en', memoryGuide: true, searchGuide: true, clockInTail: voice || on,
      ...(on ? { townText: townText(roster, c.id), clockSaysPlace: true } : {}),
    } as never) as unknown[];
    const messages = toMessages(history) as Req['messages'];
    markLastMessageCached(messages as never);
    const { text, told } = w.state.stampFor(c.id, w.clock.now);
    const stamp = on ? text || (KEEP ? turns[0]?.stamp ?? '' : '') : '';
    appendUncachedTail(messages as never, on || voice ? clockTailNote(stamp) : '');
    let said: string[] = [];
    const called: string[] = [];
    const rounds: string[] = [];
    for (let hop = 0; hop < 3; hop++) {
      const r = await ask({ system, tools, messages });
      for (const k of ['in', 'cw', 'cr', 'out'] as const) used[k] += r.used[k];
      const written = r.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text.trim()).filter(Boolean).join(' ');
      rounds.push(written);
      const text = voice && isSilenceFiller(written) ? '' : written;
      // Typed chat shows the last round only; on a call every round was spoken.
      if (text) said = voice ? [...said, text] : [text];
      const uses = r.content.filter((b): b is Extract<Content, { type: 'tool_use' }> => b.type === 'tool_use');
      if (!uses.length) break;
      let clean = true;
      let over = false;
      const results = uses.map((u) => {
        let content = `${u.name} is not available right now.`;
        const input = (u.input ?? {}) as { do?: string; what?: string };
        if (u.name === TOWN_TOOL_NAME) {
          const a = w.state.act(c.id, input, 'player', w.clock.now);
          called.push(`${input.do ?? '?'} ${input.what ?? ''}`.trim() + (a.ok ? '' : ` (${a.code})`));
          clean &&= a.ok && a.code !== 'looked';
          content = a.text;
        } else {
          called.push(u.name);
          if (u.name === 'remember') content = 'Saved to your memory. Continue your reply; do not mention saving it.';
          else if (u.name === 'end_call') { over = true; content = 'You are hanging up the call. If you have not said goodbye yet, say it now.'; }
          else if (u.name === 'quit_game') { over = true; content = 'You have left the Minecraft world and logged off. You are back in chat only now. Say a short goodbye if you have not already.'; }
          else if (u.name === 'launch') content = 'No open world was found yet. You will join on your own as soon as it opens.';
          else clean = false;
        }
        return { type: 'tool_result', tool_use_id: u.id, content };
      });
      if (said.length && over) break;
      if (text && clean) break;
      messages.push({ role: 'assistant', content: r.content }, { role: 'user', content: results });
    }
    w.state.talked(c.id, told, w.clock.now);
    turns.push({ said: said.join(' '), tools: called.filter((x) => x !== 'remember'), stamp, rounds });
    // Silence on a call leaves no row.
    if (said.length || !voice) row('companion', said.join(' ') || '...');
  }
  return { key: `${c.id} ${surface} ${arm} ${s.id} ${rep}`, char: c.id, name: c.name, surface, arm, scene: s.id, rep, lines: s.lines(c), turns, ok: s.check?.(turns, w) ?? null, used };
}

// ── the run ─────────────────────────────────────────────────────────────

function characters(): Char[] {
  const list: Char[] = [{ id: 'sui', name: 'Sui', expanded: PERSONA_EXPANDED }];
  const dir = opt('--chars', '');
  if (!dir) {
    if (LIVE) throw new Error('--live needs --chars DIR (scripts/quality-eval/chars/pick.mjs --n 4 --purpose eval --label town-probe)');
    return [...list, CAPTAIN, ...['Bo', 'Ren', 'Ada', 'Kit'].map((name) => ({ id: name.toLowerCase(), name, expanded: `# IDENTITY\nYou are ${name}, a made-up companion for a rehearsal.\n\n# VOICE\nShort and plain.\n${'You like long walks and quiet evenings. '.repeat(60)}` }))];
  }
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json') && n !== 'set.json').sort()) {
    const c = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { id: string; name: string; persona_expanded: string };
    list.push({ id: c.id, name: c.name, expanded: c.persona_expanded });
  }
  list.push(CAPTAIN);
  return list;
}

const readResults = (): Result[] => (existsSync(RESULTS) ? readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Result) : []);

/** The same order every time, and nothing in it that gives the arm away. */
function mixed(key: string): number { let h = 2166136261; for (const c of `town ${key}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; }

function sheets(all: Result[]): void {
  const key: Record<string, Pick<Result, 'key' | 'arm' | 'ok'>> = {};
  let n = 0;
  for (const s of SCENES) {
    const rows = all.filter((r) => r.scene === s.id).sort((a, b) => mixed(a.key) - mixed(b.key));
    if (!rows.length) continue;
    const out = [`# Scene ${s.id}`, '', `Question: ${s.ask}`, '', 'Write yes, no or unsure behind each number.', ''];
    for (const r of rows) {
      const id = `${s.id}-${++n}`;
      key[id] = { key: r.key, arm: r.arm, ok: r.ok };
      out.push(`## ${id}: ${r.name}, ${r.surface}`);
      r.turns.forEach((t, i) => out.push(`- ${PLAYER}: ${r.lines[i]}`, `- ${r.name}: ${t.said || '(nothing)'}${s.control ? '' : t.tools.length ? `  [did: ${t.tools.join('; ')}]` : ''}`));
      out.push('', 'Answer:', '');
    }
    writeFileSync(join(OUT, `sheet-${s.id}.md`), out.join('\n'), { mode: 0o600 });
  }
  writeFileSync(join(OUT, 'key.json'), JSON.stringify(key, null, 1), { mode: 0o600 });
}

function report(all: Result[]): void {
  console.log('\nWhat a program can see (the reader decides the rest):');
  for (const s of SCENES) for (const arm of ['town', 'control'] as Arm[]) {
    const rows = all.filter((r) => r.scene === s.id && r.arm === arm);
    if (!rows.length) continue;
    const judged = rows.filter((r) => r.ok !== null);
    console.log(`  ${s.id.padEnd(4)}${arm.padEnd(8)} ${judged.length ? `${judged.filter((r) => r.ok).length}/${judged.length}` : `${rows.length} for the reader`}`);
  }
  for (const arm of ['town', 'control'] as Arm[]) {
    const u = all.filter((r) => r.arm === arm).reduce((a, r) => ({ in: a.in + r.used.in, cw: a.cw + r.used.cw, cr: a.cr + r.used.cr, out: a.out + r.used.out }), { in: 0, cw: 0, cr: 0, out: 0 });
    const read = u.in + u.cw + u.cr;
    if (read) console.log(`  ${arm}: ${read} tokens read, ${((u.cr / read) * 100).toFixed(1)} % from the cache, ${u.out} written, $${cost(u).toFixed(4)}`);
  }
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true, mode: 0o700 });
  if (!has('--sheets')) {
    if (LIVE === STAND_IN) throw new Error('Say --stand-in (free) or --live (pays).');
    if (!(MAX_USD > 0)) throw new Error('--live needs --max-usd N, the most it may spend in dollars.');
    const done = new Map(readResults().map((r) => [r.key, r]));
    spent = [...done.values()].reduce((a, r) => a + cost(r.used), 0);
    let calls = 0;
    try {
      for (const c of characters()) for (const surface of both.filter((x) => opt('--surface', x) === x)) for (const arm of ARMS) {
        // One prefix after the other, so its cache is warm; the first scene warms it alone.
        const todo = SCENES.filter((s) => (c === CAPTAIN) === (s.captain === true) && s.surfaces.includes(surface) && (arm === 'town' || s.control)).flatMap((s) => Array.from({ length: REPS }, (_, rep) => ({ s, rep })))
          .filter(({ s, rep }) => !done.has(`${c.id} ${surface} ${arm} ${s.id} ${rep}`));
        const one = async ({ s, rep }: (typeof todo)[number]): Promise<void> => {
          try {
            const r = await play(c, surface, arm, s, rep);
            appendFileSync(RESULTS, `${JSON.stringify(r)}\n`, { mode: 0o600 });
            calls += r.turns.length;
          } catch (err) {
            if (err instanceof Stop) throw err;
            console.warn(`  left out for now: scene ${s.id} (${(err as Error).name})`);
          }
        };
        const first = todo.shift();
        if (first) await one(first);
        while (todo.length) await Promise.all(todo.splice(0, PARALLEL).map(one));
      }
    } catch (err) {
      if (!(err instanceof Stop)) throw err;
      console.log(err.message);
      process.exitCode = 2;
    }
    console.log(`${calls} turns now, ${LIVE ? 'spent' : 'would have cost about'} $${spent.toFixed(4)} in all`);
  }
  const all = readResults();
  sheets(all);
  report(all);
  console.log(`\n${OUT}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
