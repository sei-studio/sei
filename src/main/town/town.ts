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
  type TownSnapshot,
  type TownViewReport,
} from '../../shared/town';
import type { Growth, News } from '../../shared/grow';
import type { Traits } from '../../shared/townDay';
import type { UserConfig } from '../../shared/characterSchema';
import { loadAnalytics } from '../lazyAnalytics';
import { paths } from '../paths';
import { onScopeSwitchStart } from '../profile/scopeBarrier';
import { factsNow } from './islandFacts';
import { TownState, type ActResult, type By } from './townState';
import { readTown, writeTown } from './townStore';

export interface TownWorld {
  /** The companions in the player's party, with the config they were read from. */
  party(cfg: TownConfig): Promise<(TownMember & { traits?: Traits })[]>;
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
/** Counts what the island reported, so an older report that waited for the disk never comes last. */
let reports = 0;
let town: { state: TownState; file: string } | null = null;
let opening: { file: string; p: Promise<TownState> } | null = null;
/** What grows on the island, as it was read last. */
let growth: Growth | null = null;
let timer: NodeJS.Timeout | null = null;
let saving: NodeJS.Timeout | null = null;

const SAVE_MS = 2000;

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
  if (town?.state.dirty) void save();
  town = null;
  opening = null;
  growth = null;
}
onScopeSwitchStart(drop);

async function save(): Promise<void> {
  const t = town;
  if (!t || !t.state.dirty) return;
  t.state.dirty = false;
  try {
    await writeTown(t.file, t.state.saved());
  } catch (err) {
    console.warn(`[town] not saved: ${(err as Error).message}`);
    townReport('town_error', { op: 'save', error_class: (err as NodeJS.ErrnoException).code ?? 'unknown' });
  }
}
function saveSoon(): void {
  if (saving || !town?.state.dirty) return;
  saving = setTimeout(() => {
    saving = null;
    void save();
  }, SAVE_MS);
  saving.unref?.();
}

async function open(w: TownWorld): Promise<TownState> {
  const file = paths.townPath();
  if (town?.file === file) return town.state;
  if (opening?.file === file) return opening.p;
  const p = readTown(file).then(({ problem, ...saved }) => {
    if (problem) townReport('town_error', { op: 'load', error_class: problem });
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
      problem !== 'unreadable',
    );
    if (opening?.p === p) {
      town = { state, file };
      opening = null;
    }
    return state;
  });
  opening = { file, p };
  return p;
}

/** The town as it is now, or null when it is off. */
async function current(cfgIn?: TownConfig): Promise<TownState | null> {
  if (!world || !shown || import.meta.env.VITE_SEI_ISLAND !== '1') return null;
  const w = world;
  const cfg = cfgIn ?? (await w.config());
  if (!townOn(cfg)) return null;
  const state = await open(w);
  const party = await w.party(cfg);
  state.setRoster(rosterOf(party, cfg.preferred_name), new Map(party.flatMap((m) => (m.traits ? [[m.id, m.traits] as const] : []))));
  if (growth) state.setFacts(factsNow(growth, party.map((m) => m.id)), Date.now());
  state.sync(Date.now());
  tick(state);
  saveSoon();
  return state;
}

/** While the player watches, somebody moves on when her time at a place is over. */
function tick(state: TownState): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!state.isOpen) return;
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
  // What they do from now on is not followed here.
  (await open(world)).lost();
  await save();
}

/** The island says what the player sees of it. Also asked again when an activity changed. */
export async function townView(v: TownViewReport): Promise<TownSnapshot | null> {
  const n = ++reports;
  // Closing must reach a town that was just switched off.
  if (v.seen === 'closed') {
    town?.state.view('closed', null, Date.now());
    if (timer) clearTimeout(timer);
    timer = null;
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

/** The island grew, or was read (grow.ts): a plant, a new part, a finished request are there for them too. */
export function townGrown(g: Growth): void {
  growth = g;
  void current().catch(() => {});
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

/** A deleted companion leaves no trace in the town, but for the id in the day it left; a reset memory forgets what they did there. */
export async function townForget(characterId: string): Promise<void> {
  if (import.meta.env.VITE_SEI_ISLAND !== '1' || !world) return;
  const state = town?.state ?? (await open(world));
  state.forget(characterId);
  await save();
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
