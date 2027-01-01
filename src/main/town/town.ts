/**
 * The town of the island home in the main process (T845): wires TownState to
 * the running app. index.ts says who is in the party and what everybody is
 * doing; ipc.ts passes the drawn island through; chatService.ts asks for the
 * words of one turn (townForTurn).
 *
 * Everything here is off unless this build has the island (VITE_SEI_ISLAND=1),
 * the player chose it as their home view, and the window really shows it
 * (townShown: not after the graphics failed, not in a guided tour). When off,
 * townForTurn is null and a chat turn is the same, byte for byte, as without
 * this file.
 */
import {
  rosterOf,
  townText,
  townTool,
  type TownArrival,
  type TownDo,
  type TownDoing,
  type TownGestureEvent,
  type TownMember,
  type TownOrder,
  type TownPlace,
  type TownSnapshot,
  type TownViewReport,
} from '../../shared/town';
import type { Growth, News } from '../../shared/grow';
import type { Traits } from '../../shared/townDay';
import type { UserConfig } from '../../shared/characterSchema';
import { loadAnalytics } from '../lazyAnalytics';
import { setImmediate as breath, setTimeout as sleep } from 'node:timers/promises';
import { paths } from '../paths';
import { onScopeSwitchStart, trackScopedWrite } from '../profile/scopeBarrier';
import { factsNow } from './islandFacts';
import { TownState, type ActResult, type By } from './townState';
import { readTown, writeTown } from './townStore';

export interface TownWorld {
  /** The companions in the player's party, with the config they were read from. */
  party(cfg: TownConfig): Promise<(TownMember & { traits?: Traits })[]>;
  /** On the disk, but not readable in the last look at the party: they are not deleted. */
  unread?(): readonly string[];
  config(): Promise<TownConfig>;
  doingOf(characterId: string): TownDoing | null;
  changed(s: TownSnapshot): void;
  gesture(e: TownGestureEvent): void;
}
type TownConfig = Pick<UserConfig, 'home_view' | 'preferred_name' | 'added_default_ids' | 'added_world_ids'> & Partial<Pick<UserConfig, 'island_looks'>>;

export function townOn(cfg: Partial<Pick<UserConfig, 'home_view'>> | null | undefined): boolean {
  return import.meta.env.VITE_SEI_ISLAND === '1' && cfg?.home_view === 'island';
}

let world: TownWorld | null = null;
/** The window has the island as its home right now. The setting alone does not say that. */
let shown = false;
/** The island is on the desktop (islandDesktop/): it only looks, but what they do goes on without the window. */
let desk = false;
/** Counts what the island reported, so an older report that waited for the disk never comes last. */
let reports = 0;
let town: Town | null = null;
let opening: { file: string; p: Promise<Town> } | null = null;
/** What grows on the island, as it was read last, and the town of the profile it belongs to. */
let growth: { g: Growth; file: string } | null = null;
/** Counts who asked for the party, so an answer that took longer never undoes a newer one. */
let asks = 0;
let heard = 0;
let timer: NodeJS.Timeout | null = null;
let saving: NodeJS.Timeout | null = null;

const SAVE_MS = 2000;
/** The first and the longest wait before the disk is asked again. */
const AGAIN_MS = 5000;
const AGAIN_MOST_MS = 60_000;
/** Longer than this nothing else of the app waits for the town. */
const BLOCK_MS = 4;

interface Town {
  state: TownState;
  file: string;
  /**
   * `unread`: the file is there and cannot be read right now. The town runs without it, nothing is written, and it is asked again; then
   * both come together. `newer`: a newer Sei wrote it. The town runs, and the file is left alone.
   */
  book: 'open' | 'unread' | 'newer';
  /** Deleted, or their memory reset, while the file could not be read. */
  forgotten: Set<string>;
  wait: number;
  /** Told once. */
  told: Set<string>;
}

export function townReport(event: string, props: Record<string, unknown>): void {
  void loadAnalytics()
    .then((a) => a.capture(event, props))
    .catch(() => {});
}

export function initTown(w: TownWorld | null): void {
  world = w;
  if (!w) shown = false;
  drop();
}

/** Forgets the open town (another account, a test). Its file stays. */
function drop(): void {
  if (timer) clearTimeout(timer);
  if (saving) clearTimeout(saving);
  timer = saving = null;
  if (town && (town.state.dirty || town.book === 'unread')) void save();
  town = null;
  opening = null;
  growth = null;
}
onScopeSwitchStart(drop);

