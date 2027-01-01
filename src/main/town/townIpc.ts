/**
 * What the window of the island tells and asks (T845, T904): the town, what the account remembers, the quest book. ipc.ts has the channels
 * and loads this when the first one is used (door.ts). Every call is a no-op while the island is not the home.
 */
import { z } from 'zod';
import { playerActionSchema } from '../../shared/islandAccount';
import { IpcChannel } from '../../shared/ipc';
import { TOWN_PLACES, type TownPlace } from '../../shared/town';
import { islandAccountShowing, islandAccountShown } from '../islandAccount/current';
import { quests, questsShown } from '../quests/current';
import { growAct, growLook } from './grow';
import { growActionSchema } from './growAction';
import { townArrived, townAttend, townIsOn, townOrder, townShown, townView } from './town';

const idSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const placeOrNull = z.enum(TOWN_PLACES as [TownPlace, ...TownPlace[]]).nullable();
const { town, islandAccount, quests: book } = IpcChannel;

export const SENT: Record<string, (arg: unknown) => void> = {
  [town.shown]: (arg) => {
    if (typeof arg !== 'boolean') return;
    void townShown(arg).catch(() => {});
    islandAccountShown(arg);
    questsShown(arg);
  },
  [town.arrived]: (arg) => {
    const a = z.object({ characterId: idSchema, walk: z.number().int(), outcome: z.enum(['arrived', 'stuck']), at: placeOrNull }).safeParse(arg);
    if (a.success) townArrived(a.data);
  },
  [town.attend]: (arg) => {
    const id = idSchema.safeParse(arg);
    if (id.success) townAttend(id.data);
  },
};

const account = async () => ((await townIsOn()) ? islandAccountShowing() : null);
const letterId = z.string().uuid();
// The quest book: the window asks and chooses; what is done only the main process finds out.
const questBook = async () => ((await townIsOn()) ? quests() : null);
const questId = z.string().min(1).max(96);

export const ASKED: Record<string, (...args: unknown[]) => unknown> = {
  [town.view]: (arg) => townView(z.object({ seen: z.enum(['open', 'covered', 'closed']), playerAt: placeOrNull }).parse(arg)),
  [town.order]: (arg) =>
    townOrder(z.object({ characterId: idSchema, do: z.enum(['go', 'follow', 'stay']), place: placeOrNull.unwrap().optional() }).parse(arg)),
  [town.growLook]: async () => ((await townIsOn()) ? growLook() : null),
  [town.growAct]: async (arg) => {
    const a = growActionSchema.parse(arg);
    if (!(await townIsOn())) return null;
    const r = await growAct(a);
    if (r.code === 'ok' && a.do === 'give') void quests()?.gave(a.who).catch(() => {});
    return r;
  },

  [islandAccount.look]: async () => (await account())?.look(),
  [islandAccount.act]: async (arg) => {
    const a = playerActionSchema.parse(arg);
    const mine = await account();
    if (!mine) return null;
    // The quest book knows more about these two than the book itself.
    const q = quests();
    if (q && (a.do === 'reset' || a.do === 'wear')) {
      const r = await (a.do === 'reset' ? q.reset(a.quest) : q.wear(a.title)), view = r && (await mine.look());
      return r && view && { code: r.code, view };
    }
    return mine.act(a);
  },
  [islandAccount.letters]: async () => (await account())?.letters(),
  [islandAccount.read]: async (arg) => {
    const id = letterId.parse(arg);
    await (await account())?.read(id);
  },
  [islandAccount.take]: async (arg) => {
    const id = letterId.parse(arg);
    return (await account())?.take(id) ?? false;
  },
  [islandAccount.answer]: async (arg, text) => {
    const id = letterId.parse(arg), body = z.string().max(20_000).parse(text);
    return (await account())?.answer(id, body);
  },

  [book.look]: async () => (await questBook())?.look(),
  [book.reset]: async (arg) => {
    const quest = questId.parse(arg);
    return (await questBook())?.reset(quest);
  },
  [book.wear]: async (arg) => {
    const title = questId.nullable().parse(arg);
    return (await questBook())?.wear(title);
  },
  [book.iAm]: async (arg) => {
    const name = z.string().max(32).nullable().parse(arg);
    return (await questBook())?.iAm(name);
  },
};
