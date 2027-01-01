/**
 * The island and the account (T845). Keeps the book (shared/islandAccount) and the inbox on this computer, and brings them together with
 * what the account has: when the island opens, every hour while it is open, and some time after something changed. Everything works
 * without a connection and without an account; then it stays on this computer.
 *
 * Which account: every step looks at the profile folder that is active now, reads the file, changes it and writes it. Nothing is kept in
 * memory between two steps. What comes back from the server only counts when the same account is still signed in, and a session is only
 * used for the folder of its own account.
 *
 * Connected in host.ts. On the classic home nothing here runs.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { UiLanguage } from '../../shared/uiLanguage';
import { GROWTH_VERSION, readGrowth, type Growth } from '../../shared/grow';
import {
  ANSWERS_A_DAY, ANSWERS_A_LETTER, answerProblem, asFound, asOldest, BOOK_VERSION, choose, cleanAnswer, doInBook, giftKeep, inboxOf, isFinished, daysHere, markLetter, mergeBooks,
  pointsWith, readAnswer, readBook, readLetter, shortName, stable, wholeIn,
  type AccountSync, type Answer, type AnswerResult, type Book, type BookCode, type GameAction, type IslandAccountChanged, type IslandAccountView, type Letter, type PlayerAction,
} from '../../shared/islandAccount';
import { isNewerGrowth, joinGrowth, savedGrowth } from '../../shared/islandAccount/growth';
import { joinLocal } from '../../shared/quests/local';
import { questsBrought } from '../quests/current';
import { CloudError, isDown, type Head, type IslandCloud, type Part, type SaveRow, type SendOutcome } from './cloud';
import { pictureOf, putAside, readInbox, readOwner, readPicture, readSaved, removeFiles, removeOwner, writeInbox, writeOwner, writePicture, writeSaved, type Inbox, type Saved } from './files';

const MIN = 60_000;
/** The mark of a row in the account that is no picture this Sei can read. */
const NO_PICTURE = 'none';
export const EVERY_MS = 60 * MIN;
/** After the first change, and between two uploads. */
export const PUSH_AFTER_MS = MIN;
export const PUSH_EVERY_MS = 10 * MIN;
/**
 * When something did not work: a computer that wakes up without a network should not wait an hour for its island. After these every hour.
 * Up to half as long again, so that not everybody is back in the same second when the server is.
 */
export const AGAIN_MS = [MIN, 5 * MIN, 15 * MIN] as const;
const SPREAD = 0.5;
/** An answer the server neither takes nor refuses is given up after so many visits. */
const MOST_TRIES = 5;
/** Kept with their text. */
const MOST_UNSENT = 50;
/** At signing out. */
const FLUSH_MS = 3000;
const DAY = 86_400_000;

/** What the settings of this profile say about the player's card. */
export interface CardSettings {
  name: string;
  look: Record<string, unknown> | null;
  picture: Buffer | null;
}
export interface AccountWorld {
  /** The active profile: an account id, or `local`. */
  scope(): string;
  /** Moves with every change of the profile, and is odd or even as you like: only whether it is the same counts. */
  turn(): number;
  /** While an account is being switched nothing is sent or taken. */
  switching(): boolean;
  /** The island folder of a profile. */
  dir(scope: string): string;
  session(): Promise<{ userId: string; since: number; cloud: IslandCloud } | null>;
  /** Reads the growth of the active profile, and keeps what `fn` makes of it. Null: not now, or a newer Sei wrote it. */
  growth(fn: (mine: Growth | null, now: number, tz: number) => Growth | null): Promise<{ growth: Growth | null } | null>;
  /**
   * The town folder of any profile. `read` throws when there is one and it cannot be read now. `aside`: the growth is kept as a copy that
   * nothing reads. False: something is still there.
   */
  town(scope: string): { read(): Promise<Growth | null>; remove(what: 'growth' | 'all'): Promise<boolean>; aside(): Promise<boolean> };
  card(): Promise<CardSettings>;
  /** Writes what is given, unless the settings are no longer `was`. */
  setCard(was: CardSettings, to: Partial<CardSettings>): Promise<boolean>;
  /** Small enough for the account, without what a camera wrote into it. Null: it cannot be read. */
  shrink(picture: Buffer): { mime: string; data: Buffer } | null;
  lang(): Promise<UiLanguage>;
  atLeast(version: string): boolean;
  changed(c: IslandAccountChanged): void;
  report(event: string, props: Record<string, string | number | boolean>): void;
  now(): number;
  /** 0 to 1. */
  random(): number;
}
/** Whose island it is right now. */
export interface Turn {
  scope: string;
  turn: number;
  dir: string;
}
interface Asked {
  /** The next visit, and how many before it did not work. */
  next: number;
  fails: number;
  /** Whether the last visit found the server. */
  reached?: boolean;
  pushed: number;
  /** For each part that could not be saved: not again before this. */
  brake: Record<Part, { until: number; fails: number }>;
  sync: AccountSync;
}
/** `visit`: asks and gives. `push`: gives what the player changed. `leave`: gives everything, now or never. */
type Way = 'visit' | 'push' | 'leave';
const classOf = (err: unknown): string => (err instanceof CloudError ? err.error_class : ((err as NodeJS.ErrnoException | null)?.code ?? 'unknown'));
/** The account was changed while something was on its way. */
class Moved extends Error {}