function fault(t: Town, op: 'load' | 'save', what: string): void {
  if (t.told.has(op + what)) return;
  t.told.add(op + what);
  console.warn(`[town] ${op}: ${what}`);
  townReport('town_error', { op, error_class: what });
}

/** Writes what is new. A switch of the account waits for it. */
function save(): Promise<void> {
  const t = town;
  return t ? trackScopedWrite(write(t)) : Promise.resolve();
}
async function write(t: Town): Promise<void> {
  if (t.book === 'unread') await reread(t);
  let later = t.book === 'unread';
  if (t.book === 'open' && t.state.dirty) {
    t.state.dirty = false;
    const problem = await writeTown(t.file, t.state.saved()).catch((err: NodeJS.ErrnoException) => err.code ?? 'unknown');
    if (problem !== null) fault(t, 'save', problem);
    if (problem === 'newer') t.book = 'newer';
    else if (problem !== null) t.state.dirty = later = true;
  }
  t.wait = later ? Math.min(AGAIN_MOST_MS, t.wait ? t.wait * 2 : AGAIN_MS) : 0;
  if (later && town === t) saveSoon(t.wait);
}
async function reread(t: Town): Promise<void> {
  const { problem, ...saved } = await readTown(t.file);
  // Another call was faster.
  if (t.book !== 'unread' || problem === 'unreadable') return;
  t.wait = 0;
  if (problem) fault(t, 'load', problem);
  t.book = problem === 'newer' ? 'newer' : 'open';
  if (problem === 'newer') return;
  t.state.join(saved, t.forgotten, Date.now());
  t.forgotten.clear();
  if (town === t) t.state.sync(Date.now());
}
function saveSoon(ms = SAVE_MS): void {
  if (saving || !town || town.book === 'newer' || (town.book === 'open' && !town.state.dirty)) return;
  saving = setTimeout(() => {
    saving = null;
    void save();
  }, town.book === 'unread' ? Math.max(ms, AGAIN_MS) : ms);
  saving.unref?.();
}

/** A virus scanner or a backup has a file for a moment only. */
async function readSoon(file: string): ReturnType<typeof readTown> {
  let read = await readTown(file);
  for (const ms of [50, 150, 300]) {
    if (read.problem !== 'unreadable') break;
    await sleep(ms);
    read = await readTown(file);
  }
  return read;
}

async function open(w: TownWorld): Promise<Town> {
  const file = paths.townPath();
  if (town?.file === file) return town;
  if (opening?.file === file) return opening.p;
  const mine = { file, p: load() };
  opening = mine;
  return mine.p;

  async function load(): Promise<Town> {
    const { problem, ...saved } = await readSoon(file);
    const state = new TownState(
      {
        changed: () => {
          if (town?.state === state) w.changed(state.snapshot());
        },
        gesture: (characterId, gesture) => w.gesture({ characterId, gesture }),
        ended: (e) => townReport('town_action_ended', e),
      },
      (id) => w.doingOf(id),
      saved,
      problem !== 'unreadable' && problem !== 'newer',
    );
    const t: Town = { state, file, book: problem === 'unreadable' ? 'unread' : problem === 'newer' ? 'newer' : 'open', forgotten: new Set(), wait: 0, told: new Set() };
    if (problem) fault(t, 'load', problem);
    if (opening === mine) {
      town = t;
      opening = null;
      if (t.book === 'unread') saveSoon(AGAIN_MS);
    }
    return t;
  }
}

/** The town as it is now, or null when it is off. */
async function current(cfgIn?: TownConfig): Promise<TownState | null> {
  if (!world || !(shown || desk) || import.meta.env.VITE_SEI_ISLAND !== '1') return null;
  const w = world;
  const cfg = cfgIn ?? (await w.config());
  if (!townOn(cfg)) return null;
  const { state, file } = await open(w);
  const n = ++asks;
  const party = await w.party(cfg);
  if (n > heard) {
    heard = n;
    state.unread = w.unread?.() ?? [];
    state.setRoster(rosterOf(party, cfg.preferred_name), new Map(party.flatMap((m) => (m.traits ? [[m.id, m.traits] as const] : []))));
    if (growth?.file === file) state.setFacts(factsNow(growth.g, party.map((m) => m.id)), Date.now());
  }
  // The first time of a day everything since the morning is worked out: in pieces, so nothing else waits for it.
  for (let t = performance.now(); state.ahead(Date.now()); ) {
    if (performance.now() - t < BLOCK_MS) continue;
    await breath();
    t = performance.now();
  }
  state.sync(Date.now());
  tick(state);
  saveSoon();
  return state;
}

