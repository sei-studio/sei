/**
 * The quest book in the main process (T904): brings together what the app saw, lets the pure rules (shared/quests) decide, and keeps the
 * result in the island's book (main/islandAccount), which is the only place where it is written down. No model is asked, and none can say
 * that something was done.
 *
 * Two ways in. `look` reads the newest rows of the transcripts, where calls, games and typed lines are anyway; it may run as often as it
 * likes, and what a crash cut off is counted the next time. `deed` is told by a running game (a diamond, a season): that is in no
 * transcript, so it is written down at once, and waits in memory while that is not possible. Connected in host.ts. On the classic home nothing here runs.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { dateOf, type Growth } from '../../shared/grow';
import type { ChatMessage } from '../../shared/ipc';
import { doInBook, isFinished, type BookCode } from '../../shared/islandAccount';
import {
  answered, answerName, canDoAgain, diedIn, isGameName, LOOK_BACK, noteAlone, noteZone, offsetAt, questDef, questView, solve, waitForName, whoIs, wildDay,
  type Facts, type Finished, type Island, type Local, type Proven, type QuestBookView, type QuestsDone,
} from '../../shared/quests';
import type { IslandAccount, Turn } from '../islandAccount/account';
import type { Saved } from '../islandAccount/files';
import { questFacts } from './rows';

/** After something happened: the next one is often right behind it. */
export const SOON_MS = 3_000;
/** Between two looks nobody asked for. */
export const GAP_MS = 20_000;
/** What waits to be written down, and how often it is tried while its own profile is open. */
const MOST_WAITING = 50, MOST_TRIES = 30;

/** An id as the numbers take it (main/analyticsText.ts): with a dot it would look like the name of a server. */
const codeOf = (id: string): string => id.replace('.', '_');

export interface QuestPerson {
  id: string;
  name: string;
  /** The player made them. */
  own: boolean;
  /** 0: not known. */
  created: number;
  housed: boolean;
}
export interface QuestWorld {
  account(): IslandAccount | null;
  /** This profile has an island already. */
  begun(): Promise<boolean>;
  people(): Promise<QuestPerson[]>;
  /** The names companions go by in Minecraft. */
  mcNames(name: string): string[];
  /** The player's own figure was saved once. */
  hasLook(): Promise<boolean>;
  growth(): Promise<Growth | null>;
  memoryDir(id: string): string;
  rows(id: string, from: number): Promise<ChatMessage[]>;
  done(d: QuestsDone): void;
  report(event: string, props: Record<string, string | number | boolean>): void;
  now(): number;
  /** Minutes east of UTC. */
  tz(): number;
}
/** Told by a running game or the island, in no transcript. `save` says whether it is written down now. */
interface Waiting {
  /** The profile it happened in. Nobody else's book gets it. */
  scope: string;
  save(t: Turn): Promise<boolean>;
  tries: number;
}
interface Outcome {
  done: Finished[];
  titles: string[];
  past: boolean;
}

const MINECRAFT: Record<string, string> = {
  sleep: 'minecraft.sleep', iron_pick: 'minecraft.iron_pick', tame: 'minecraft.tame', diamond: 'minecraft.diamond', nether: 'minecraft.nether', end: 'minecraft.end', dragon: 'minecraft.dragon', wings: 'star.wings',
};
const WILD: Record<string, string> = { fire: 'dst.fire', machine: 'dst.machine', meal: 'dst.meal', winter: 'dst.winter', back: 'dst.back', day100: 'dst.day100' };

export class Quests {
  private shown = false;
  private timer: NodeJS.Timeout | null = null;
  private looked = 0;
  private looking: Promise<void> | null = null;
  private readonly told = new Set<string>();
  private waiting: Waiting[] = [];
  private saving: Promise<void> = Promise.resolve();
  /** The profile that was open last. While it changes nobody can be asked. */
  private scope = '';
  /** Goes up with every import, so a count that began before does not say it read what came meanwhile. */
  private imports = 0;
  /** Names the player said no to, and when. */
  private readonly saidNo = new Map<string, number>();
  /** Since when a companion is in a Minecraft world, and since when somebody of them is there without a break. */
  private readonly inWorld = new Map<string, { since: number; began: number }>();