const mark = (v: unknown): string => createHash('sha1').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : stable(v)).digest('hex').slice(0, 20);
export const LOCAL = 'local';
/** The player's own calendar day. */
export function dayOf(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export class IslandAccount {
  private line: Promise<unknown> = Promise.resolve();
  private shown = false;
  private hourly: NodeJS.Timeout | null = null;
  private pushing: NodeJS.Timeout | null = null;
  private syncing: Promise<void> | null = null;
  /** By profile: when the account is asked next, how often that failed, when something was sent last, and how it went. */
  private readonly asked = new Map<string, Asked>();
  /** Deleted accounts: nothing is written to their folder again. */
  private readonly gone = new Set<string>();
  private readonly told = new Set<string>();

  constructor(private readonly w: AccountWorld) {}

  // ── one step after the other ──────────────────────────────────────────

  private here(): Turn {
    const scope = this.w.scope();
    return { scope, turn: this.w.turn(), dir: this.w.dir(scope) };
  }
  private same(t: Turn): boolean {
    return this.w.scope() === t.scope && this.w.turn() === t.turn && !this.gone.has(t.scope);
  }
  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.line.then(fn);
    this.line = p.catch(() => {});
    return p;
  }
  /** Reads the book, and writes it when `fn` changed something. Null: a newer Sei wrote it, or the account is another one now. */
  private withBook<T>(t: Turn, fn: (s: Saved) => Promise<T> | T): Promise<T | null> {
    return this.inTurn(async () => {
      if (!this.same(t) || (t.scope === LOCAL && !(await this.cleared()))) return null;
      const s = await readSaved(t.dir);
      if (!s) {
        this.state(t.scope).sync = 'newer';
        return null;
      }
      const before = stable(s);
      if (!s.book.card.since) s.book = doInBook(s.book, { do: 'since', at: this.w.now() }, this.w.now()).book;
      const out = await fn(s);
      if (!this.same(t)) return null;
      if (stable(s) !== before) await writeSaved(t.dir, s);
      return out;
    });
  }
  private state(scope: string): Asked {
    let s = this.asked.get(scope);
    if (!s) this.asked.set(scope, (s = { next: 0, fails: 0, pushed: 0, brake: { book: { until: 0, fails: 0 }, growth: { until: 0, fails: 0 }, picture: { until: 0, fails: 0 } }, sync: scope === LOCAL ? 'local' : 'waiting' }));
    return s;
  }
  /** How long until the next try, after so many that did not work. */
  private again(fails: number): number {
    return (AGAIN_MS[fails - 1] ?? EVERY_MS) * (1 + SPREAD * this.w.random());
  }
  private fault(op: string, error_class: string): void {
    const key = `${op} ${error_class}`;
    if (this.told.has(key)) return;
    this.told.add(key);
    console.warn(`[island-account] ${op}: ${error_class}`);
    this.w.report('island_account_error', { op, error_class });
  }

  // ── for the pages and the game ────────────────────────────────────────

  async look(): Promise<IslandAccountView | null> {
    const t = this.here();
    const book = await this.withBook(t, (s) => s.book);
    return book && this.view(t, book);
  }
  private async view(t: Turn, book: Book): Promise<IslandAccountView | null> {
    const inbox = await this.inTurn(() => readInbox(t.dir));
    const letters = await this.shownLetters(t, book, inbox);
    // Somebody else is signed in by now: this is not for their window.
    if (!this.same(t)) return null;
    const who = new Set([...Object.keys(book.talk), ...Object.keys(book.today), ...Object.values(book.quests).flatMap((q) => Object.keys(q.who))]);
    return {
      book,
      points: Object.fromEntries([...who].map((id) => [id, pointsWith(book, id)])),
      finished: Object.keys(book.quests).filter((id) => isFinished(book, id)),
      days: daysHere(book),
      sync: this.state(t.scope).sync,
      unread: letters.filter((l) => !l.read).length,
      unsent: inbox.answers.filter((a) => a.state === 'refused'),
    };
  }
  /** What the player does, and what the game found out: one action, or several that belong together. The code is the last one's. */
  async act(a: PlayerAction | GameAction | readonly GameAction[]): Promise<{ code: BookCode; view: IslandAccountView } | null> {
    const t = this.here();
    const r = await this.withBook(t, (s) => {
      let code: BookCode = 'same';
      const was = s.book;
      for (const one of Array.isArray(a) ? (a as readonly GameAction[]) : [a as PlayerAction | GameAction]) {
        const next = doInBook(s.book, one, this.w.now());
        s.book = next.book;
        code = next.code;
      }
      return { code, book: s.book, changed: s.book !== was };
    });
    if (!r) return null;
    if (r.changed) this.pushSoon(t);
    const view = await this.view(t, r.book);
    return view && { code: r.code, view };
  }

  /** The account that is open now, for something that has to be read before `quests` can be asked. Null: not while it changes. */
  moment(): Turn | null {
    return this.w.switching() ? null : this.here();
  }
  /** The quests look at the book and change it, together with what only this computer keeps for them. Null: another account is open by now, or a newer Sei wrote it. */
  async quests<T>(t: Turn, fn: (s: Saved) => T): Promise<{ out: T; book: Book; local: Saved['quests'] } | null> {
    let changed = false;
    const r = await this.withBook(t, (s) => {
      const was = s.book;
      const out = fn(s);
      changed = s.book !== was;
      return { out, book: s.book, local: s.quests };
    });
    if (r && changed) {
      this.pushSoon(t);
      this.w.changed({ growth: false, card: false });
    }
    return r;
  }

  // ── the inbox ─────────────────────────────────────────────────────────

  private async shownLetters(t: Turn, book: Book, inbox?: Inbox): Promise<Letter[]> {
    const { letters, answers } = inbox ?? (await this.inTurn(() => readInbox(t.dir)));
    return inboxOf(letters, answers, book, { now: this.w.now(), lang: await this.w.lang(), name: book.card.name.is, atLeast: (v) => this.w.atLeast(v) });
  }
  async letters(): Promise<Letter[] | null> {
    const t = this.here();
    const book = await this.withBook(t, (s) => s.book);
    const all = book ? await this.shownLetters(t, book) : null;
    return this.same(t) ? all : null;
  }
  private async letter(t: Turn, id: string): Promise<Letter | undefined> {
    const all = await this.letters();
    return this.same(t) ? all?.find((l) => l.id === id) : undefined;
  }
  async read(id: string): Promise<void> {
    const t = this.here();
    const l = await this.letter(t, id);
    if (!l || l.read) return;
    await this.withBook(t, (s) => void (s.book = markLetter(s.book, id, 'read', this.w.now())));
    this.w.report('island_letter_opened', { personal: l.personal });
    this.pushSoon(t);
  }
  async take(id: string): Promise<boolean> {
    const t = this.here();
    const gift = (await this.letter(t, id))?.gift;
    if (!gift) return false;
    const ok = await this.withBook(t, (s) => {
      if (s.book.letters[id]?.took) return false;
      const now = this.w.now();
      const kept = doInBook(s.book, { do: 'keep', keep: giftKeep(id), item: gift.item }, now).book;
      s.book = markLetter(doInBook(kept, { do: 'take', keep: giftKeep(id) }, now).book, id, 'took', now);
      return true;
    });
    if (ok) this.pushSoon(t);
    return ok === true;
  }
  async answer(id: string, raw: string): Promise<AnswerResult | null> {
    const t = this.here();
    const body = cleanAnswer(raw);
    const why = answerProblem(body);
    if (why) return { ok: false, why };
    if (t.scope === LOCAL) return { ok: false, why: 'signed_out' };
    const l = await this.letter(t, id);
    if (!this.same(t)) return null;
    if (!l?.canAnswer || !l.personal) return { ok: false, why: 'closed' };
    const a: Answer = { id: randomUUID(), letter: id, body, at: this.w.now(), state: 'waiting' };
    const room = await this.inTurn(async () => {
      if (!this.same(t)) return null;
      const inbox = await readInbox(t.dir);
      const count = inbox.answers.filter((x) => x.state !== 'refused');
      if (count.filter((x) => x.letter === id).length >= ANSWERS_A_LETTER || count.filter((x) => x.at > a.at - DAY).length >= ANSWERS_A_DAY) return false;
      await writeInbox(t.dir, { ...inbox, answers: [...inbox.answers, a] });
      return true;
    });
    if (room === null) return null;
    if (!room) return { ok: false, why: 'too_many' };
    const got = (await this.sendAnswers(t).catch(() => null))?.out.get(a.id) ?? 'later';
    const state = got === 'sent' ? 'sent' : got === 'later' ? 'waiting' : 'refused';
    this.w.report('island_letter_answered', { state });
    return state === 'refused' ? { ok: false, why: got === 'closed' ? 'closed' : 'not_taken' } : { ok: true, state };
  }
  /**
   * What still waits goes out, oldest first. It is in the file until the server has it. One that does not get through does not keep the
   * others back. `counts`: it is a try, and after some of them it is given up. Not when nothing gets through at all.
   */
  private async sendAnswers(t: Turn, counts = false): Promise<{ out: Map<string, SendOutcome>; wrong?: unknown }> {
    const out = new Map<string, SendOutcome>();
    let wrong: unknown;
    const waiting = (await this.inTurn(() => readInbox(t.dir))).answers.filter((a) => a.state === 'waiting').sort((a, b) => a.at - b.at);
    if (!waiting.length) return { out };
    const cloud = await this.cloud(t);
    if (!cloud) return { out };
    for (const a of waiting) {
      if (!this.same(t) || this.w.switching()) return { out, wrong };
      let got: SendOutcome | null = null;
      try {
        got = await cloud.cloud.answer(a);
      } catch (err) {
        wrong = err;
        if (isDown(classOf(err))) return { out, wrong };
      }
      if (got === 'later') return { out, wrong };
      const tries = (a.tries ?? 0) + (got === null && counts ? 1 : 0);
      if (tries >= MOST_TRIES) got = 'refused';
      if (got) out.set(a.id, got);
      const state = got === null ? 'waiting' : got === 'sent' ? 'sent' : 'refused';
      await this.inTurn(async () => {
        if (!this.same(t)) return;
        const inbox = await readInbox(t.dir);
        await writeInbox(t.dir, { ...inbox, answers: inbox.answers.map((x) => (x.id === a.id ? { ...x, state, ...(tries ? { tries } : {}) } : x)) });
      });
    }
    return { out, wrong };
  }

  // ── when ──────────────────────────────────────────────────────────────

  /** The window shows the island as its home, or no longer. */
  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.stop();
    if (on) this.start();
  }
  private stop(): void {
    if (this.hourly) clearTimeout(this.hourly);
    if (this.pushing) clearTimeout(this.pushing);
    this.hourly = this.pushing = null;
  }
  private start(): void {
    const t = this.here();
    const visit = async (): Promise<void> => {
      await this.inTurn(() => this.cleared()).catch(() => false);
      await this.act({ do: 'here', day: dayOf(this.w.now()) }).catch(() => null);
      if (!this.same(t) || !this.shown) return;
      // Opened again within the hour: the account was asked already.
      if (this.state(t.scope).next <= this.w.now()) await this.sync().catch(() => {});
      else this.pushSoon(t);
      if (this.same(t) && this.shown && !this.hourly) {
        const wait = Math.min(EVERY_MS, Math.max(MIN, this.state(t.scope).next - this.w.now()));
        this.hourly = this.after(wait, () => {
          this.hourly = null;
          return visit();
        });
      }
    };
    void visit();
  }
  private after(ms: number, fn: () => Promise<void>): NodeJS.Timeout {
    const timer = setTimeout(() => void fn().catch(() => {}), ms);
    timer.unref?.();
    return timer;
  }
  private pushSoon(t: Turn): void {
    const s = this.state(t.scope);
    // The server was not there: the next visit brings everything.
    if (!this.shown || this.pushing || t.scope === LOCAL || s.reached === false) return;
    const now = this.w.now();
    const wait = Math.max(PUSH_AFTER_MS, Math.min(PUSH_EVERY_MS, s.pushed + PUSH_EVERY_MS - now), s.brake.book.until - now);
    this.pushing = this.after(Math.min(wait, EVERY_MS * (1 + SPREAD)), async () => {
      this.pushing = null;
      if (this.same(t) && s.reached !== false) await this.once(t, 'push');
    });
  }
  /** Another account signs in or out: what was planned was for the one before. `settled` when the new profile is there. */
  switched(settled: Promise<void>): void {
    this.stop();
    void settled.then(() => {
      this.stop();
      // What was written or held while a deleted account was still open.
      for (const scope of this.gone) if (scope !== this.w.scope()) void this.remove(scope).catch(() => {});
      if (this.shown) this.start();
    });
  }
  /** Before signing out, while the session still works. Never longer than a moment: what is not sent stays in the account's folder. */
  async flush(): Promise<void> {
    const t = this.here();
    if (!this.shown || t.scope === LOCAL) return;
    this.stop();
    await Promise.race([this.once(t, 'leave'), new Promise<void>((done) => setTimeout(done, FLUSH_MS))]);
  }

  // ── with the account ──────────────────────────────────────────────────

  /** Asks the account for what is new, and gives it what it does not have. */
  sync(): Promise<void> {
    return this.once(this.here(), 'visit');
  }
  private async once(t: Turn, way: Way): Promise<void> {
    // One at a time. Who comes while it runs has its own turn after it, with what was changed meanwhile.
    while (this.syncing) await this.syncing.catch(() => {});
    if (!this.same(t)) return;
    this.syncing = this.run(t, way).finally(() => (this.syncing = null));
    return this.syncing;
  }
  private async cloud(t: Turn): Promise<{ cloud: IslandCloud; since: number } | null> {
    if (t.scope === LOCAL || this.w.switching()) return null;
    const s = await this.w.session();
    // The session may already be another account's while the folder is still the old one, and the other way round.
    return s && s.userId === t.scope && this.same(t) ? s : null;
  }
  private check(t: Turn): void {
    if (!this.same(t) || this.w.switching()) throw new Moved();
  }

  /** Each step for itself: what does not work is said once and tried again later, and never keeps the others back. */
  private async run(t: Turn, way: Way): Promise<void> {
    const state = this.state(t.scope);
    const visit = way === 'visit';
    const wrong = new Map<string, string>();
    const step = async <T>(op: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof Moved) throw err;
        wrong.set(op, classOf(err));
        this.fault(op, classOf(err));
        return undefined;
      }
    };
    if (visit) {
      state.next = this.w.now() + EVERY_MS;
      await step('settings', () => this.fromSettings(t));
    }
    if (t.scope === LOCAL) return;
    try {
      // The app was closed while the local island was being taken over.
      if (visit) {
        await step('local', async () => {
          const owner = await this.inTurn(() => readOwner(this.w.dir(LOCAL)));
          if (owner && !owner.done && owner.to === t.scope) await this.bringLocal(t.scope);
        });
      }
      const c = await step('session', async () => {
        const got = await this.cloud(t);
        this.check(t);
        if (!got) throw new CloudError('no_session');
        return got;
      });
      let grew = false, newer = false, card = false;
      const take = (got: 'same' | 'grew' | 'newer' | undefined): void => {
        newer ||= got === 'newer';
        grew ||= got === 'grew';
      };
      if (visit) {
        const heads = c && (await step('pull', () => c.cloud.heads()));
        this.check(t);
        state.reached = c !== undefined && (heads !== undefined || !isDown(wrong.get('pull')!));
        if (c && state.reached) {
          // Null: a newer Sei wrote the file here.
          if (heads && !(await this.withBook(t, () => true))) return;
          for (const part of ['book', 'growth'] as const) if (heads) take(await step('pull', () => this.compare(t, c.cloud, part, heads)));
          if (heads) await step('pull', () => this.comparePicture(t, heads));
          if (c.since) await step('book', () => this.withBook(t, (x) => void (x.book = doInBook(x.book, { do: 'since', at: c.since }, this.w.now()).book)));
          await step('letters', async () => {
            const letters = await c.cloud.letters();
            this.check(t);
            await this.keepLetters(t, letters);
          });
          await step('answers', async () => {
            const sent = await this.sendAnswers(t, heads !== undefined);
            if (sent.wrong) throw sent.wrong;
          });
          await step('picture', () => this.fetchPicture(t, c.cloud));
          card = (await step('card', () => this.toSettings(t))) === true;
        }
      }
      if (c && !newer && (!visit || state.reached)) {
        // The picture first: the book that names it comes after it. Without it the others go on with the one they have.
        for (const part of way === 'push' ? (['picture', 'book'] as const) : (['picture', 'book', 'growth'] as const)) {
          const brake = state.brake[part];
          if (way === 'push' && brake.until > this.w.now()) continue;
          const op = `save_${part}`;
          await step(op, () => this.save(t, c.cloud, part));
          const why = wrong.get(op);
          newer ||= why === 'newer' || why === 'island_save_older_app';
          state.brake[part] = why === undefined ? { until: 0, fails: 0 } : { until: this.w.now() + this.again(brake.fails + 1), fails: brake.fails + 1 };
        }
      }
      this.check(t);
      if (visit) {
        state.fails = wrong.size ? state.fails + 1 : 0;
        if (wrong.size) state.next = this.w.now() + this.again(state.fails);
      }
      // Letters or an answer that wait do not make the island less saved.
      const open = ['session', 'pull', 'book', 'save_picture', 'save_book', 'save_growth'].some((op) => wrong.has(op));
      if (newer || (open && state.sync === 'newer')) state.sync = 'newer';
      else if (open) state.sync = 'offline';
      else if (visit || state.sync !== 'waiting') state.sync = 'saved';
      if (visit || wrong.size) this.w.changed({ growth: grew, card });
    } catch (err) {
      if (!(err instanceof Moved)) throw err;
    }
  }

  /** The account has another one than the last time, or none any more: then it gets this one again, although nothing changed here. */
  private async compare(t: Turn, cloud: IslandCloud, part: 'book' | 'growth', heads: readonly Head[]): Promise<'same' | 'grew' | 'newer'> {
    const rev = heads.find((h) => h.part === part)?.rev ?? 0;
    const known = await this.withBook(t, (s) => s.known[part].rev);
    if (known === null || known === rev) return 'same';
    const row = rev ? await cloud.one(part) : null;
    this.check(t);
    if (row) return this.takeIn(t, row);
    await this.withBook(t, (s) => void (s.known[part] = { rev: 0, mark: '' }));
    return 'same';
  }
  private async comparePicture(t: Turn, heads: readonly Head[]): Promise<void> {
    const rev = heads.find((h) => h.part === 'picture')?.rev ?? 0;
    await this.withBook(t, (s) => {
      if (s.known.picture.rev !== rev) s.known.picture = { rev, mark: '' };
    });
  }

  /** What the account has, joined with what is here. */
  private async takeIn(t: Turn, row: SaveRow): Promise<'same' | 'grew' | 'newer'> {
    if (row.part === 'growth') {
      if (isNewerGrowth(row.doc)) return 'newer';
      let grew = false;
      const read: { theirs: Growth | null } = { theirs: null };
      const r = await this.w.growth((mine, now, tz) => {
        if (!this.same(t)) return mine;
        const theirs = (read.theirs = readGrowth(row.doc, now, tz));
        if (!theirs) return mine;
        const next = mine ? joinGrowth(mine, theirs) : theirs;
        grew = !mine || stable(savedGrowth(next)) !== stable(savedGrowth(mine));
        return grew ? next : mine;
      });
      this.check(t);
      // Not read here now: it stays unknown and is asked again.
      if (r) await this.withBook(t, (s) => void (s.known.growth = { rev: row.rev, mark: read.theirs ? mark(savedGrowth(read.theirs)) : '' }));
      return grew ? 'grew' : 'same';
    }
    if (row.v > BOOK_VERSION) return 'newer';
    await this.withBook(t, (s) => {
      const theirs = readBook(row.doc);
      if (theirs) s.book = mergeBooks(s.book, theirs);
      s.known.book = { rev: row.rev, mark: theirs ? mark(theirs) : '' };
    });
    return 'same';
  }

  private async save(t: Turn, cloud: IslandCloud, part: Part): Promise<void> {
    if (part === 'book') return this.put(t, cloud, 'book', BOOK_VERSION, () => this.withBook(t, (s) => ({ doc: s.book, mark: mark(s.book) })));
    if (part === 'growth') {
      return this.put(t, cloud, 'growth', GROWTH_VERSION, async () => {
        const g = (await this.w.growth((mine) => mine))?.growth;
        return g ? { doc: savedGrowth(g), mark: mark(savedGrowth(g)) } : null;
      });
    }
    // Not before it is known which one the account has: that is asked with every visit.
    const named = await this.withBook(t, (s) => (s.known.picture.rev && !s.known.picture.mark ? null : s.book.card.picture.is));
    const picture = named ? await this.inTurn(() => readPicture(t.dir)) : null;
    if (picture && picture.id === named) await this.put(t, cloud, 'picture', 1, () => Promise.resolve({ doc: picture, mark: picture.id }));
  }
  /** Writes one part, if the account has another one. When another computer was faster, first joins what that one wrote. */
  private async put(t: Turn, cloud: IslandCloud, part: 'book' | 'growth' | 'picture', v: number, make: () => Promise<{ doc: unknown; mark: string } | null>): Promise<void> {
    for (let i = 0; i < 4; i++) {
      this.check(t);
      const [now, known] = [await make(), await this.withBook(t, (s) => s.known[part])];
      if (!now || !known || known.mark === now.mark) return;
      this.check(t);
      const rev = await cloud.put(part, v, now.doc, known.rev);
      this.check(t);
      if (rev !== null) {
        this.state(t.scope).pushed = this.w.now();
        await this.withBook(t, (s) => void (s.known[part] = { rev, mark: now.mark }));
        return;
      }
      const row = await cloud.one(part);
      this.check(t);
      if (!row) await this.withBook(t, (s) => void (s.known[part] = { rev: 0, mark: '' }));
      else if (part === 'picture') await this.withBook(t, (s) => void (s.known.picture = { rev: row.rev, mark: pictureOf(row.doc)?.id ?? NO_PICTURE }));
      else {
        const got = await this.takeIn(t, row);
        if (got === 'newer') throw new CloudError('newer');
        if (got === 'grew') this.w.changed({ growth: true, card: false });
      }
    }
    throw new CloudError('busy');
  }

  private keepLetters(t: Turn, raw: readonly unknown[]): Promise<void> {
    return this.inTurn(async () => {
      if (!this.same(t)) return;
      const was = await readInbox(t.dir);
      const letters = raw.flatMap((r) => readLetter(r) ?? []);
      const sent = raw.flatMap((r) => {
        const { id, island_letter_replies: all } = r as { id: string; island_letter_replies?: unknown };
        return Array.isArray(all) ? all.flatMap((a) => readAnswer(a, id) ?? []) : [];
      });
      const known = new Set(sent.map((a) => a.id));
      const mine = was.answers.filter((a) => !known.has(a.id));
      // What was not taken stays, also when its letter is gone: somebody wrote it.
      const unsent = mine.filter((a) => a.state === 'refused').sort((a, b) => a.at - b.at).slice(-MOST_UNSENT);
      const next: Inbox = { letters, answers: [...sent, ...mine.filter((a) => a.state === 'waiting'), ...unsent] };
      if (stable(next) !== stable(was)) await writeInbox(t.dir, next);
    });
  }

  // ── the card and the settings ─────────────────────────────────────────

  /** A name, figure or picture chosen in the settings goes into the book. What was there before the book gives way to any other choice. */
  private async fromSettings(t: Turn): Promise<void> {
    const is = await this.w.card();
    const now = this.w.now();
    const was = await this.withBook(t, (s) => s.seen);
    if (!was) return;
    const pictureMark = is.picture ? mark(is.picture) : '';
    let picture: string | null | undefined;
    if (was.picture !== pictureMark) {
      const small = is.picture && this.w.shrink(is.picture);
      if (small) {
        picture = `p${mark(small.data)}`;
        const id = picture;
        await this.inTurn(async () => {
          if (this.same(t)) await writePicture(t.dir, { id, mime: small.mime, data: small.data.toString('base64') });
        });
      } else if (!is.picture) picture = null;
    }
    await this.withBook(t, (s) => {
      const card = { ...s.book.card };
      if (s.seen.name !== mark(is.name)) {
        const name = shortName(is.name);
        if (name) card.name = s.seen.name === undefined ? asFound(card.name, name) : choose(card.name, name, now);
        s.seen.name = mark(is.name);
      }
      if (s.seen.look !== mark(is.look)) {
        const look = wholeIn(is.look);
        if (look && JSON.stringify(look).length <= 2000) card.look = s.seen.look === undefined ? asFound(card.look, look) : choose(card.look, look, now);
        s.seen.look = mark(is.look);
      }
      if (s.seen.picture !== pictureMark) {
        if (picture) card.picture = s.seen.picture === undefined ? asFound(card.picture, picture) : choose(card.picture, picture, now);
        else if (picture === null && s.seen.picture) card.picture = choose(card.picture, null, now);
        s.seen.picture = pictureMark;
      }
      s.book = { ...s.book, card };
    });
  }
  /** And what was chosen on another computer goes into the settings. */
  private async toSettings(t: Turn): Promise<boolean> {
    const is = await this.w.card();
    const picture = await this.inTurn(() => readPicture(t.dir));
    const to = await this.withBook(t, (s) => {
      const { name, look, picture: pic } = s.book.card;
      const want: Partial<CardSettings> = {};
      // Changed in the settings while this ran: that is a newer choice, and goes into the book next time.
      if (name.at && name.is && name.is !== shortName(is.name) && s.seen.name === mark(is.name)) want.name = name.is;
      if (look.at && look.is && stable(look.is) !== stable(wholeIn(is.look)) && s.seen.look === mark(is.look)) want.look = look.is;
      if (pic.at && s.seen.picture === (is.picture ? mark(is.picture) : '')) {
        if (pic.is === null && is.picture) want.picture = null;
        else if (pic.is && picture?.id === pic.is) {
          const data = Buffer.from(picture.data, 'base64');
          // Not when it was made from the one in the settings, and not over one that could not be read for the account.
          const mine = mark(data) === s.seen.picture ? pic.is : this.shrunk(is.picture);
          if (mine !== pic.is && (mine || !is.picture)) want.picture = data;
        }
      }
      return want;
    });
    if (!to || !Object.keys(to).length || !this.same(t)) return false;
    if (!(await this.w.setCard(is, to))) return false;
    await this.withBook(t, (s) => {
      if (to.name !== undefined) s.seen.name = mark(to.name);
      if (to.look !== undefined) s.seen.look = mark(to.look);
      if (to.picture !== undefined) s.seen.picture = to.picture ? mark(to.picture) : '';
    });
    return true;
  }
  private shrunk(picture: Buffer | null): string | null {
    const small = picture && this.w.shrink(picture);
    return small ? `p${mark(small.data)}` : null;
  }
  /**
   * The picture the book names, when it is not here. And which one the account has, when that is not known (`comparePicture`): a right one
   * would be sent again otherwise, the next computer would see a new number and do the same, and so on.
   */
  private async fetchPicture(t: Turn, cloud: IslandCloud): Promise<void> {
    const s = await this.withBook(t, (x) => ({ want: x.book.card.picture.is, known: x.known.picture }));
    if (!s?.want) return;
    const here = (await this.inTurn(() => readPicture(t.dir)))?.id === s.want;
    // Nothing to get: it is here and the account has one that is known or none at all, or the account still has another one.
    if (here ? s.known.mark || !s.known.rev : s.known.mark && s.known.mark !== s.want) return;
    const row = await cloud.one('picture');
    this.check(t);
    const p = pictureOf(row?.doc);
    if (!row) return;
    if (!here && p?.id === s.want) {
      await this.inTurn(async () => {
        if (this.same(t)) await writePicture(t.dir, p);
      });
    }
    await this.withBook(t, (x) => void (x.known.picture = { rev: row.rev, mark: p?.id ?? NO_PICTURE }));
  }

  // ── leaving, arriving ─────────────────────────────────────────────────

  /** What went into an account is no longer in the local profile. False: a file is still held, and nothing there is anybody's now. */
  private async cleared(): Promise<boolean> {
    const dir = this.w.dir(LOCAL);
    const owner = await readOwner(dir);
    if (owner?.lost === 'now') return false;
    // It may be somebody's, and nobody can say whose: nobody gets it. It is kept as a copy, the growth last, and a new island starts.
    if (owner?.lost === 'forever') return (await putAside(dir)) && (await removeFiles(dir, false)) && (await this.w.town(LOCAL).aside()) && removeOwner(dir);
    if (!owner?.done) return true;
    // Only once: what grows there after that is nobody's yet.
    const town = owner.town || (await this.w.town(LOCAL).remove('growth'));
    if ((await removeFiles(dir)) && town) return removeOwner(dir);
    if (town && !owner.town) await writeOwner(dir, { ...owner, town }).catch(() => {});
    return false;
  }
  /** Is there an island from before signing in that is worth asking about: more than one visit, or something of one's own. Nobody else's. */
  async hasLocal(): Promise<boolean> {
    const from = this.w.dir(LOCAL);
    const saved = await this.inTurn(async () => ((await readOwner(from)) ? null : readSaved(from)));
    if (!saved) return false;
    const { book } = saved;
    return daysHere(book) > 1 || [book.quests, book.titles, book.keeps].some((k) => Object.keys(k).length > 0) || book.card.look.is !== null || book.card.picture.is !== null;
  }
  /**
   * What was done before signing in goes into the account, when the player took their companions over (profile/localImport.ts). Can be done
   * twice without counting twice. Never from one account to another: from the first write on the local island has an owner, and what could
   * not be deleted is not brought to anybody else.
   */
  async bringLocal(target: string): Promise<boolean> {
    const t = this.here();
    if (target === LOCAL || t.scope !== target) return false;
    const from = this.w.dir(LOCAL);
    const owner = await this.inTurn(() => readOwner(from));
    if (owner?.done || owner?.lost) await this.inTurn(() => this.cleared());
    if (owner && (owner.done || owner.to !== target)) return false;
    const old = await this.w.town(LOCAL).read();
    const [local, picture] = await this.inTurn(async () => [await readSaved(from), await readPicture(from)] as const);
    if (!local) return false;
    await this.inTurn(async () => {
      if (this.same(t)) await writeOwner(from, { to: target, done: false });
    });
    const brought = await this.withBook(t, (s) => {
      s.book = mergeBooks(s.book, asOldest(local.book));
      s.quests = joinLocal(s.quests, local.quests);
      return s.book.card.picture.is ?? 'none';
    });
    if (!brought) return false;
    if (picture && brought === picture.id) await this.inTurn(async () => (this.same(t) ? writePicture(t.dir, picture) : undefined));
    // Not now: the rest comes with a later visit of the same account.
    if (old && !(await this.w.growth((mine) => (this.same(t) ? (mine ? joinGrowth(mine, old, true) : old) : mine)))?.growth) return false;
    if (!this.same(t)) return false;
    await this.inTurn(async () => {
      await writeOwner(from, { to: target, done: true });
      await this.cleared();
    });
    questsBrought(target);
    this.w.changed({ growth: old !== null, card: false });
    if (this.shown) void this.sync().catch(() => {});
    return true;
  }
  /** The account is deleted: its letters, answers, picture, book and town on this computer too. */
  forget(scope: string): Promise<void> {
    if (scope === LOCAL) return Promise.resolve();
    this.gone.add(scope);
    this.stop();
    this.asked.delete(scope);
    return this.remove(scope);
  }
  private remove(scope: string): Promise<void> {
    return this.inTurn(async () => {
      const files = await removeFiles(this.w.dir(scope));
      const town = await this.w.town(scope).remove('all');
      // Taken over half: the local island is nobody's again. All of it: what is left of it goes too.
      const local = this.w.dir(LOCAL), owner = await readOwner(local);
      const free = owner?.to !== scope || (await (owner.done ? this.cleared() : removeOwner(local)));
      if (!files || !town || !free) this.fault('forget', 'held');
    });
  }
}