/** While the player watches, somebody moves on when her time at a place is over. */
function tick(state: TownState): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!state.isOpen && !desk) return;
  timer = setTimeout(() => {
    timer = null;
    if (town?.state !== state) return;
    state.sync(Date.now());
    tick(state);
    saveSoon();
  }, state.nextChange(Date.now()) - Date.now());
  timer.unref?.();
}

// ── the drawn island ────────────────────────────────────────────────────

/**
 * The window says whether the island is its home now. It is not when the
 * graphics failed or a guided tour shows Classic, whatever the setting says.
 */
export async function townShown(on: boolean): Promise<void> {
  if (on === shown || import.meta.env.VITE_SEI_ISLAND !== '1') return;
  shown = on;
  if (on || !world) return;
  await townView({ seen: 'closed', playerAt: null });
  if (desk) return;
  // What they do from now on is not followed here.
  (await open(world)).state.lost();
  await save();
}

/** The island came to the desktop, or left it. */
export async function townOnDesk(on: boolean): Promise<void> {
  if (on === desk || import.meta.env.VITE_SEI_ISLAND !== '1') return;
  desk = on;
  if (on || shown || !world || !town) return;
  if (timer) clearTimeout(timer);
  timer = null;
  town.state.lost();
  await save();
}
/** For the desktop: the town as it is, and where the player's figure stands. Null while the island is not their home. */
export async function townForDesk(): Promise<{ snapshot: TownSnapshot; playerAt: TownPlace | null; growth: Growth | null } | null> {
  const state = await current();
  if (!state) return null;
  return { snapshot: state.snapshot(), playerAt: state.playerPlace, growth: growth && growth.file === town?.file ? growth.g : null };
}

/** The island says what the player sees of it. Also asked again when an activity changed. */
export async function townView(v: TownViewReport): Promise<TownSnapshot | null> {
  const n = ++reports;
  // Closing must reach a town that was just switched off.
  if (v.seen === 'closed') {
    town?.state.view('closed', null, Date.now());
    if (!desk) {
      if (timer) clearTimeout(timer);
      timer = null;
    }
    saveSoon();
    return null;
  }
  const state = await current();
  if (!state) return null;
  if (n === reports) state.view(v.seen, v.playerAt, Date.now());
  tick(state);
  saveSoon();
  return state.snapshot();
}

export async function townOrder(o: TownOrder): Promise<boolean> {
  const state = await current();
  if (!state) return false;
  const r = state.act(o.characterId, { do: o.do, what: o.place ?? '' }, 'player', Date.now());
  townReport('town_action', { action: o.do, via: 'menu', surface: 'town', outcome: r.code, ok: r.ok, place: state.kindOf(r.place) });
  tick(state);
  saveSoon();
  return r.ok;
}

export function townArrived(a: TownArrival): void {
  town?.state.arrived(a.characterId, a.walk, a.outcome, a.at, Date.now());
  saveSoon();
}

export function townAttend(characterId: string): void {
  town?.state.attend(characterId, Date.now());
}

/** A game started or ended: whoever was walking goes there, whoever comes back has something to say. */
export function townRefresh(): void {
  void current().catch(() => {});
}

/** True while the island is really the home: only then its growth is asked for. */
export async function townIsOn(): Promise<boolean> {
  return world !== null && shown && townOn(await world.config());
}

/**
 * The island grew, or was read (grow.ts): a plant, a new part, a finished request are there for them too. `file`: the town of the profile
 * it belongs to. Somebody else may have signed in while it was written.
 */
export function townGrown(g: Growth, file: string): void {
  if (file !== paths.townPath()) return;
  growth = { g, file };
  void current().catch(() => {});
}
/**
 * Growth asks who is there, makes sure that the profile is still the one it began with, and then says what grew; one after the other
 * (grow.ts). So what it says belongs to the profile it asked in.
 */
