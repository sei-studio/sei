/**
 * The quest book in the main process (T904): brings together what the app saw, lets the pure rules (shared/quests) decide, and keeps the
 * result in the island's book (main/islandAccount), which is the only place where it is written down. No model is asked, and none can say
 * that something was done.
 *
 * Two ways in. `look` reads the newest rows of the transcripts, where calls, games and typed lines are anyway; it may run as often as it
 * likes, and what a crash cut off is counted the next time. `deed` is told by a running game (a diamond, a season): that is in no
 * transcript, so it is written down at once. Connected in host.ts. On the classic home nothing here runs.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { dateOf, type Growth } from '../../shared/grow';
import type { ChatMessage } from '../../shared/ipc';
import { doInBook, isFinished, type BookCode } from '../../shared/islandAccount';
import {
  answerName, canDoAgain, diedIn, isGameName, LOOK_BACK, noteAlone, noteZone, offsetAt, questDef, questView, solve, waitForName, whoIs, winterCame, winterWent,
  type Facts, type Finished, type Island, type Local, type Proven, type QuestBookView, type QuestsDone,
} from '../../shared/quests';
import type { IslandAccount, Turn } from '../islandAccount/account';
import type { Saved } from '../islandAccount/files';
import { questFacts } from './rows';

/** After something happened: the next one is often right behind it. */
export const SOON_MS = 3_000;
/** Between two looks nobody asked for. */
export const GAP_MS = 20_000;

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
interface Outcome {
  done: Finished[];
  titles: string[];
  past: boolean;
}

const MINECRAFT: Record<string, string> = {
  sleep: 'minecraft.sleep', iron_pick: 'minecraft.iron_pick', tame: 'minecraft.tame', diamond: 'minecraft.diamond', nether: 'minecraft.nether', end: 'minecraft.end', dragon: 'minecraft.dragon', wings: 'star.wings',
};
const WILD: Record<string, string> = { fire: 'dst.fire', machine: 'dst.machine', meal: 'dst.meal', back: 'dst.back', day100: 'dst.day100' };

export class Quests {
  private shown = false;
  private timer: NodeJS.Timeout | null = null;
  private looked = 0;
  private looking: Promise<void> | null = null;
  private readonly told = new Set<string>();