  constructor(private readonly w: QuestWorld) {}

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.moment();
    if (on) this.soon();
    else if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
  /** Something was written into a transcript, or somebody else signed in. */
  soon(): void {
    if (!this.shown || this.timer) return;
    const wait = Math.min(GAP_MS, Math.max(SOON_MS, this.looked + GAP_MS - this.w.now()));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.count();
    }, wait);
    this.timer.unref?.();
  }
  /** Another account: what was counted a moment ago was for the one before. */
  switched(): void {
    this.looked = 0;
    this.soon();
  }

  // ── for the pages ─────────────────────────────────────────────────────

  async look(): Promise<QuestBookView | null> {
    if (Math.abs(this.w.now() - this.looked) > SOON_MS) await this.count();
    return this.view();
  }
  private async view(): Promise<QuestBookView | null> {
    const a = this.w.account(), t = a?.moment();
    const r = a && t ? await a.quests(t, () => null) : null;
    return r && questView(r.book, r.local);
  }
  /** Opens a finished quest again. The days together cannot be done a second time. */
  async reset(quest: string): Promise<{ code: BookCode; view: QuestBookView } | null> {
    const def = questDef(quest);
    const r = await this.change((s) => (def && canDoAgain(def) ? this.inBook(s, { do: 'reset', quest }) : ('not_finished' as const)));
    if (r?.out === 'ok') this.w.report('quest_reset', { quest: codeOf(quest), chapter: def!.chapter });
    return r && { code: r.out, view: questView(r.book, r.local) };
  }
  async wear(title: string | null): Promise<{ code: BookCode; view: QuestBookView } | null> {
    const r = await this.change((s) => this.inBook(s, { do: 'wear', title }));
    if (r?.out === 'ok') this.w.report('title_worn', { title_id: title ? codeOf(title) : 'none' });
    return r && { code: r.out, view: questView(r.book, r.local) };
  }
  private inBook(s: Saved, a: Parameters<typeof doInBook>[1]): BookCode {
    const r = doInBook(s.book, a, this.w.now());
    s.book = r.book;
    return r.code;
  }
  /** Which of the names is the player. What waited for it counts now, from when it was. */
  async iAm(name: string | null): Promise<QuestBookView | null> {
    const r = await this.change((s) => {
      const a = answerName(s.quests, name);
      if (!a) return null;
      for (const n of s.quests.ask?.names ?? []) this.saidNo.set(n.toLowerCase(), this.w.now());
      s.quests = a.local;
      return this.solved(s, { sits: [], typed: [] }, null, a.proven, false);
    });
    if (r?.out) {
      this.w.report('quest_player_named', { answer: name === null ? 'none' : 'name' });
      this.tell(r.out);
    }
    return r && questView(r.book, r.local);
  }

  // ── what was seen ─────────────────────────────────────────────────────

  /** The open profile, or null while it changes. */
  private moment(): Turn | null {
    const t = this.w.account()?.moment() ?? null;
    if (t) this.scope = t.scope;
    return t;
  }
  private async change<T>(fn: (s: Saved) => T, at?: Turn): Promise<{ out: T; book: Saved['book']; local: Local } | null> {
    const a = this.w.account(), t = at ?? a?.moment();
    return a && t ? a.quests(t, fn) : null;
  }
  private solved(s: Saved, facts: Facts, island: Island | null, live: readonly Proven[], past: boolean): Outcome {
    const now = this.w.now();
    s.quests = noteZone(s.quests, now, this.w.tz());
    const r = solve(s.book, s.quests, { facts, island, live, now });
    s.book = r.book;
    s.quests = r.local;
    return { done: r.done, titles: r.titles, past };
  }
  private tell({ done, titles, past }: Outcome, quiet = false): void {
    if (!done.length && !titles.length) return;
    if (past) this.w.report('quests_past_counted', { quests: done.length, titles: titles.length });
    else {
      for (const { quest, who } of done) {
        const q = questDef(quest)!;
        this.w.report('quest_completed', { quest: codeOf(quest), chapter: q.chapter, proof: q.proof, points: q.points, companions: who.length });
      }
      for (const title of titles) this.w.report('title_earned', { title_id: codeOf(title) });
    }
    if (quiet) return;
    this.w.done({ quests: done.map((d) => ({ id: d.quest, who: d.who })), titles, past });
  }
  /** Once in every run of the app: how often does not matter, that it happens does. */
  private once(event: string, props: Record<string, string>): void {
    const key = `${event} ${Object.values(props).join(' ')}`;
    if (this.told.has(key)) return;
    this.told.add(key);
    this.w.report(event, props);
  }
  private ignored(game: string, reason: string): void {
    this.once('quest_proof_ignored', { game, reason });
  }
  /** Something did not work. `error_class` is a code, or the kind of error, never its text. */
  private fault(op: 'count' | 'save' | 'lost', err: unknown): void {
    const e = err as (Error & { code?: unknown }) | null;
    this.once('quest_book_error', { op, error_class: typeof e?.code === 'string' ? e.code : (e?.name ?? 'unknown') });
  }

  /** Counts what is new in the transcripts and on the island. One at a time. What fails is reported, and tried again with the next look. */
  private async count(): Promise<void> {
    while (this.looking) await this.looking;
    this.looking = this.saveWaiting()
      .then(() => this.counting())
      .catch((err: unknown) => this.fault('count', err))
      .finally(() => (this.looking = null));
    return this.looking;
  }
  private async counting(): Promise<void> {
    const t = this.moment(), imports = this.imports;
    const known = t && (await this.change((s) => s.quests, t))?.out;
    if (!t || !known) return;
    const now = this.w.now();
    const people = await this.w.people();
    // The same window for all: who sat in the same call is only seen when both are read. Somebody new is read from the beginning.
    const marks = people.flatMap((p) => known.read[p.id] ?? []);
    const from = marks.length ? Math.max(1, Math.min(now, ...marks) - LOOK_BACK) : 0;
    const date = (ms: number): string => dateOf(ms, offsetAt(known.zones, ms));
    const facts: Facts = { sits: [], typed: [] };
    const read: string[] = [];
    for (const p of people) {
      const since = known.read[p.id] ? from : 0;
      try {
        const s = since > 0 ? await stat(path.join(this.w.memoryDir(p.id), 'chat.jsonl')).catch(() => undefined) : undefined;
        if (!s || s.mtimeMs >= since) {
          const f = await questFacts(p.id, await this.w.rows(p.id, since), date, () => this.ignored('transcript', 'bad_row'));
          facts.sits.push(...f.sits);
          facts.typed.push(...f.typed);
        }
        read.push(p.id);
      } catch (err) {
        // Held by something else: from the same day again next time.
        this.ignored('transcript', (err as NodeJS.ErrnoException).code ?? 'unreadable');
      }
    }
    const g = await this.w.growth();
    const given = (id: string): boolean => {
      const h = g?.homes[id];
      return !!h && [...Object.values(h.slots), ...h.yard].some((x) => x?.by === 'player');
    };
    const island: Island = { people: people.map(({ id, own, created, housed }) => ({ id, own, created, housed, given: given(id) })), look: await this.w.hasLook(), ideas: g?.quests.done ?? 0 };
    // Somebody whose transcript is new here brings what was long ago (signing in takes it along).
    const fresh = new Set(people.filter((p) => !known.read[p.id]).map((p) => p.id));
    const old = facts.sits.some((x) => fresh.has(x.who) && x.at < from) || facts.typed.some((x) => fresh.has(x.who) && x.times[0] < from);
    // A new player has no past: what the start itself brought is in the book, but nothing to talk about.
    const quiet = !Object.keys(known.read).length && ![...facts.sits.map((x) => x.at), ...facts.typed.flatMap((x) => x.times)].some((at) => at < now - 24 * 3600e3);
    const r = await this.change((s) => {
      const said = answered(s.quests);
      if (said) s.quests = said.local;
      const out = this.solved(s, facts, island, said?.proven ?? [], old || !Object.keys(s.quests.read).length);
      if (imports !== this.imports) return out;
      // Only who is still here: the list does not grow for ever, and who comes back is read from the beginning.
      s.quests = { ...s.quests, read: Object.fromEntries(people.flatMap((p) => (read.includes(p.id) ? [[p.id, now]] : s.quests.read[p.id] ? [[p.id, s.quests.read[p.id]]] : []))) };
      return out;
    }, t);
    if (!r) return;
    this.looked = this.w.now();
    this.tell(r.out, quiet);
  }
  async beforeWipe(): Promise<void> {
    if (await this.w.begun().catch(() => false)) await this.count();
  }

  // ── what is in no transcript ──────────────────────────────────────────

  /** Resolves when it was tried once. It never fails: what cannot be written down now waits, in its order. */
  private keep(save: Waiting['save'], scope?: string): Promise<void> {
    this.moment();
    const of = scope ?? this.scope;
    if (!of) return Promise.resolve();
    this.waiting.push({ scope: of, save, tries: 0 });
    if (this.waiting.length > MOST_WAITING) {
      this.waiting.shift();
      this.fault('lost', { name: 'too_many' });
    }
    return this.saveWaiting();
  }
  private saveWaiting(): Promise<void> {
    return (this.saving = this.saving.then(() => this.saveNow()).catch((err: unknown) => this.fault('save', err)));
  }
  private async saveNow(): Promise<void> {
    const t = this.moment();
    for (const x of this.waiting.filter((w) => !t || w.scope === t.scope)) {
      let why: unknown = { name: 'not_now' };
      const ok = !!t && (await x.save(t).catch((err: unknown) => void (why = err)));
      if (!ok && t) this.fault('save', why);
      if (ok || (t && ++x.tries >= MOST_TRIES)) {
        this.waiting = this.waiting.filter((w) => w !== x);
        if (!ok) this.fault('lost', why);
        continue;
      }
      // The next one may need this one: a spring its winter.
      this.soon();
      return;
    }
  }
  imported(scope: string, ids: readonly string[]): Promise<void> {
    this.imports++;
    return this.keep(async (t) => {
      if (!(await this.w.begun())) return true;
      const r = await this.change((s) => void (s.quests = { ...s.quests, read: Object.fromEntries(Object.entries(s.quests.read).filter(([id]) => !ids.includes(id))) }), t);
      if (r) this.switched();
      return !!r;
    }, scope);
  }
  /** The player signed in and took the local profile along. */
  brought(scope: string): void {
    for (const x of this.waiting) if (x.scope === 'local') x.scope = scope;
    this.switched();
  }

  /** The player put something at somebody's home. */
  gave(who: string): Promise<void> {
    const at = this.w.now();
    return this.keep((t) => this.live(t, [{ id: 'first.give', who: [who], from: at, at }]));
  }
  private async live(t: Turn, proven: Proven[], first: (s: Saved) => void = () => {}): Promise<boolean> {
    const r = await this.change((s) => {
      first(s);
      return this.solved(s, { sits: [], typed: [] }, null, proven, false);
    }, t);
    if (r) this.tell(r.out);
    return !!r;
  }

  /** What a running game told (bot/adapter/<game>). `who`: the companion that was there. */
  async deed(who: string, raw: unknown): Promise<void> {
    if (!this.shown || raw === null || typeof raw !== 'object') return;
    const d = raw as Record<string, unknown>, at = this.w.now(), deed = String(d.deed);
    const here = (id: string, from = at): Proven => ({ id, who: [who], from, at });
    if (d.game === 'stardew') return deed === 'season' ? this.keep((t) => this.live(t, [here('stardew.season')])) : undefined;
    if (d.game === 'dontstarve') return this.keep((t) => this.wild(t, here, deed, d, at));
    if (d.game === 'minecraft') {
      const began = this.worldBegan(who, Number(d.since) || 0, d.joined === true);
      return this.keep((t) => this.mined(t, here, who, d, deed, at, began));
    }
  }
  /** When the companions came into the world they are in. One who comes to another (`joined`) is in the same sitting. */
  private worldBegan(who: string, since: number, joined: boolean): number {
    const was = this.inWorld.get(who);
    if (was?.since === since) return was.began;
    const others = joined ? [...this.inWorld].filter(([id]) => id !== who).map(([, x]) => x.began) : [];
    const began = others.length ? Math.min(since, Math.max(...others)) : since;
    this.inWorld.set(who, { since, began });
    return began;
  }
  /** False: not now. */
  private async mined(t: Turn, here: (id: string) => Proven, who: string, d: Record<string, unknown>, deed: string, at: number, began: number): Promise<boolean> {
    if (!isGameName(d.by)) return true;
    const by = d.by, companions = new Set((await this.w.people()).flatMap((p) => this.w.mcNames(p.name)).map((n) => n.toLowerCase()));
    // The bot knows the others too, but it is told about them a moment after they are there.
    const no = (reason: string): true => {
      this.ignored('minecraft', reason);
      return true;
    };
    if (companions.has(by.toLowerCase())) return no('companion');
    if (deed === 'alone') return !!(await this.change((s) => void (s.quests = noteAlone(s.quests, by)), t));
    const id = Object.hasOwn(MINECRAFT, deed) ? MINECRAFT[deed] : null;
    if (!id) return true;
    if (d.creative === true) return no('creative');
    const people = (Array.isArray(d.people) ? d.people : []).filter(isGameName).filter((n) => !companions.has(n.toLowerCase())).slice(0, 20);
    let is = '';
    const r = await this.change((s) => {
      // At most once while they are in the same world.
      const w = whoIs(s.quests, by, people, began > (this.saidNo.get(by.toLowerCase()) ?? 0));
      is = w.is;
      if (w.is === 'you') {
        if (people.every((n) => n.toLowerCase() === by.toLowerCase())) s.quests = noteAlone(s.quests, by);
        return this.solved(s, { sits: [], typed: [] }, null, [here(id)], false);
      }
      // Nothing to ask when it would not change anything.
      if (w.is === 'ask' && !(questDef(id) ? isFinished(s.book, id) : 'minecraft.star' in s.book.titles)) s.quests = waitForName(s.quests, w.names, { by, id, who, at });
      return null;
    }, t);
    if (!r) return false;
    if (r.out) this.tell(r.out);
    return is === 'you' || no(is === 'ask' ? 'unknown_player' : 'stranger');
  }
  private async wild(t: Turn, here: (id: string, from?: number) => Proven, deed: string, d: Record<string, unknown>, at: number): Promise<boolean> {
    const world = String(d.world ?? '').slice(0, 64);
    if (Object.hasOwn(WILD, deed)) return this.live(t, [here(WILD[deed])]);
    if (deed === 'died') return !!(await this.change((s) => void (s.quests = diedIn(s.quests, world)), t));
    if (deed !== 'day') return true;
    const proven: Proven[] = [];
    return this.live(t, proven, (s) => {
      const { local, whole } = wildDay(s.quests, world, { day: Number(d.day) || 0, season: String(d.season), left: Number(d.left) || 0, dead: d.dead === true }, at);
      s.quests = local;
      if (whole !== null) proven.push(here('dst.whole_winter', whole));
    });
  }
}