export function growsFor<P>(people: () => Promise<P>): { people(): Promise<P>; grown(g: Growth): void } {
  let file = '';
  return {
    people() {
      file = paths.townPath();
      return people();
    },
    grown: (g) => townGrown(g, file),
  };
}

/** Something new on their houses (grow.ts): each of them knows it with their next line, the newest thing only. */
export async function townBuilt(news: readonly News[], by: By): Promise<void> {
  const state = await current();
  if (!state) return;
  for (const n of news) if (n.kind === 'home') state.built(n.who, { part: n.part, slot: n.slot, find: n.find }, by, Date.now());
  saveSoon();
}

/** The window is gone or reloads: nobody watches any more. */
export function townWindowGone(): void {
  void townView({ seen: 'closed', playerAt: null });
}

/**
 * Her memory was reset: what they did here is forgotten. `gone`: she was deleted or does not live here any more. Then nothing of her is
 * left but the id in the record of yesterday and today, which the others' day was made from. Called wherever a companion can disappear,
 * after it happened.
 */
export async function townForget(characterId: string, gone = false): Promise<void> {
  if (import.meta.env.VITE_SEI_ISLAND !== '1' || !world) return;
  const t = await open(world);
  if (t.book === 'unread') t.forgotten.add(characterId);
  // Whoever asked before now who lives here may still hear of her: the last days with her are counted right before she is deleted.
  if (gone) heard = asks;
  t.state.forget(characterId, gone);
  if (gone) {
    await current().catch(() => null);
    if (!t.state.people.members.some((m) => m.id === characterId)) t.state.forget(characterId, true);
  }
  if (town === t) await save();
}
/** The same for the town in this file: somebody else may have signed in since, or the companions moved from there to an account. */
export async function townForgetIn(file: string, ids: readonly string[]): Promise<void> {
  if (import.meta.env.VITE_SEI_ISLAND !== '1') return;
  if (world && file === paths.townPath()) {
    for (const id of ids) await townForget(id, true);
    return;
  }
  const { problem, ...saved } = await readSoon(file);
  if (problem || !ids.some((id) => id in saved.beings || id in saved.note)) return;
  const rest = <T>(rows: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(rows).filter(([id]) => !ids.includes(id)));
  await writeTown(file, { ...saved, beings: rest(saved.beings), note: rest(saved.note) });
}

// ── one chat turn ───────────────────────────────────────────────────────

export interface TownTurn {
  /** End of the cached persona block. */
  text: string;
  /** Behind the last cache breakpoint. Most turns: ''. */
  stamp: string;
  tool: ReturnType<typeof townTool>;
  /** Runs the tool. `asked`: this turn answers the player. */
  run(input: unknown, o: { asked: boolean; surface: string }): ActResult;
  /** The turn's line was saved: she knows what was in the stamp now. */
  saved(): void;
}

/**
 * What one turn of a companion gets from the town, or null: the island is
 * off, she is not in the party, or she is in a game, at a board or watching a
 * shared screen with the player.
 */
export async function townForTurn(characterId: string, cfg: TownConfig, o: { inGame: boolean }): Promise<TownTurn | null> {
  if (!townOn(cfg) || !shown || o.inGame) return null;
  try {
    const state = await current(cfg);
    const stand = state?.stands().get(characterId);
    if (!state || !stand) return null;
    if (stand.doing && stand.doing.kind !== 'call') return null;
    const now = Date.now();
    const roster = state.people;
    const { text: stamp, told } = state.stampFor(characterId, now);
    return {
      text: townText(roster, characterId),
      stamp,
      tool: townTool(roster, characterId),
      run(input, { asked, surface }) {
        const by: By = asked ? 'player' : 'self';
        const raw = (input ?? {}) as { do?: TownDo; what?: string };
        const r = state.act(characterId, raw, by, Date.now());
        // The action is one of ours or nothing: a model's own words never leave.
        townReport('town_action', { action: r.code === 'bad_input' ? 'invalid' : raw.do, via: 'tool', by, surface, outcome: r.code, ok: r.ok, place: state.kindOf(r.place) });
        tick(state);
        saveSoon();
        return r;
      },
      saved() {
        state.talked(characterId, told, Date.now());
        saveSoon();
      },
    };
  } catch (err) {
    console.warn(`[town] left out of this turn: ${(err as Error).message}`);
    townReport('town_error', { op: 'turn', error_class: (err as Error).name });
    return null;
  }
}
