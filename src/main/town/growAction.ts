/** What the window may ask the island's growth for (T845), checked before the rules see it. The rules check what it means. */
import { z } from 'zod';
import { FINDS, SLOTS, type Action } from '../../shared/grow';

/** Never a name that means something to every object. */
const Id = z.string().min(1).max(80).refine((v) => !(v in {}));
const Colour = z.string().max(20);
const FindId = z.enum(FINDS);

export const growActionSchema: z.ZodType<Action> = z.discriminatedUnion('do', [
  z.object({ do: z.literal('learn'), id: Id }),
  z.object({ do: z.literal('make'), part: Id, find: FindId }),
  z.object({ do: z.literal('buy_find'), find: FindId }),
  z.object({ do: z.literal('home'), slot: z.enum(SLOTS), id: Id.nullable(), colour: Colour.optional() }),
  z.object({ do: z.literal('paint'), what: z.enum(['roof', 'wall', 'door']), colour: Colour.nullable() }),
  z.object({ do: z.literal('put'), spot: Id, id: Id.nullable(), colour: Colour.optional() }),
  z.object({ do: z.literal('plant'), spot: Id, plant: Id }),
  z.object({ do: z.literal('give'), who: Id, id: Id, colour: Colour.optional() }),
  z.object({ do: z.literal('claim'), quest: z.number().int() }),
  z.object({ do: z.literal('other'), quest: z.number().int() }),
  z.object({ do: z.literal('other_part'), id: Id }),
  z.object({ do: z.literal('land'), coins: z.number().int().positive() }),
  z.object({ do: z.literal('seen') }),
]);