  constructor(private readonly w: QuestWorld) {}

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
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
      void this.count().catch(() => {});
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
    if (Math.abs(this.w.now() - this.looked) > SOON_MS) await this.count().catch(() => {});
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
    if (r?.out === 'ok') this.w.report('quest_reset', { quest, chapter: def!.chapter });
    return r && { code: r.out, view: questView(r.book, r.local) };
  }
  async wear(title: string | null): Promise<{ code: BookCode; view: QuestBookView } | null> {
    const r = await this.change((s) => this.inBook(s, { do: 'wear', title }));
    if (r?.out === 'ok') this.w.report('title_worn', { title: title ?? 'none' });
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
  private tell({ done, titles, past }: Outcome): void {
    if (!done.length && !titles.length) return;
    if (past) this.w.report('quests_past_counted', { quests: done.length, titles: titles.length });
    else {
      for (const { quest, who } of done) {
        const q = questDef(quest)!;
        this.w.report('quest_completed', { quest, chapter: q.chapter, proof: q.proof, points: q.points, companions: who.length });
      }
      for (const title of titles) this.w.report('title_earned', { title });
    }
    this.w.done({ quests: done.map((d) => ({ id: d.quest, who: d.who })), titles, past });
  }
  /** Once in every run of the app: how often does not matter, that it happens does. */
  private ignored(game: string, reason: string): void {
    const key = `${game} ${reason}`;
    if (this.told.has(key)) return;
    this.told.add(key);
    this.w.report('quest_proof_ignored', { game, reason });
  }

  /** Counts what is new in the transcripts and on the island. One at a time. */
  private async count(): Promise<void> {
    while (this.looking) await this.looking.catch(() => {});
    this.looking = this.counting().finally(() => (this.looking = null));
    return this.looking;
  }
  private async counting(): Promise<void> {
    const t = this.w.account()?.moment();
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
          const f = await questFacts(p.id, await this.w.rows(p.id, since), date);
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
    const r = await this.change((s) => {
      const out = this.solved(s, facts, island, [], !Object.keys(s.quests.read).length);
      // Only who is still here: the list does not grow for ever, and who comes back is read from the beginning.
      s.quests = { ...s.quests, read: Object.fromEntries(people.flatMap((p) => (read.includes(p.id) ? [[p.id, now]] : s.quests.read[p.id] ? [[p.id, s.quests.read[p.id]]] : []))) };
      return out;
    }, t);
    if (!r) return;
    this.looked = this.w.now();
    this.tell(r.out);
  }
  async beforeWipe(): Promise<void> {
    if (await this.w.begun()) await this.count().catch(() => {});
  }

  /** The player put something at somebody's home. */
  gave(who: string): Promise<void> {
    return this.live([{ id: 'first.give', who: [who], from: this.w.now(), at: this.w.now() }]);
  }
  private async live(proven: Proven[], first: (s: Saved) => void = () => {}): Promise<void> {
    const r = await this.change((s) => {
      first(s);
      return this.solved(s, { sits: [], typed: [] }, null, proven, false);
    });
    if (r) this.tell(r.out);
  }

  /** What a running game told (bot/adapter/<game>). `who`: the companion that was there. */
  async deed(who: string, raw: unknown): Promise<void> {
    if (!this.shown || raw === null || typeof raw !== 'object') return;
    const d = raw as Record<string, unknown>, now = this.w.now(), deed = String(d.deed);
    const here = (id: string, from = now): Proven => ({ id, who: [who], from, at: now });
    if (d.game === 'stardew') return deed === 'season' ? this.live([here('stardew.season')]) : undefined;
    if (d.game === 'dontstarve') return this.wild(here, deed, String(d.world ?? '').slice(0, 64), Number(d.day) || 0);
    if (d.game !== 'minecraft' || !isGameName(d.by)) return;
    const by = d.by, companions = new Set((await this.w.people()).flatMap((p) => this.w.mcNames(p.name)).map((n) => n.toLowerCase()));
    // The bot knows the others too, but it is told about them a moment after they are there.
    if (companions.has(by.toLowerCase())) return this.ignored('minecraft', 'companion');
    if (deed === 'alone') return void (await this.change((s) => void (s.quests = noteAlone(s.quests, by))));
    const id = Object.hasOwn(MINECRAFT, deed) ? MINECRAFT[deed] : null;
    if (!id) return;
    if (d.creative === true) return this.ignored('minecraft', 'creative');
    const people = (Array.isArray(d.people) ? d.people : []).filter(isGameName).filter((n) => !companions.has(n.toLowerCase())).slice(0, 20);
    let is = '';
    const r = await this.change((s) => {
      const w = whoIs(s.quests, by, people);
      is = w.is;
      if (w.is === 'you') return this.solved(s, { sits: [], typed: [] }, null, [here(id)], false);
      // Nothing to ask when it would not change anything.
      if (w.is === 'ask' && !(questDef(id) ? isFinished(s.book, id) : 'minecraft.star' in s.book.titles)) s.quests = waitForName(s.quests, w.names, { by, id, who, at: now });
      return null;
    });
    if (r?.out) this.tell(r.out);
    else if (is) this.ignored('minecraft', is === 'ask' ? 'unknown_player' : 'stranger');
  }
  private async wild(here: (id: string, from?: number) => Proven, deed: string, world: string, day: number): Promise<void> {
    if (Object.hasOwn(WILD, deed)) return this.live([here(WILD[deed])]);
    if (deed === 'winter') return this.live([here('dst.winter')], (s) => void (s.quests = winterCame(s.quests, world, day, this.w.now())));
    if (deed === 'died') return void (await this.change((s) => void (s.quests = diedIn(s.quests, world))));
    if (deed !== 'spring') return;
    const proven: Proven[] = [];
    await this.live(proven, (s) => {
      const began = s.quests.winters[world]?.at;
      const { local, whole } = winterWent(s.quests, world, day);
      s.quests = local;
      if (whole) proven.push(here('dst.whole_winter', began));
    });
  }
}
